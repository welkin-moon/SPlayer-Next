//! Windows 桌面小组件贴靠桌面层原生模块
//!
//! 通过设置 `WS_EX_TOOLWINDOW`、`DWMWA_EXCLUDED_FROM_PEEK` 以及 `WM_WINDOWPOSCHANGING`
//! 子类拦截强制保持 `HWND_BOTTOM`，使桌面小组件稳定停留在桌面层并在 `Win+D`
//! 显示桌面时不被最小化，同时避免 `WorkerW` + `SetParent` 在 Win11 上的渲染异常

use napi_derive::napi;

/// Win32 `WS_EX_TOOLWINDOW` 扩展样式位
const WS_EX_TOOLWINDOW_BIT: isize = 0x0000_0080;
/// Win32 `WS_EX_APPWINDOW` 扩展样式位
const WS_EX_APPWINDOW_BIT: isize = 0x0004_0000;
/// Win32 `SWP_NOZORDER` 标志位
const SWP_NOZORDER_BIT: u32 = 0x0004;
/// JS 安全整数上限（2^53 - 1）
const MAX_SAFE_INT: f64 = 9_007_199_254_740_991.0;

/// 计算贴靠桌面层所需的窗口扩展样式：启用工具窗口样式并清除应用窗口样式
fn compute_desktop_ex_style(current: isize) -> isize {
    (current | WS_EX_TOOLWINDOW_BIT) & !WS_EX_APPWINDOW_BIT
}

/// 判断 `WM_WINDOWPOSCHANGING` 的 flags 是否允许调整 Z 序
fn should_pin_zorder(flags: u32) -> bool {
    (flags & SWP_NOZORDER_BIT) == 0
}

/// 将 JS 侧传入的指针数值校验并转为原始整数句柄
fn parse_hwnd_raw(hwnd_ptr: f64) -> Option<usize> {
    if !hwnd_ptr.is_finite() || hwnd_ptr <= 0.0 || hwnd_ptr > MAX_SAFE_INT || hwnd_ptr.fract() != 0.0
    {
        return None;
    }
    Some(hwnd_ptr as usize)
}

#[cfg(windows)]
mod win {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::ffi::c_void;

    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Dwm::{DWMWA_EXCLUDED_FROM_PEEK, DwmSetWindowAttribute};
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, HWND_BOTTOM, HWND_NOTOPMOST, IsWindow, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SetWindowPos, WINDOWPOS, WM_NCDESTROY, WM_WINDOWPOSCHANGING,
    };

    use super::{compute_desktop_ex_style, parse_hwnd_raw, should_pin_zorder};

    /// 子类标识（ASCII "SPDW"）
    const SUBCLASS_ID: usize = 0x5350_4457;

    thread_local! {
        /// 记录已贴靠窗口的原始扩展样式，便于取消贴靠时恢复
        static PINNED_STYLES: RefCell<HashMap<isize, isize>> = RefCell::new(HashMap::new());
    }

    #[cfg(target_pointer_width = "64")]
    unsafe fn get_ex_style(hwnd: HWND) -> isize {
        use windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW;
        unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) }
    }

    #[cfg(target_pointer_width = "32")]
    unsafe fn get_ex_style(hwnd: HWND) -> isize {
        use windows::Win32::UI::WindowsAndMessaging::GetWindowLongW;
        unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) as isize }
    }

    #[cfg(target_pointer_width = "64")]
    unsafe fn set_ex_style(hwnd: HWND, style: isize) {
        use windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW;
        let _ = unsafe { SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style) };
    }

    #[cfg(target_pointer_width = "32")]
    unsafe fn set_ex_style(hwnd: HWND, style: isize) {
        use windows::Win32::UI::WindowsAndMessaging::SetWindowLongW;
        let _ = unsafe { SetWindowLongW(hwnd, GWL_EXSTYLE, style as i32) };
    }

    /// 校验并转换 HWND
    fn hwnd_from_ptr(hwnd_ptr: f64) -> Option<HWND> {
        let raw = parse_hwnd_raw(hwnd_ptr)?;
        let hwnd = HWND(raw as *mut c_void);
        // SAFETY: IsWindow 接受任意句柄并对无效值安全返回 false
        if unsafe { IsWindow(Some(hwnd)) }.as_bool() {
            Some(hwnd)
        } else {
            None
        }
    }

    /// 设置 DWM 排除 Aero Peek 属性
    unsafe fn set_excluded_from_peek(hwnd: HWND, excluded: bool) {
        let value: i32 = i32::from(excluded);
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_EXCLUDED_FROM_PEEK,
                std::ptr::addr_of!(value).cast::<c_void>(),
                size_of::<i32>() as u32,
            )
        };
    }

    /// 桌面贴靠窗口子类过程：拦截 Z 序变更强制置于底层，并在销毁时清理状态
    unsafe extern "system" fn desktop_pin_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _ref_data: usize,
    ) -> LRESULT {
        match msg {
            WM_WINDOWPOSCHANGING => {
                if lparam.0 != 0 {
                    let wp = lparam.0 as *mut WINDOWPOS;
                    // SAFETY: Windows 保证 WM_WINDOWPOSCHANGING 的 lParam 指向有效 WINDOWPOS
                    if should_pin_zorder(unsafe { (*wp).flags.0 }) {
                        unsafe {
                            (*wp).hwndInsertAfter = HWND_BOTTOM;
                        }
                    }
                }
            }
            WM_NCDESTROY => {
                PINNED_STYLES.with(|cell| {
                    cell.borrow_mut().remove(&(hwnd.0 as isize));
                });
                let _ = unsafe {
                    RemoveWindowSubclass(hwnd, Some(desktop_pin_subclass_proc), SUBCLASS_ID)
                };
            }
            _ => {}
        }
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    /// 将指定窗口贴靠到 Windows 桌面层
    pub fn pin(hwnd_ptr: f64) -> bool {
        let Some(hwnd) = hwnd_from_ptr(hwnd_ptr) else {
            return false;
        };
        let key = hwnd.0 as isize;
        let already_pinned = PINNED_STYLES.with(|cell| cell.borrow().contains_key(&key));

        unsafe {
            let current_style = get_ex_style(hwnd);
            if !already_pinned {
                PINNED_STYLES.with(|cell| {
                    cell.borrow_mut().insert(key, current_style);
                });
            }

            set_ex_style(hwnd, compute_desktop_ex_style(current_style));
            set_excluded_from_peek(hwnd, true);

            let ok = SetWindowSubclass(hwnd, Some(desktop_pin_subclass_proc), SUBCLASS_ID, 0)
                .as_bool();
            if !ok {
                if !already_pinned {
                    PINNED_STYLES.with(|cell| {
                        cell.borrow_mut().remove(&key);
                    });
                    set_ex_style(hwnd, current_style);
                    set_excluded_from_peek(hwnd, false);
                }
                return false;
            }

            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            true
        }
    }

    /// 取消窗口的桌面层贴靠并恢复原扩展样式
    pub fn unpin(hwnd_ptr: f64) -> bool {
        let Some(hwnd) = hwnd_from_ptr(hwnd_ptr) else {
            return false;
        };
        let key = hwnd.0 as isize;
        let original_style = PINNED_STYLES.with(|cell| cell.borrow_mut().remove(&key));
        let Some(style) = original_style else {
            return false;
        };

        unsafe {
            let _ = RemoveWindowSubclass(hwnd, Some(desktop_pin_subclass_proc), SUBCLASS_ID);
            set_excluded_from_peek(hwnd, false);
            set_ex_style(hwnd, style);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        true
    }
}

/// 将窗口贴靠至 Windows 桌面层（防 Win+D 隐藏并固定于 Z 序底层）；非 Windows 平台安全降级返回 false
#[napi]
pub fn pin_window_to_desktop(hwnd_ptr: f64) -> bool {
    #[cfg(windows)]
    {
        win::pin(hwnd_ptr)
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd_ptr;
        false
    }
}

/// 解除窗口的 Windows 桌面层贴靠并恢复原始扩展样式；非 Windows 平台安全降级返回 false
#[napi]
pub fn unpin_window_from_desktop(hwnd_ptr: f64) -> bool {
    #[cfg(windows)]
    {
        win::unpin(hwnd_ptr)
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd_ptr;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::{
        SWP_NOZORDER_BIT, WS_EX_APPWINDOW_BIT, WS_EX_TOOLWINDOW_BIT, compute_desktop_ex_style,
        parse_hwnd_raw, pin_window_to_desktop, should_pin_zorder, unpin_window_from_desktop,
    };

    #[test]
    fn desktop_ex_style_enables_toolwindow_and_clears_appwindow() {
        let base = WS_EX_APPWINDOW_BIT | 0x0008_0000;
        let next = compute_desktop_ex_style(base);
        assert_ne!(next & WS_EX_TOOLWINDOW_BIT, 0);
        assert_eq!(next & WS_EX_APPWINDOW_BIT, 0);
        assert_ne!(next & 0x0008_0000, 0);
    }

    #[test]
    fn zorder_guard_only_triggers_when_swp_nozorder_is_unset() {
        assert!(should_pin_zorder(0));
        assert!(should_pin_zorder(0x0001 | 0x0002));
        assert!(!should_pin_zorder(SWP_NOZORDER_BIT));
        assert!(!should_pin_zorder(SWP_NOZORDER_BIT | 0x0010));
    }

    #[test]
    fn rejects_invalid_hwnd_pointers() {
        assert_eq!(parse_hwnd_raw(0.0), None);
        assert_eq!(parse_hwnd_raw(-1.0), None);
        assert_eq!(parse_hwnd_raw(f64::NAN), None);
        assert_eq!(parse_hwnd_raw(f64::INFINITY), None);
        assert_eq!(parse_hwnd_raw(1.5), None);
        assert_eq!(parse_hwnd_raw(4096.0), Some(4096));
        assert!(!pin_window_to_desktop(0.0));
        assert!(!unpin_window_from_desktop(0.0));
    }
}

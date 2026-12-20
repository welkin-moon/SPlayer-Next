# SPlayer-AIO 总体演进与架构规划（Master Plan）

> **基线声明**：本仓库以 `welkin-moon/SPlayer-Next@dev`（`e0543a0c`，已完成对上游 `SPlayer-Dev/SPlayer-Next@dev` 至 `398b513d` 的最终同步）作为独立演进起点。**后续不再跟踪同步上游**，围绕 **Rust Hi-Fi 音频引擎 + libVLC 通用媒体引擎 + ExperienceIt (`eit` / `md3e-ui`) 全新 UI 体系 + 全功能非破坏性媒体编辑器（Edit）+ MCP / COIT 双向人机协同**，彻底重构为全能 AIO（All-In-One）媒体平台。

---

## 1. 产品定位与五大核心支柱

| 支柱 | 目标定位 | 核心突破 |
| :--- | :--- | :--- |
| **1. 全模态任意音源（Source-Agnostic）** | 任意模块支持任意音频、视频、直播与播客来源 | 统一 `MediaItem` / `MediaRef` / `MediaSourceProvider` 能力注册中心；覆盖本地音视频、在线音乐（NCM/QM/KG/YTM/LX 插件）、**在线视频（Bilibili/b23、YouTube 等）**、私有流媒体（Subsonic/Jellyfin/Emby/WebDAV）、通用网络协议（SMB/FTP/DLNA/IPTV/RTSP）与 COIT 跨节点存储 |
| **2. 双核播放引擎（Rust Audio + libVLC）** | 发烧音乐体验与全格式视频/协议播放兼得 | 主进程抽象 `MediaBackend` + `MediaRouter`：纯音乐与「视频转纯音频后台听」默认走 Rust `audio-engine`（WASAPI 独占、Gapless/Crossfade/AutoMix、10 段 EQ、128 段 FFT、CUE）；本地/在线视频、DASH 双轨、多音轨、ASS/SRT/PGS 字幕、硬解与网络流走独立进程 `native/vlc-engine` |
| **3. 基于 `eit` (`md3e-ui`) 的整体 UI 大改** | 从纯音乐列表升级为全能多模态桌面/跨端工作台 | 基于自研 [ExperienceIt (`md3e-ui`)](file:///D:/code/git/experienceit/README.md)（零依赖、Strict-CSP、W3C DTCG Tokens、OKLCH 封面取色、`solar`/`mica`/`metro` 三风格、原生 `shell`/`split-pane`/`floating-window`/`virtual-list`/`canvas-surface`/`range-slider`/`tree-view`/`data-table`）重构 **Explore / Library / Watch & Listen / Edit + Context & Co-Pilot Drawer** |
| **4. 渐进式全功能编辑台（Edit / NLE）** | 从轻量剪辑平滑演进至全功能非破坏性音视频编辑器 | 初始即采用真实 NLE 多轨工程模型（`EditProject`: Tracks × Clips × Keyframes/Effects × Audio/Subtitle/Marker Layers × RenderGraph），本地原生 FFmpeg + GPU 管线无 256 MiB / 600s 限制，从高频剪辑/提取/字幕逐步扩展至多轨合成、转场、滤镜、调色、代理剪辑与插件特效 |
| **5. MCP & COIT 双向人机协同** | 人类与 AI 共享同一观影、聆听、探索与剪辑现场 | 全域操作走统一 Command/Patch 管线（天然支持 Undo/Redo、幂等键与审计）；SPlayer-AIO 作为规范 Streamable HTTP MCP Provider 接入 [COIT](file:///D:/code/git/coit/README.md)，同时可反向连接 COIT 节点调用远端媒体渲染与跨设备流式存储（关联 COIT Issues #61–#64） |

---

## 2. 总体系统架构

```mermaid
flowchart TD
    subgraph UI["UI 层：基于 ExperienceIt (eit / md3e-ui) 统一工作台"]
        U0["OmniBar 全域指挥栏（跨源搜索 / URL直达 / 模态与源作用域切换）"]
        U1["Explore 全能探索（音乐+视频+直播聚合 Feed / 频道 / 榜单）"]
        U2["Library 统一跨源媒体库（混排歌单 / 稍后再看 / 本地音视频 / 离线）"]
        U3["Watch & Listen 双模舞台（Hi-Fi 歌词页 <-> 影院弹幕字幕页 / 悬浮 PiP）"]
        U4["Edit 全功能非破坏性编辑台（多轨时间轴 / 波形缩略图 / 滤镜转场 / 导出）"]
        U5["Context & Co-Pilot 右侧抽屉（混合队列 / 评论弹幕 / 章节 / MCP & COIT）"]
    end

    subgraph CommandBus["统一命令与状态总线 (Command / Patch + Undo/Redo)"]
        CB1["人类 UI 交互与 AI MCP/COIT 调用共用同一命令校验与回执层"]
    end

    subgraph SourceHub["全模态媒体源中心 (shared/media + src/services/sources)"]
        S1["MediaSourceRegistry + Capabilities 矩阵"]
        S2["音乐源：NCM / QM / KG / YTM / LX 插件"]
        S3["在线视频源：Bilibili(b23/BV/番剧/直播/弹幕) / YouTube(DASH/CC/章节/直播)"]
        S4["本地与私有源：本地音视频库 / CUE / Jellyfin / Emby / Subsonic / WebDAV"]
        S5["协议与协同源：SMB / FTP / DLNA / IPTV M3U8 / RTSP / COIT Range Stream"]
    end

    subgraph MainCore["Electron 主进程运行时 (electron/main)"]
        M1["PlaybackCoordinator + MediaRouter（双核路由与无缝交接 / SMTC / LAN）"]
        M2["EditEngine & RenderQueue（非破坏性工程图 / 本地 FFmpeg+GPU / 代理生成）"]
        M3["Local Stream Relay（通用 DASH/分片/鉴权/Referer 中转）"]
        M4["MCP Server (Streamable HTTP + SSE Progress + Resources) + COIT Client"]
    end

    subgraph Native["双原生引擎层 (native/)"]
        N1["native/audio-engine (Rust)\nWASAPI 独占 / AutoMix / Gapless / EQ / FFT"]
        N2["native/vlc-engine (独立 Worker)\nlibVLC 硬解视频 / DASH 双轨 / 字幕 / 多音轨 / 全协议"]
        N3["原生媒体处理 Worker\nFFmpeg / ffprobe / 波形与缩略图索引 / 硬件编码"]
    end

    UI --> CommandBus
    CommandBus --> SourceHub
    CommandBus --> MainCore
    SourceHub --> MainCore
    MainCore --> Native
```

---

## 3. 核心架构分域设计

### 3.1 全模态媒体模型与统一源注册中心（`shared/media/` & `src/services/sources/`）

#### 统一模型（向后兼容旧 `Track`）
- **`MediaKind`**：`"audio" | "video" | "live" | "podcast"`
- **`MediaRef`**：`{ sourceId: string; scopeId?: string; itemId: string }`，支持同一来源下多账号/多服务器/多插件/多 COIT 空间彻底隔离。
- **`MediaItem`**：统一表示歌曲、视频、直播间与播客单集；包含 `creators`（歌手/UP 主/频道/导演）、`collection`（专辑/合集/番剧季）、`aspectRatio`、`mediaMeta`（分辨率/帧率/HDR/编码/音质/弹幕/字幕/章节），同时保留兼容旧 `Track` 字段供平滑过渡。
- **`ResolvedMediaStream`**：统一表示本地文件、HTTP(S) 直链、本地 Stream Relay URL、libVLC MRL；显式支持 `companionAudioUri`（供 Bilibili/YouTube DASH 音视频分离双轨同步）与 `audioOnlyUri`（供一键切「纯音频后台听」走 Rust `audio-engine`）。

#### 能力声明式 `MediaSourceProvider`
所有音源（包括本地、在线音乐、在线视频、流媒体、插件、网络协议、COIT 存储）全部实现统一接口，按能力矩阵自动注册到各业务模块：
- `auth`：登录/会话/多实例管理、独立代理策略（将现有 `ytmusicProxy` 泛化为按源可配代理）
- `urlMatch`：URL / MRL / 本地路径嗅探与直接解析（如 `b23.tv`、`BV*`、`youtube.com/watch`、`music.163.com`、`rtsp://`、`smb://`）
- `discover`：首页推荐、热门、榜单、订阅动态、分区流
- `search`：单源与多源聚合搜索（支持按 `MediaKind` 过滤 + 跨源去重排序）
- `catalog`：创作者/频道/歌手页、专辑/合集/番剧/歌单详情、目录树浏览
- `library`：收藏/红心、自建/订阅歌单与稍后再看、个人云盘
- `playback`：流地址解析、多档位音质/画质枚举、实得规格校验、自动换源兜底
- `danmaku` / `lyric` / `subtitle` / `comments`：弹幕、歌词（LRC/YRC/QRC/KRC/TTML）、视频字幕（ASS/SRT/VTT/CC/AI 字幕）与评论区
- `download`：音视频下载、混流落盘、纯音频提取与缓存复用

#### 首批在线视频 Provider
1. **Bilibili (`bilibili`)**：QR/Cookie 登录、WBI 签名、推荐/热门/关注动态/搜索、UP 主空间/合集/收藏夹/稍后再看/番剧分集、DASH 4K/HDR/1080P60/Hi-Res 流解析、实时弹幕（XML/Protobuf + 屏蔽规则）、CC/AI 字幕、评论区、一键纯音频后台听。
2. **YouTube (`youtube`)**：复用现有 `ytmusic` 代理/Cookie/分片中转底座；支持视频流（DASH 自适应 + 伴音）、首页/订阅/频道/播放列表/稍后再看、多语种 CC 字幕与章节、直播流，与 YTMusic 互通视频 ↔ 纯音频无缝切换。
3. **通用扩展**：扩展 `streaming`（Jellyfin/Emby 影视库）、新增 `local-video` 扫描索引、新增 `network`（IPTV M3U8 / RTSP / SMB / DLNA）与 `coit`（COIT Range 流媒体源）。

---

### 3.2 双核播放引擎与本地中转层（`electron/main/media/` & `native/vlc-engine/`）

#### 统一后端契约 `MediaBackend`
解耦现有 [engine.ts](file:///D:/code/git/SPlayer-Next/electron/main/services/engine.ts) 与 [player.ts](file:///D:/code/git/SPlayer-Next/electron/main/ipc/player.ts)，抽出 `PlaybackCoordinator` + `MediaRouter` + `MediaBackend`：
- **`AudioEngineBackend`**（封装现有 Rust `@splayer/audio-engine`）：
  - 默认承接全部纯音频播放与「视频转纯音频模式」；完整保留 WASAPI 独占直通、Gapless/Crossfade/AutoMix、10 段 EQ、响度均衡、FFT 频谱与 CUE 精确分轨。
- **`VlcMediaBackend`**（新增独立原生 Worker `native/vlc-engine`）：
  - 动态加载 `libvlc`（默认自动探测本机已安装 VLC，同时支持自定义路径或按需下载精简 libVLC 运行时，保证安装包轻量与 LGPL 边界清晰）。
  - 独立子进程隔离解码器/驱动崩溃，异常退出自动拉起并恢复播放位置。
  - 支持硬解视频、DASH 双轨（`--input-slave` 或本地 mux/relay）、多音轨切换、内封/外挂字幕（ASS/SSA/SRT/PGS）与时间延迟、章节/DVD/BD 导航、画幅/旋转/裁剪、音画同步偏移及全网络协议。
  - **视频渲染两阶段演进**：
    - 阶段 A（先行可用）：原生子窗口挂载（`HWND` / `NSView` / `XWindow`）+ 透明覆盖层承载 `eit` 播控条与弹幕层，零拷贝高帧率硬解。
    - 阶段 B（终极同层）：接入 libVLC 4 纹理输出回调（D3D11/Metal/OpenGL Shared Texture -> WebGPU/Canvas），实现视频画面与 `eit` 玻璃拟态 UI、PiP、滤镜及 Edit 预览完全同层合成。
- **通用 `StreamRelay`**（泛化现有 [streamProxy.ts](file:///D:/code/git/SPlayer-Next/electron/main/apis/ytmusic/core/streamProxy.ts)）：
  - 为 YTMusic、Bilibili、YouTube 等需要自定义 `Referer`/`Cookie`/有界 Range 分片/代理路由的在线音视频提供统一本地 HTTP 中转与断流恢复。

---

### 3.3 基于 `eit` (`md3e-ui`) 的整体 UI 大改架构

#### 技术栈融合与渐进迁移策略
充分利用 [ExperienceIt (`md3e-ui`)](file:///D:/code/git/experienceit/package.json) 已有模块，避免重复造轮子：

| AIO 界面区域 | 对应的 `md3e-ui` (`eit`) 能力 | 价值 |
| :--- | :--- | :--- |
| **应用主壳与四柱导航** | `md3e-ui/shell` (`createAppShell`) + `md3e-ui/router` | 统一自适应左侧导航轨、顶栏、移动端/窄窗响应式抽屉 |
| **多面板可调工作区（含 Edit）** | `md3e-ui/split-pane` + `md3e-ui/sheets` | Explore/Library 主视图 + 右侧 Context Drawer；Edit 多轨时间轴 + 预览窗 + 属性面板自由分栏 |
| **迷你画中画与脱离面板** | `md3e-ui/floating-window` | 浏览 Explore/Library/Edit 时的可拖拽悬浮视频小窗、浮动频谱/检视器 |
| **海量曲库与混合列表** | `md3e-ui/virtual-list` + `md3e-ui/data-table` | 支撑 10 万+ 音视频曲目、批量标签编辑、下载与渲染任务队列 |
| **时间轴 / 波形 / 弹幕 / 频谱** | `md3e-ui/canvas-surface` + `md3e-ui/range-slider` + `md3e-ui/physics` | 高帧率波形与视频缩略图轨道、手势惯性缩放、精准区间选择 |
| **目录树与素材箱** | `md3e-ui/tree-view` + `md3e-ui/file-dropzone` | 本地文件夹、SMB/DLNA 目录、Edit 工程 Media Bin 拖放导入 |
| **视觉系统与封面动态配色** | `md3e-ui/theme`（OKLCH）+ `md3e-ui/appearance-profile` + `md3e-ui/motion` | 原生支持 `solar` / `mica` / `metro` 三套人格风格、Light/Dark/高对比、三档密度，封面主色实时驱动全站 OKLCH 调色盘 |
| **跨端一致与混合宿主演进** | `md3e-ui/signals` + `md3e-ui/template` + `md3e-ui/elements` + `md3e-ui/native-bridge` | 主桌面 Electron、LAN 网页端、以及未来轻量 WebView2 / Android 混合宿主共享同一套 `eit` UI 代码 |

#### 迁移路径（绞杀者模式，保证全周期可运行）
1. **UI-Stage 1（共轨引入 `eit`）**：在渲染进程接入 `md3e-ui` tokens、主题引擎与 `<md3e-*>` 组件体系；**所有新增 AIO 核心工作区**（`OmniBar`、`Explore`、`Watch/Cinema`、`Edit`、`Context & Co-Pilot Drawer`、`LAN Web v2`）全部直接基于 `eit` 构建，通过统一信号/状态桥与既有 Store 互通。
2. **UI-Stage 2（全面收敛至 `eit`）**：将原有 Vue/Reka 音乐页面（`Library`、`Collection`、`Artist`、`Settings`、桌面歌词/灵动岛/小组件）逐模块迁入 `eit` 现代响应式内核（`signals` + `html` + `<md3e-*>`），最终移除双套 UI 依赖，统一设计语言与渲染性能。

#### 四柱一抽屉信息架构
1. **OmniBar（顶部全域指挥栏）**：跨源聚合搜索 + 任意链接/本地路径粘贴直达 + 模态切换（`全部 | 音乐 | 视频 | 直播 | 播客`）+ 源作用域筛选。
2. **Explore（全能探索）**：个性化续看续听、多源音乐推荐/FM、Bilibili/YouTube 订阅动态与热门瀑布流、直播状态、创作者/频道聚合页。
3. **Library（统一跨源媒体库）**：本地音视频库、跨源混合歌单/播单（SQLite 按 `MediaRef` 索引）、稍后再看/稍后再听、订阅与收藏、历史记录、下载与离线缓存。
4. **Watch & Listen（双模沉浸舞台）**：Hi-Fi 音乐舞台（经典/AM 歌词/频谱/动态壁纸）与 Cinema 影院舞台（VLC 画布/弹幕/多字幕/音轨/章节/画幅/一键切纯音频/一键送入 Edit）无缝切换，离开影院自动收缩为 `floating-window` 迷你画中画。
5. **Edit（全功能媒体编辑工作台）**：左素材箱（`tree-view` + 从当前播放/Library 一键导入）+ 中上实时预览（VLC/Canvas 合成）+ 右属性与特效检视器 + 底部多轨时间轴（`canvas-surface` + `split-pane`）。
6. **Context & Co-Pilot Drawer（右侧可折叠抽屉）**：混合队列、实时评论/弹幕、字幕/歌词全文检索与点击跳转、章节与技术规格、**MCP / COIT 协同与审批面板**。

---

### 3.4 渐进式全功能编辑引擎（`shared/edit/` & `electron/main/edit/`）

#### 面向全功能 NLE 的工程数据底座（一步到位设计，分期实现能力）
从第一版就避免“单段裁剪”的死胡同，建立标准化非破坏性工程模型 `EditProject`：
- **Media Pool（素材池）**：引用任意 `MediaRef`（本地文件、已下载在线素材、COIT Range 流/代理文件），附带 `ffprobe` 缓存、音频波形峰值索引与视频缩略图精灵图。
- **Timeline（多轨时间轴）**：支持多条 `video` / `audio` / `subtitle` / `marker` 轨道；每条轨道包含有序 `Clip`（`sourceRef`、`inMs`、`outMs`、`timelineStartMs`、`speed`、`volume`、`opacity`、`transform`、`effects[]`、`keyframes[]`、`transitions`）。
- **Command History（命令与补丁栈）**：所有剪辑操作（`clip.split`、`clip.trim`、`clip.move`、`track.add`、`effect.set`、`subtitle.upsert`、`marker.add`）均以纯结构化 Command 表达，支持完整 Undo/Redo、JSON 工程持久化，并直接映射为 MCP 工具供 AI 协同剪辑。
- **Render Graph & Proxy Engine**：
  - 本地原生 FFmpeg + 硬件编解码 Worker 执行：快速无损直拷（Stream Copy）、复杂滤镜图多轨合成（`filter_complex`）、代理素材生成（Proxy Media）、精确帧提取与多预设导出（MP4/MKV/WebM/FLAC/WAV/MP3/SRT/ASS）。
  - 可选将重渲染任务委派至已连接的 COIT 节点执行（对接 COIT #61）。

#### Edit 功能演进阶梯
- **Edit v1（高频刚需 MVP）**：波形/缩略图单/双轨时间轴、精准打点裁剪与多段拼接、视频一键无损提取音频入库、抽帧、字幕/歌词时间轴编辑与元数据/封面批量编辑、Stream Copy 与常用转码导出。
- **Edit v2（多轨合成与特效）**：多轨画中画/音轨混音/关键帧包络（音量/缩放/位置/透明度）、转场与基础调色/音频 DSP（降噪/EQ/压缩/响度归一化）、多字幕轨烧录与软封装。
- **Edit v3（全功能 NLE 与 AI 深度协同）**：代理剪辑工作流、节拍/静音/场景自动切点（复用现有 `automix-worker` 节拍/人声分离能力）、AI 字幕转录与按文案剪辑（Text-Based Editing）、可插拔特效/滤镜节点与远端 COIT 分布式渲染队列。

---

### 3.5 MCP 与 COIT 双向协同架构（含反向需求清单）

#### SPlayer-AIO 作为规范 MCP Server（对接 COIT 与外部 AI）
- **传输与鉴权**：纯净 Streamable HTTP 端点（无 query/fragment，`Authorization: Bearer <token>`），内置一键导出符合 `coit provider import-mcp` 的配置，全面标注 `readOnlyHint` / `destructiveHint` / `idempotentHint`，写操作支持 `idempotency_key`，长任务通过 `_meta.progressToken` + `notifications/progress` 上报进度。
- **全领域工具集**：
  - `explore.*`：跨源聚合搜索、推荐/订阅流拉取、URL/媒体详情与字幕/评论抓取
  - `playback.*`：全模态播控、队列管理、画质/音质/音轨/字幕/弹幕/引擎切换、视频 ↔ 纯音频切换
  - `library.*`：跨源混合歌单、稍后再看、收藏、历史与下载任务
  - `edit.*`：工程创建/读取、时间轴 Command 批处理（打点/裁剪/拼接/字幕/标记/音轨提取/抽帧）、导出任务提交与回执查询
- **MCP Resources**：`media://now-playing`、`media://queue`、`media://current-transcript`（实时歌词/字幕原文）、`media://edit-project/{id}`。

#### SPlayer-AIO 作为 COIT 客户端 + 已提交的 COIT 反向需求
在 `welkin-moon/coit` 已创建 4 个架构增强 Issue，用于打通 SPlayer-AIO 全功能演进的跨仓库协作边界：
- **COIT #61**（`https://github.com/welkin-moon/coit/issues/61`）：扩展原生 `media` Provider 支持大文件只读引用、可配置大体积/长时长/并发预算、无损直拷、多轨/字幕保留与流式进度。
- **COIT #62**（`https://github.com/welkin-moon/coit/issues/62`）：为已授权客户端提供支持 HTTP `Range` / `Seek` 的受控媒体流式读取端点（让 SPlayer-AIO 零拷贝流播 COIT 节点上的本地/S3/WebDAV/Drive/Peer 媒体）。
- **COIT #63**（`https://github.com/welkin-moon/coit/issues/63`）：支持上游 MCP 实时事件订阅（SSE / `resources/subscribe`）与 `tools/list_changed` 受控目录刷新。
- **COIT #64**（`https://github.com/welkin-moon/coit/issues/64`）：增加受控人工审批/确认原语（handoff 确认或有限 `elicitation` 转发），保障 AI 驱动高影响剪辑/下载/删除操作的人机确认闭环。

---

## 4. 分阶段里程碑与 Git / PR 交付计划

每个 Milestone 均通过独立功能分支（必要时使用 `D:/code/worktrees/SPlayer-Next/<branch>` 并行 worktree）开发，完成类型检查、契约测试与构建验证后通过 PR 合入 `fork/dev`。

```mermaid
flowchart LR
    M1["M1\n全模态统一源层\nMediaItem + Registry\n跨源混合库"] --> M2["M2\n双核引擎 + libVLC\nMediaBackend + vlc-engine\n通用 StreamRelay"]
    M2 --> M3["M3\n在线视频模块\nBilibili(b23) + YouTube\nDASH/弹幕/字幕/纯音频切换"]
    M3 --> M4["M4\neit (md3e-ui) UI 大改\n四柱工作台 + OmniBar\nExplore / Cinema / PiP"]
    M4 --> M5["M5\nEdit 工作台 v1->v3\nNLE 工程底座 / 多轨时间轴\nFFmpeg+GPU 本地渲染"]
    M5 --> M6["M6\nMCP v2 + COIT 双向闭环\n全领域工具/Resources\n对接 COIT #61-#64"]
```

| 里程碑 | 核心交付物 | 关键验收标准 |
| :--- | :--- | :--- |
| **M1：全模态统一源层** | `shared/media/`、`MediaSourceRegistry`、现有 7 类音源迁移为 Provider、SQLite 跨源 `MediaRef` 混排歌单与收藏 | 全部既有前后端单测（957+）与 Rust 测试零回归；新建歌单可同时混排本地、NCM、QM、KG、YTM、流媒体与插件曲目；Provider Conformance 测试通过 |
| **M2：双核引擎与 VLC 融合** | `electron/main/media/`（`MediaBackend`、`MediaRouter`、`AudioEngineBackend`）、`native/vlc-engine` 独立 Worker、动态 libVLC 加载与探测、通用 `StreamRelay` | 音乐播放零回归（WASAPI 独占/Gapless/AutoMix/FFT）；本地 MKV/MP4 硬解播放、多音轨/ASS/SRT 字幕切换、RTSP/HLS/SMB 流播放稳定；`vlc-worker` 异常退出可自动拉起恢复 |
| **M3：在线视频源模块** | `bilibili`（b23/BV/番剧/直播/DASH/弹幕/CC/评论）与 `youtube`（视频/频道/字幕/章节/直播）Provider、扩展 `streaming` 影视与 `local-video` 扫描 | 粘贴 `b23.tv` / `youtube.com` 链接或聚合搜索可直接播放高清视频与弹幕字幕；一键切换「纯音频后台听」无缝交接至 Rust `audio-engine` 保持精准进度 |
| **M4：`eit` 整体 UI 大改** | 引入 `md3e-ui` (`eit`) 视觉与组件体系；落地四柱工作台、OmniBar、Explore 聚合流、Cinema 影院舞台、`floating-window` 迷你 PiP、右侧 Context & Co-Pilot Drawer；逐步迁出旧 Vue/Reka 壳层 | 支持 `solar`/`mica`/`metro` 人格切换与 OKLCH 封面动态配色；任一模块均可自由切换源作用域与内容模态；离开影院自动悬浮 PiP 播放不中断 |
| **M5：全功能 Edit 工作台** | `shared/edit/` 非破坏性多轨 `EditProject` + Command/Undo 栈、`electron/main/edit/` FFmpeg+GPU 渲染与波形/缩略图索引器、`eit` 多轨时间轴 UI（v1 裁剪/提取/抽帧/字幕 -> v2 多轨/关键帧/转场/调色 -> v3 代理剪辑/AI 文本剪辑） | 大文件（>4GB / 4K60）零卡顿预览与导出；无损 Stream Copy 与多轨合成可用；所有剪辑动作支持完整 Undo/Redo 与工程持久化 |
| **M6：MCP v2 与 COIT 双向协同** | 全领域 MCP 工具（`explore.*`/`playback.*`/`library.*`/`edit.*`）与 `media://` Resources、`coit provider import-mcp` 一键对接、SPlayer-AIO 内置 COIT Client（接入 COIT #61–#64 远端渲染、Range 流播、事件订阅与审批流） | 通过真实 `coit` 节点 `import-mcp` 导入与端到端人机协同验收（AI 读字幕摘要 -> 标记高光片段写入 Edit 工程 -> 人类审批后导出） |

---

## 5. 工程纪律与风险控制

1. **并行推进策略**：M1（统一源层）与 M2（`MediaBackend` + `vlc-engine`）边界完全正交，可使用 `D:/code/worktrees/SPlayer-Next/` 下的独立 worktree 并行开发；M4 引入 `eit` 采用绞杀者模式，确保主干 `dev` 在任何阶段都可编译、可测试、可日常使用。
2. **许可证与分发合规**：`libvlc` 与可选 `ffmpeg` 二进制均采用独立运行时动态加载 / 子进程调用边界，不进行静态链接污染；默认自动探测本机已安装运行时，并提供受控按需下载与自定义路径配置。
3. **契约测试先行**：为 `MediaSourceProvider`、`MediaBackend`、`EditCommand` 与 `MCP Tool Schema` 分别建立自动化契约测试，防止在多源与双引擎扩展中引入隐性回归。

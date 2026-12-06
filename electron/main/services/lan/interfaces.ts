import type { LanInterface } from "@shared/types/lan";

/** Prefer physical Wi-Fi/Ethernet over VPN, tunnels and virtual switches. */
export const sortLanInterfaces = (candidates: LanInterface[]): LanInterface[] => {
  const score = ({ name, address }: LanInterface): number => {
    const virtual =
      /(?:^vEthernet|WSL|Hyper-V|VMware|VirtualBox|Docker|Tailscale|ZeroTier|tun|tap|vpn|warp|optun|vgate)/i;
    const physical = /(?:wlan|wi-?fi|ethernet|以太网|无线)/i;
    return (
      (physical.test(name) ? 80 : 0) -
      (virtual.test(name) ? 150 : 0) +
      (/^192\.168\./.test(address) ? 20 : /^10\./.test(address) ? 10 : 0) +
      (/^(?:wlan|wi-?fi|ethernet|以太网)$/i.test(name.trim()) ? 10 : 0)
    );
  };
  return [...candidates].sort((a, b) => score(b) - score(a));
};

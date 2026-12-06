import assert from "node:assert/strict";
import test from "node:test";
import { sortLanInterfaces } from "./interfaces";

test("局域网优先选择实际 WLAN/以太网，虚拟代理网卡排在最后", () => {
  const options = [
    { name: "vgate0", address: "172.30.193.160" },
    { name: "optun", address: "10.2.3.5" },
    { name: "WLAN 4", address: "192.168.137.1" },
    { name: "WLAN", address: "192.168.5.30" },
    { name: "vEthernet (WSL)", address: "172.27.240.1" },
  ];
  const sorted = sortLanInterfaces(options);
  assert.equal(sorted[0].address, "192.168.5.30");
  assert.equal(sorted[1].address, "192.168.137.1");
  assert.ok(sorted.findIndex((item) => item.name === "optun") > 1);
  assert.ok(sorted.findIndex((item) => item.name === "vEthernet (WSL)") > 1);
  assert.equal(options[0].name, "vgate0", "不能改变 Node 返回的原始网卡列表");
});

test("没有普通物理网卡时仍然保留可用虚拟网卡", () => {
  const options = [
    { name: "tun0", address: "10.1.1.2" },
    { name: "vEthernet", address: "172.27.1.1" },
  ];
  assert.equal(sortLanInterfaces(options).length, options.length);
});

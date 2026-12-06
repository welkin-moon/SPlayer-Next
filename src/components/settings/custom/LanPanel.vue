<script setup lang="ts">
import { renderSVG } from "uqr";
import type { LanInterface, LanStatus } from "@shared/types/lan";

const { t, locale } = useI18n();
const chinese = computed(() => locale.value === "zh-CN");
const interfaces = shallowRef<LanInterface[]>([]);
const selected = ref("");
const port = ref(14560);
const status = shallowRef<LanStatus | null>(null);
const busy = ref(false);
const error = ref("");
const copied = ref(false);
const clock = ref(Date.now());
let clockTimer: ReturnType<typeof setInterval> | undefined;
let statusTimer: ReturnType<typeof setInterval> | undefined;
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const remaining = computed(() =>
  status.value ? Math.max(0, Math.ceil((status.value.pairingExpiresAt - clock.value) / 1000)) : 0,
);
const expiration = computed(() => {
  const min = Math.floor(remaining.value / 60);
  const sec = String(remaining.value % 60).padStart(2, "0");
  return min + ":" + sec;
});
const qr = computed(() => {
  if (!status.value || !remaining.value) return "";
  const url = new URL(status.value.address);
  url.hash = "pair=" + status.value.pairingCode;
  return "data:image/svg+xml," + encodeURIComponent(renderSVG(url.href));
});

const refreshStatus = async (): Promise<void> => {
  if (busy.value) return;
  try {
    status.value = await window.api.lan.status();
    clock.value = Date.now();
  } catch {
    // Leave the currently displayed status visible; allow retry via the controls.
  }
};

onMounted(async () => {
  try {
    [interfaces.value, status.value] = await Promise.all([
      window.api.lan.listInterfaces(),
      window.api.lan.status(),
    ]);
    // Physical Wi-Fi/Ethernet interfaces come before virtual adapters.
    selected.value = interfaces.value[0]?.address ?? "";
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("lanWeb.startError");
  }
  clockTimer = setInterval(() => {
    clock.value = Date.now();
  }, 1000);
  statusTimer = setInterval(() => {
    if (status.value && status.value.pairingExpiresAt <= Date.now()) void refreshStatus();
  }, 10_000);
});

onBeforeUnmount(() => {
  clearInterval(clockTimer);
  clearInterval(statusTimer);
  clearTimeout(copyTimer);
});

const toggle = async (): Promise<void> => {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (status.value) {
      await window.api.lan.stop();
      status.value = null;
    } else {
      status.value = await window.api.lan.start(selected.value, port.value);
    }
    clock.value = Date.now();
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    error.value = message.includes("EADDRINUSE")
      ? chinese.value
        ? "端口已被其他程序占用，请更换端口"
        : "This port is already in use. Choose another port."
      : message || t("lanWeb.startError");
  } finally {
    busy.value = false;
  }
};

const renew = async (): Promise<void> => {
  if (!status.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    status.value = await window.api.lan.renewPairing();
    clock.value = Date.now();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("lanWeb.startError");
  } finally {
    busy.value = false;
  }
};

const copyAddress = async (): Promise<void> => {
  if (!status.value) return;
  try {
    // Intentionally copy the plain address, not the secret-bearing QR pairing URL.
    await navigator.clipboard.writeText(status.value.address);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => (copied.value = false), 2100);
  } catch {
    error.value = chinese.value
      ? "无法自动复制，请手动选中访问地址"
      : "Could not copy automatically. Select the address manually.";
  }
};
</script>

<template>
  <section class="flex min-w-0 flex-col gap-4 py-3 text-on-surface">
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-start gap-3">
        <span
          class="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary/12 text-primary"
        >
          <IconLucideWifi class="size-6" aria-hidden="true" />
        </span>
        <div class="min-w-0">
          <h3 class="font-semibold">{{ chinese ? "局域网遥控" : "LAN Web Remote" }}</h3>
          <p class="mt-1 text-sm leading-relaxed text-on-surface-variant">
            {{ t("lanWeb.description") }}
          </p>
        </div>
      </div>
      <span
        class="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold"
        :class="
          status ? 'bg-primary/12 text-primary' : 'bg-surface-container text-on-surface-variant'
        "
        role="status"
      >
        <span
          class="size-1.5 rounded-full"
          :class="status ? 'bg-primary' : 'bg-on-surface-variant'"
        />
        {{ status ? (chinese ? "已开启" : "Running") : chinese ? "未开启" : "Stopped" }}
      </span>
    </div>

    <div
      v-if="status"
      class="grid min-w-0 gap-5 rounded-2xl border border-outline-variant/70 bg-surface-panel p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:p-5"
    >
      <div class="min-w-0 space-y-4">
        <div>
          <p class="text-xs font-medium text-on-surface-variant">
            {{ chinese ? "手机或浏览器访问" : "Open on your phone or browser" }}
          </p>
          <div class="mt-2 flex min-w-0 items-center gap-2">
            <a
              class="min-w-0 truncate rounded-lg font-mono text-sm text-primary underline-offset-2 hover:underline"
              :href="status.address"
              target="_blank"
              rel="noopener noreferrer"
              :title="status.address"
            >
              {{ status.address }}
            </a>
            <button
              class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary transition-colors hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-primary"
              type="button"
              :aria-label="
                copied ? (chinese ? '已复制' : 'Copied') : chinese ? '复制访问地址' : 'Copy address'
              "
              @click="copyAddress"
            >
              <IconLucideCheck v-if="copied" class="size-4" aria-hidden="true" />
              <IconLucideCopy v-else class="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div>
          <p class="text-xs font-medium text-on-surface-variant">
            {{ chinese ? "一次性配对码" : "Temporary pairing code" }}
          </p>
          <code
            class="mt-2 block break-all rounded-xl bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed select-all"
          >
            {{ status.pairingCode }}
          </code>
          <p class="mt-2 text-xs text-on-surface-variant" aria-live="polite">
            <template v-if="remaining > 0">
              {{ chinese ? "剩余有效期" : "Valid for" }} {{ expiration }}
            </template>
            <template v-else>
              {{ chinese ? "已过期，请刷新配对码" : "Expired. Refresh the pairing code." }}
            </template>
          </p>
        </div>

        <div class="flex flex-wrap gap-2">
          <button
            class="inline-flex min-h-10 items-center gap-2 rounded-xl border border-outline-variant px-3 py-2 text-sm font-medium transition-colors hover:bg-primary/10 disabled:opacity-55"
            type="button"
            :disabled="busy"
            @click="renew"
          >
            <IconLucideRefreshCw class="size-4" aria-hidden="true" />
            {{ chinese ? "刷新配对码" : "Renew pairing code" }}
          </button>
          <button
            class="inline-flex min-h-10 items-center gap-2 rounded-xl border border-outline-variant px-3 py-2 text-sm font-medium transition-colors hover:bg-primary/10 disabled:opacity-55"
            type="button"
            :disabled="busy"
            @click="toggle"
          >
            <IconLucideSquare class="size-4" aria-hidden="true" />
            {{ t("lanWeb.stop") }}
          </button>
        </div>
      </div>

      <div
        class="flex min-w-0 flex-col items-center justify-start gap-2 rounded-2xl bg-surface p-3 sm:w-48"
      >
        <img
          v-if="qr"
          :src="qr"
          :alt="t('lanWeb.qr')"
          class="aspect-square w-40 max-w-full rounded-lg bg-white p-1"
        />
        <span
          v-else
          class="grid size-40 place-items-center rounded-lg bg-surface-container text-on-surface-variant"
        >
          <IconLucideRefreshCw class="size-7" aria-hidden="true" />
        </span>
        <span class="text-center text-xs leading-relaxed text-on-surface-variant">
          {{ chinese ? "手机扫码即可配对" : "Scan to pair your phone" }}
        </span>
      </div>
    </div>

    <div
      v-else
      class="grid min-w-0 gap-4 rounded-2xl border border-outline-variant/70 bg-surface-panel p-4 sm:p-5"
    >
      <label class="min-w-0 text-sm font-medium">
        {{ t("lanWeb.interface") }}
        <select
          v-model="selected"
          class="mt-2 min-h-11 w-full min-w-0 rounded-xl border border-outline-variant bg-surface px-3 py-2 text-on-surface"
        >
          <option value="" disabled>{{ t("lanWeb.noInterface") }}</option>
          <option v-for="(item, index) in interfaces" :key="item.address" :value="item.address">
            {{ item.name }} · {{ item.address
            }}{{ index === 0 ? (chinese ? "（推荐）" : " (recommended)") : "" }}
          </option>
        </select>
      </label>
      <label class="text-sm font-medium">
        {{ t("lanWeb.port") }}
        <input
          v-model.number="port"
          type="number"
          min="1024"
          max="65535"
          class="mt-2 min-h-11 w-35 max-w-full rounded-xl border border-outline-variant bg-surface px-3 py-2 text-on-surface"
        />
      </label>
      <button
        class="inline-flex min-h-11 w-fit items-center gap-2 rounded-xl bg-primary px-4 py-2 font-semibold text-on-primary transition-opacity hover:opacity-90 disabled:opacity-50"
        type="button"
        :disabled="busy || !selected || !Number.isInteger(port) || port < 1024 || port > 65535"
        @click="toggle"
      >
        <IconLucidePlay class="size-4" aria-hidden="true" />
        {{ t("lanWeb.start") }}
      </button>
    </div>

    <p
      v-if="error"
      role="alert"
      class="rounded-xl bg-primary-container px-3 py-2.5 text-sm text-on-primary-container"
    >
      {{ error }}
    </p>
    <p class="flex items-start gap-2 text-xs leading-relaxed text-on-surface-variant">
      <IconLucideShieldCheck class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {{
          chinese
            ? "仅在你选定的局域网网卡上开放，连接前需配对。手机须与电脑处于同一网络；无法打开时，请检查 Windows 防火墙是否允许此程序的专用网络入站连接。刷新配对码不会断开已经配对的设备。"
            : "Available only on the selected LAN interface and protected by pairing. Keep your phone on the same network. If the page cannot open, allow this app through Windows Firewall on private networks. Renewing the pairing code keeps existing sessions connected."
        }}
      </span>
    </p>
  </section>
</template>

<script setup lang="ts">
import { renderSVG } from "uqr";
import type { LanInterface, LanStatus } from "@shared/types/lan";

const { t, locale } = useI18n();
const chinese = computed(() => locale.value === "zh-CN");
const interfaces = shallowRef<LanInterface[]>([]);
const selected = ref("");
const port = ref(14560);
const password = ref("");
const showPassword = ref(false);
const status = shallowRef<LanStatus | null>(null);
const busy = ref(false);
const error = ref("");
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const passwordValid = computed(
  () =>
    password.value.length === 0 ||
    (password.value.length >= 4 && password.value.length <= 64 && !!password.value.trim()),
);
const qr = computed(() =>
  status.value ? "data:image/svg+xml," + encodeURIComponent(renderSVG(status.value.address)) : "",
);

onMounted(async () => {
  try {
    [interfaces.value, status.value] = await Promise.all([
      window.api.lan.listInterfaces(),
      window.api.lan.status(),
    ]);
    selected.value = interfaces.value[0]?.address ?? "";
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("lanWeb.startError");
  }
});
onBeforeUnmount(() => clearTimeout(copyTimer));

const toggle = async (): Promise<void> => {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (status.value) {
      await window.api.lan.stop();
      status.value = null;
    } else {
      status.value = await window.api.lan.start(selected.value, port.value, password.value);
      password.value = ""; // Do not retain the password in the desktop form.
    }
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

const copyAddress = async (): Promise<void> => {
  if (!status.value) return;
  try {
    await navigator.clipboard.writeText(status.value.address);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => (copied.value = false), 2100);
  } catch {
    error.value = chinese.value
      ? "无法自动复制，请手动选择访问地址"
      : "Could not copy. Select and copy the address manually.";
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
        class="inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1.5 text-xs font-semibold"
        role="status"
        :class="status ? 'text-primary' : 'text-on-surface-variant'"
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
              type="button"
              class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary hover:bg-primary/20"
              :aria-label="
                copied ? (chinese ? '已复制' : 'Copied') : chinese ? '复制地址' : 'Copy address'
              "
              @click="copyAddress"
            >
              <IconLucideCheck v-if="copied" class="size-4" aria-hidden="true" />
              <IconLucideCopy v-else class="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div class="rounded-xl bg-surface px-3 py-3 text-sm">
          <span class="flex items-center gap-2 font-semibold">
            <IconLucideLockKeyhole
              v-if="status.passwordProtected"
              class="size-4 text-primary"
              aria-hidden="true"
            />
            <IconLucideLockOpen v-else class="size-4 text-on-surface-variant" aria-hidden="true" />
            {{
              status.passwordProtected
                ? chinese
                  ? "已启用访问密码"
                  : "Password required"
                : chinese
                  ? "免密访问"
                  : "No password"
            }}
          </span>
          <p class="mt-1.5 text-xs leading-relaxed text-on-surface-variant">
            {{
              status.passwordProtected
                ? chinese
                  ? "扫码后输入设置的密码即可控制播放，无需限时配对码。"
                  : "Scan the QR code and enter your password. No expiring pairing code."
                : chinese
                  ? "同一局域网内能访问此地址的设备均可控制播放。"
                  : "Anyone on this LAN who can open the link can control playback."
            }}
          </p>
        </div>

        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="inline-flex min-h-10 items-center gap-2 rounded-xl border border-outline-variant px-3 py-2 text-sm font-medium hover:bg-primary/10 disabled:opacity-55"
            :disabled="busy"
            @click="toggle"
          >
            <IconLucideSquare class="size-4" aria-hidden="true" />
            {{ t("lanWeb.stop") }}
          </button>
          <p class="w-full text-xs text-on-surface-variant">
            {{
              chinese
                ? "更改访问密码：先停止，再使用新密码开启。"
                : "To change the password, stop and start the remote again."
            }}
          </p>
        </div>
      </div>

      <div class="flex min-w-0 flex-col items-center gap-2 rounded-2xl bg-surface p-3 sm:w-48">
        <img
          :src="qr"
          :alt="t('lanWeb.qr')"
          class="aspect-square w-40 max-w-full rounded-lg bg-white p-1"
        />
        <span class="text-center text-xs text-on-surface-variant">
          {{ chinese ? "扫码打开控制面板" : "Scan to open the remote" }}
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

      <div class="min-w-0">
        <label for="lan-password" class="text-sm font-medium">
          {{ chinese ? "访问密码（可选）" : "Access password (optional)" }}
        </label>
        <div class="mt-2 flex min-w-0 items-center gap-2">
          <input
            id="lan-password"
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="new-password"
            maxlength="64"
            spellcheck="false"
            :placeholder="
              chinese
                ? '留空免密，或设置 4 位以上密码'
                : 'Leave blank, or set at least 4 characters'
            "
            :aria-invalid="!passwordValid"
            class="min-h-11 min-w-0 flex-1 rounded-xl border border-outline-variant bg-surface px-3 py-2 text-on-surface"
          />
          <button
            type="button"
            class="grid size-11 shrink-0 place-items-center rounded-xl border border-outline-variant"
            :aria-label="
              showPassword
                ? chinese
                  ? '隐藏密码'
                  : 'Hide password'
                : chinese
                  ? '显示密码'
                  : 'Show password'
            "
            @click="showPassword = !showPassword"
          >
            <IconLucideEyeOff v-if="showPassword" class="size-5" aria-hidden="true" />
            <IconLucideEye v-else class="size-5" aria-hidden="true" />
          </button>
        </div>
        <p class="mt-1.5 text-xs leading-relaxed text-on-surface-variant">
          {{
            password
              ? chinese
                ? "自定义密码仅在本次服务运行期间有效，不要求复杂密码。"
                : "The custom password is kept only while this LAN server is running."
              : chinese
                ? "当前为免密模式。任何能连接该局域网地址的设备均可控制播放器。"
                : "No password: any device that can reach this LAN address may control playback."
          }}
        </p>
        <p v-if="!passwordValid" role="alert" class="mt-1 text-xs text-primary">
          {{
            chinese
              ? "密码请至少输入 4 位，或完全留空"
              : "Use at least 4 characters, or leave it empty."
          }}
        </p>
      </div>

      <button
        type="button"
        class="inline-flex min-h-11 w-fit items-center gap-2 rounded-xl bg-primary px-4 py-2 font-semibold text-on-primary disabled:opacity-50"
        :disabled="
          busy ||
          !selected ||
          !passwordValid ||
          !Number.isInteger(port) ||
          port < 1024 ||
          port > 65535
        "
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
            ? "服务只绑定选定网卡，不会自动暴露公网。请确保手机与电脑能互通；如打不开，检查 Windows 防火墙。使用密码时仍为局域网 HTTP，请勿在不可信网络中使用常用账号密码。"
            : "The server binds only to the chosen interface. Keep your phone and computer on a reachable network and check Windows Firewall if it fails. LAN HTTP is not encrypted; don't reuse an important password."
        }}
      </span>
    </p>
  </section>
</template>

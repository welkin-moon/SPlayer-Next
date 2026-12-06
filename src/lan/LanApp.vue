<script setup lang="ts">
import { lanError, lanSession } from "./client";

const props = defineProps<{ initialCode: string }>();
const { locale } = useI18n();
const chinese = computed(() => locale.value === "zh-CN");
const code = ref("");
const pending = ref<"session" | "pair" | null>("session");
const problem = ref<"expired" | "invalid" | "connection" | "rejected" | "session" | null>(null);
const desktopPath = computed(() =>
  chinese.value ? "SPlayer Next 设置 → 局域网网页" : "SPlayer Next Settings → LAN Web Player",
);

const feedback = computed(() => {
  switch (problem.value) {
    case "expired":
      return chinese.value
        ? "配对码已过期。请在电脑上重新生成配对码，再扫描新的二维码或输入新码"
        : "This code has expired. Generate a new code on your computer, then scan the new QR code or enter the new code.";
    case "invalid":
      return chinese.value
        ? "配对码不正确，请核对电脑上显示的代码"
        : "This code is incorrect. Check the code shown on your computer.";
    case "connection":
      return chinese.value
        ? "无法连接电脑。请确认设备在同一 Wi-Fi，且电脑上的局域网网页已开启"
        : "Could not reach the computer. Check that both devices are on the same Wi-Fi and the LAN web player is running.";
    case "rejected":
      return chinese.value
        ? "电脑拒绝了请求。请使用设置中显示的网页地址重新打开"
        : "The computer rejected the request. Reopen the web remote using the address shown in Settings.";
    case "session":
      return chinese.value
        ? "会话已结束，请重新配对"
        : "Your session ended. Pair again to control the player.";
    default:
      return "";
  }
});

/**
 * 检查现有会话或提交配对码，只显示已知错误类别
 * @param pairingCode - 省略时检查现有会话
 */
const checkAccess = async (pairingCode?: string): Promise<void> => {
  pending.value = pairingCode ? "pair" : "session";
  problem.value = null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = pairingCode
      ? await fetch("/lan-api/pair", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: pairingCode }),
          signal: controller.signal,
        })
      : await fetch("/lan-api/session", { signal: controller.signal });

    if (response.ok) {
      const result = await response.json();
      if (result?.ok !== true) {
        problem.value = "connection";
        return;
      }
      code.value = "";
      lanError.value = "";
      lanSession.value = true;
      return;
    }
    if (response.status === 401) {
      if (pairingCode) problem.value = "invalid";
      return;
    }
    if (response.status === 403) {
      const result = await response.json().catch(() => null);
      problem.value = pairingCode && result?.error === "pair_expired" ? "expired" : "rejected";
      return;
    }
    problem.value = "connection";
  } catch {
    problem.value = "connection";
  } finally {
    clearTimeout(timeout);
    pending.value = null;
  }
};

/** 核对手动输入格式并提交配对 */
const pair = (): void => {
  if (pending.value) return;
  const value = code.value.trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(value)) {
    problem.value = "invalid";
    return;
  }
  void checkAccess(value);
};

onMounted(() => {
  document.documentElement.lang = locale.value;
  void checkAccess(props.initialCode ? props.initialCode.toLowerCase() : undefined);
});

watch(lanSession, (paired, wasPaired) => {
  if (!paired && wasPaired) problem.value = "session";
});
</script>

<template>
  <RouterView v-if="lanSession" />
  <main v-else class="pair-screen grid place-items-center bg-app text-on-surface">
    <section
      class="pair-card w-full max-w-md rounded-3xl border border-outline-variant bg-surface-panel"
      aria-labelledby="pair-title"
    >
      <div class="mb-5 flex items-center gap-3 font-semibold">
        <img src="/icons/logo.svg" alt="" class="size-10" />
        <span>SPlayer Next</span>
      </div>
      <h1 id="pair-title" class="text-2xl font-bold sm:text-3xl">
        {{ chinese ? "连接电脑播放器" : "Connect to your player" }}
      </h1>
      <p class="mt-2 text-sm leading-relaxed text-on-surface-variant">
        {{
          chinese
            ? "让设备连接同一 Wi-Fi，再扫描电脑上的二维码或输入配对码"
            : "Join the same Wi-Fi, then scan the QR code on your computer or enter the pairing code."
        }}
      </p>
      <p class="mt-2 flex items-start gap-2 text-sm font-medium">
        <IconLucideMonitor class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        {{ desktopPath }}
      </p>
      <div
        v-if="feedback"
        class="mt-4 flex items-start gap-2 rounded-xl bg-primary-container p-3 text-sm leading-relaxed text-on-primary-container"
        role="alert"
      >
        <IconLucideCircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p id="pair-feedback">{{ feedback }}</p>
      </div>
      <form class="mt-5 grid gap-2" :aria-busy="!!pending" @submit.prevent="pair">
        <label for="pair-code" class="text-sm font-semibold">
          {{ chinese ? "配对码" : "Pairing code" }}
        </label>
        <input
          id="pair-code"
          v-model="code"
          class="min-h-12 min-w-0 rounded-xl border border-outline-variant bg-surface px-3 font-mono"
          type="password"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          maxlength="32"
          :disabled="!!pending"
          :aria-invalid="problem === 'invalid' || problem === 'expired' ? true : undefined"
          :aria-describedby="feedback ? 'pair-feedback' : undefined"
          required
        />
        <button
          class="mt-2 min-h-12 rounded-xl border-none bg-primary px-4 font-semibold text-on-primary disabled:op-65"
          type="submit"
          :disabled="!!pending"
        >
          {{ chinese ? "配对" : "Pair" }}
        </button>
      </form>
      <p v-if="pending" class="mt-3 text-sm text-on-surface-variant" role="status">
        {{
          pending === "pair"
            ? chinese
              ? "正在配对…"
              : "Pairing…"
            : chinese
              ? "正在检查连接…"
              : "Checking connection…"
        }}
      </p>
      <button
        v-if="problem === 'connection' && !pending"
        class="mt-2 min-h-11 rounded-lg border-none bg-transparent px-2 text-sm font-semibold text-primary hover:bg-primary/10"
        type="button"
        @click="checkAccess(code.trim() ? undefined : props.initialCode.toLowerCase() || undefined)"
      >
        {{ chinese ? "重试连接" : "Retry connection" }}
      </button>
    </section>
  </main>
  <SToast v-if="lanSession" :max="1" />
  <SDialogProvider v-if="lanSession" />
</template>

<style scoped>
.pair-screen {
  min-height: 100dvh;
  height: 100dvh;
  overflow-y: auto;
  padding: max(1rem, env(safe-area-inset-top)) max(1rem, env(safe-area-inset-right))
    max(1rem, env(safe-area-inset-bottom)) max(1rem, env(safe-area-inset-left));
  background-image: radial-gradient(
    ellipse at 50% 0%,
    rgb(var(--s-primary) / 0.12),
    transparent 72%
  );
}

.pair-card {
  padding: clamp(1rem, 5vw, 2rem);
  box-shadow: 0 16px 48px rgb(0 0 0 / 0.1);
}

.pair-card :is(input, button):focus-visible {
  outline: 2px solid rgb(var(--s-primary));
  outline-offset: 3px;
}
</style>

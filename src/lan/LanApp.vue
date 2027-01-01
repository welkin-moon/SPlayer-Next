<script setup lang="ts">
import { lanError, lanPasswordProtected, lanSession } from "./client";

const { locale } = useI18n();
const chinese = computed(() => locale.value === "zh-CN");
const password = ref("");
const pending = ref<"session" | "pair" | null>("session");
const problem = ref<"invalid" | "connection" | "rejected" | "session" | "limited" | null>(null);
const desktopPath = computed(() =>
  chinese.value ? "SPlayer-Nexts 设置 → 局域网网页" : "SPlayer-Nexts Settings → LAN Web Player",
);

const feedback = computed(() => {
  switch (problem.value) {
    case "invalid":
      return chinese.value
        ? "密码不正确，请核对电脑上设置的访问密码"
        : "Incorrect password. Check the password set on your computer.";
    case "limited":
      return chinese.value ? "尝试次数过多，请稍后再试" : "Too many attempts. Try again shortly.";
    case "connection":
      return chinese.value
        ? "无法连接电脑。请确认两台设备可以互通，且局域网网页服务已开启"
        : "Could not reach the computer. Check your connection and the LAN web server.";
    case "rejected":
      return chinese.value
        ? "请求被拒绝，请使用电脑设置中显示的局域网地址重新打开"
        : "The server rejected this request. Reopen the URL shown on your computer.";
    case "session":
      return chinese.value
        ? "登录会话已结束，请重新输入密码"
        : "Your session ended. Enter the password again.";
    default:
      return "";
  }
});

/** 无密码服务器自动进入；设置密码的服务器通过验证后获得独立会话 Cookie。 */
const checkAccess = async (enteredPassword?: string): Promise<void> => {
  pending.value = enteredPassword === undefined ? "session" : "pair";
  problem.value = null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response =
      enteredPassword === undefined
        ? await fetch("/lan-api/session", { signal: controller.signal })
        : await fetch("/lan-api/pair", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: enteredPassword }),
            signal: controller.signal,
          });
    if (response.ok) {
      const result = await response.json();
      if (result?.ok !== true) {
        problem.value = "connection";
        return;
      }
      lanPasswordProtected.value = result.passwordProtected === true;
      password.value = "";
      lanError.value = "";
      lanSession.value = true;
      return;
    }
    if (response.status === 401) {
      if (enteredPassword !== undefined) problem.value = "invalid";
      return; // An initial unauthenticated session is expected in password mode.
    }
    if (response.status === 429) {
      problem.value = "limited";
      return;
    }
    problem.value = response.status === 403 ? "rejected" : "connection";
  } catch {
    problem.value = "connection";
  } finally {
    clearTimeout(timeout);
    pending.value = null;
  }
};

const submitPassword = (): void => {
  if (pending.value) return;
  if (password.value.length < 4 || password.value.length > 64) {
    problem.value = "invalid";
    return;
  }
  void checkAccess(password.value);
};

onMounted(() => {
  document.documentElement.lang = locale.value;
  void checkAccess();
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
        <span>SPlayer-Nexts</span>
      </div>
      <h1 id="pair-title" class="text-2xl font-bold sm:text-3xl">
        {{ chinese ? "连接电脑播放器" : "Connect to your player" }}
      </h1>
      <p class="mt-2 text-sm leading-relaxed text-on-surface-variant">
        {{
          chinese
            ? "如果电脑设置了访问密码，在此输入；未设置密码的局域网网页可以直接打开。"
            : "Enter the access password if the desktop has one. Otherwise the LAN remote opens automatically."
        }}
      </p>
      <p class="mt-3 flex items-start gap-2 text-sm font-medium">
        <IconLucideMonitor class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        {{ desktopPath }}
      </p>
      <div
        v-if="feedback"
        class="mt-4 flex items-start gap-2 rounded-xl bg-primary-container p-3 text-sm leading-relaxed text-on-primary-container"
        role="alert"
      >
        <IconLucideCircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p id="password-feedback">{{ feedback }}</p>
      </div>
      <form class="mt-5 grid gap-2" :aria-busy="!!pending" @submit.prevent="submitPassword">
        <label for="lan-access-password" class="text-sm font-semibold">
          {{ chinese ? "访问密码" : "Access password" }}
        </label>
        <input
          id="lan-access-password"
          v-model="password"
          type="password"
          autocomplete="current-password"
          class="min-h-12 min-w-0 rounded-xl border border-outline-variant bg-surface px-3 font-mono"
          minlength="4"
          maxlength="64"
          :disabled="!!pending"
          :aria-invalid="problem === 'invalid' ? true : undefined"
          :aria-describedby="feedback ? 'password-feedback' : undefined"
          required
        />
        <button
          type="submit"
          class="mt-2 min-h-12 rounded-xl border-none bg-primary px-4 font-semibold text-on-primary disabled:op-65"
          :disabled="!!pending"
        >
          {{ chinese ? "连接" : "Connect" }}
        </button>
      </form>
      <p v-if="pending" class="mt-3 text-sm text-on-surface-variant" role="status">
        {{
          pending === "pair"
            ? chinese
              ? "正在验证…"
              : "Checking password…"
            : chinese
              ? "正在连接…"
              : "Connecting…"
        }}
      </p>
      <button
        v-if="problem === 'connection' && !pending"
        type="button"
        class="mt-2 min-h-11 rounded-lg border-none bg-transparent px-2 text-sm font-semibold text-primary hover:bg-primary/10"
        @click="checkAccess()"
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

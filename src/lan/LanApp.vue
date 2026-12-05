<script setup lang="ts">
import { lanError, lanRequest, lanSession } from "./client";

const props = defineProps<{ initialCode: string }>();
const { locale } = useI18n();
const chinese = computed(() => locale.value === "zh-CN");
const code = ref(props.initialCode);
const pending = ref(true);
const failed = ref(false);

/** 用桌面显示的配对码建立浏览器会话 */
const pair = async (): Promise<void> => {
  pending.value = true;
  failed.value = false;
  try {
    await lanRequest("pair", { code: code.value.trim().toLowerCase() });
    lanSession.value = true;
    code.value = "";
  } catch {
    failed.value = true;
  } finally {
    pending.value = false;
  }
};

onMounted(async () => {
  if (props.initialCode) {
    await pair();
    return;
  }
  try {
    await lanRequest("session");
    lanSession.value = true;
  } catch {
    lanSession.value = false;
  } finally {
    pending.value = false;
  }
});
</script>

<template>
  <RouterView v-if="lanSession" />
  <main v-else class="grid min-h-dvh place-items-center bg-app px-6 text-on-surface">
    <form class="w-full max-w-sm flex flex-col items-start gap-4" @submit.prevent="pair">
      <img src="/icons/logo.svg" alt="" class="size-16" />
      <h1 class="text-3xl font-bold">SPlayer Next</h1>
      <label for="pair-code">
        {{ chinese ? "輸入電腦上的配對碼" : "Enter the pairing code shown on your computer" }}
      </label>
      <input
        id="pair-code"
        v-model="code"
        class="w-full rounded-xl border border-on-surface/20 bg-surface-panel p-3 font-mono"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        maxlength="32"
        :disabled="pending"
        required
      />
      <p v-if="failed" role="alert">
        {{
          chinese
            ? "配對失敗，請確認配對碼仍有效"
            : "Pairing failed. Check that the code is still valid."
        }}
      </p>
      <SButton type="primary" :disabled="pending">{{ chinese ? "配對" : "Pair" }}</SButton>
    </form>
  </main>
  <p
    v-if="lanSession && lanError"
    class="fixed top-2 left-1/2 z-100 -translate-x-1/2 rounded-lg bg-surface-panel p-2 shadow-lg"
    role="status"
  >
    {{ chinese ? "無法連線或操作電腦播放器" : "Could not reach or control the desktop player" }}
  </p>
  <SToast v-if="lanSession" :max="1" />
  <SDialogProvider v-if="lanSession" />
</template>

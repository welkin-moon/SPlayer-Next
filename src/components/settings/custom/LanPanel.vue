<script setup lang="ts">
import { renderSVG } from "uqr";
import type { LanInterface, LanStatus } from "@shared/types/lan";

const { t } = useI18n();
const interfaces = ref<LanInterface[]>([]);
const selected = ref("");
const port = ref(14560);
const status = shallowRef<LanStatus | null>(null);
const busy = ref(false);
const error = ref(false);

const qr = computed(() => {
  if (!status.value) return "";
  const url = new URL(status.value.address);
  url.hash = "pair=" + status.value.pairingCode;
  return "data:image/svg+xml," + encodeURIComponent(renderSVG(url.href));
});

onMounted(async () => {
  [interfaces.value, status.value] = await Promise.all([
    window.api.lan.listInterfaces(),
    window.api.lan.status(),
  ]);
  selected.value = interfaces.value[0]?.address ?? "";
});

/** 开启或关闭当前局域网监听 */
const toggle = async (): Promise<void> => {
  error.value = false;
  busy.value = true;
  try {
    if (status.value) {
      await window.api.lan.stop();
      status.value = null;
    } else {
      status.value = await window.api.lan.start(selected.value, port.value);
    }
  } catch {
    error.value = true;
  } finally {
    busy.value = false;
  }
};
</script>

<template>
  <div class="flex flex-col gap-3 py-2">
    <p class="text-sm text-on-surface-variant">{{ t("lanWeb.description") }}</p>
    <div v-if="status" class="flex flex-wrap items-start gap-4">
      <img :src="qr" :alt="t('lanWeb.qr')" class="size-40 rounded-lg bg-white" />
      <div class="flex min-w-0 flex-col gap-2">
        <span class="font-mono">{{ status.address }}</span>
        <span class="break-all font-mono">{{ status.pairingCode }}</span>
        <span class="text-xs">
          {{
            t("lanWeb.expires", { time: new Date(status.pairingExpiresAt).toLocaleTimeString() })
          }}
        </span>
      </div>
    </div>
    <label v-else class="flex flex-col gap-2">
      {{ t("lanWeb.interface") }}
      <select v-model="selected" class="rounded-lg bg-surface-panel p-2">
        <option value="" disabled>{{ t("lanWeb.noInterface") }}</option>
        <option v-for="item in interfaces" :key="item.address" :value="item.address">
          {{ item.name }} · {{ item.address }}
        </option>
      </select>
    </label>
    <label v-if="!status" class="flex items-center gap-2">
      {{ t("lanWeb.port") }}
      <input
        v-model.number="port"
        type="number"
        min="1024"
        max="65535"
        class="w-28 rounded-lg bg-surface-panel p-2"
      />
    </label>
    <p v-if="error" role="alert" class="text-sm">{{ t("lanWeb.startError") }}</p>
    <SButton class="self-start" :disabled="busy || (!status && !selected)" @click="toggle">
      {{ status ? t("lanWeb.stop") : t("lanWeb.start") }}
    </SButton>
  </div>
</template>

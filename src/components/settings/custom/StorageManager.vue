<script setup lang="ts">
import localforage from "localforage";
import { toast } from "@/composables/useToast";
import { dialog } from "@/composables/useDialog";
import { usePlaylistStore } from "@/stores/playlist";
import { useSettingsStore } from "@/stores/settings";
import { useThemeStore } from "@/stores/theme";
import { APP_VERSION } from "@/utils/config";
import {
  mergeRestoredSettingsState,
  mergeRestoredStatusState,
  pickStatusUiPreferences,
  type ConfigBackupPreview,
  type ConfigBackupRendererPayload,
  type ConfigBackupSection,
  type ConfigBackupValidatedPayload,
  type ConfigExportOptions,
} from "@shared/config/backup";

defineOptions({ inheritAttrs: false });

const { t, locale } = useI18n();

type ActionKey = "backup" | "restore" | "resetSettings" | "resetAll";

interface ActionRow {
  key: ActionKey;
  buttonKey: string;
  /** error 类型按钮（红色） */
  destructive?: boolean;
}

interface PendingImportState {
  data: ConfigBackupValidatedPayload;
  preview: ConfigBackupPreview;
}

const rows: ActionRow[] = [
  { key: "backup", buttonKey: "backup.button" },
  { key: "restore", buttonKey: "restore.button" },
  { key: "resetSettings", buttonKey: "resetSettings.button" },
  { key: "resetAll", buttonKey: "resetAll.button", destructive: true },
];

const running = ref<ActionKey | null>(null);

/** 渲染端各 store 持久化到 localStorage 的 key */
const SETTINGS_STORE_KEY = "settings";
const THEME_STORE_KEY = "theme";
const STATUS_STORE_KEY = "status";
/** 用 store ID 定位渲染端偏好的持久化数据 */
const preferenceStores = { settings: useSettingsStore(), theme: useThemeStore() };

const exportDialogOpen = ref(false);
const exporting = ref(false);
const exportOptions = reactive<ConfigExportOptions>({
  portable: true,
  includeTheme: true,
  includeUiPrefs: true,
});

const importDialogOpen = ref(false);
const restoring = ref(false);
const pendingImport = ref<PendingImportState | null>(null);

watch(importDialogOpen, (open) => {
  if (!open && !restoring.value) {
    pendingImport.value = null;
  }
});

/**
 * 读取 localStorage 中的 JSON 持久化对象
 * @param key - localStorage 键名
 * @returns 解析后的值，不存在或损坏时返回 undefined
 */
const readPersistedJson = (key: string): unknown => {
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

/**
 * 格式化备份导出时间
 * @param timestamp - 毫秒时间戳，缺失时为 null
 * @returns 本地化时间文本
 */
const formatExportedAt = (timestamp: number | null): string => {
  if (timestamp === null) return t("settings.restore.preview.unknownTime");
  try {
    return new Intl.DateTimeFormat(locale.value, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
};

/**
 * 获取备份区块的本地化名称
 * @param section - 备份区块标识
 * @returns 区块展示文案
 */
const getSectionLabel = (section: ConfigBackupSection): string =>
  t(`settings.restore.sections.${section}`);

/** 打开导出配置选项弹窗 */
const openExportDialog = (): void => {
  exportDialogOpen.value = true;
};

/** 按用户勾选的选项导出备份文件 */
const confirmExport = async (): Promise<void> => {
  if (exporting.value) return;
  exporting.value = true;
  try {
    preferenceStores.settings.$persist();
    preferenceStores.theme.$persist();
    const renderer: ConfigBackupRendererPayload = {};
    const settingsRaw = readPersistedJson(SETTINGS_STORE_KEY);
    if (settingsRaw && typeof settingsRaw === "object" && !Array.isArray(settingsRaw)) {
      renderer.settings = settingsRaw as Record<string, unknown>;
    }
    if (exportOptions.includeTheme) {
      const themeRaw = readPersistedJson(THEME_STORE_KEY);
      if (themeRaw && typeof themeRaw === "object" && !Array.isArray(themeRaw)) {
        renderer.theme = themeRaw as ConfigBackupRendererPayload["theme"];
      }
    }
    if (exportOptions.includeUiPrefs) {
      const statusPrefs = pickStatusUiPreferences(readPersistedJson(STATUS_STORE_KEY));
      if (statusPrefs) renderer.status = statusPrefs;
    }

    const result = await window.api.config.exportToFile({
      appVersion: APP_VERSION,
      options: {
        portable: exportOptions.portable,
        includeTheme: exportOptions.includeTheme,
        includeUiPrefs: exportOptions.includeUiPrefs,
      },
      renderer,
    });
    if (!result.ok) {
      if (result.reason === "writeFailed") toast.error(t("settings.backup.failed"));
      return;
    }
    exportDialogOpen.value = false;
    toast.success(t("settings.backup.exported"));
  } finally {
    exporting.value = false;
  }
};

/** 选择备份文件并打开导入预览弹窗 */
const handleRestore = async (): Promise<void> => {
  const picked = await window.api.config.importFromFile();
  if (!picked.ok) {
    if (picked.reason === "parseFailed" || picked.reason === "invalidPayload") {
      toast.error(t("settings.restore.invalid"));
    } else if (picked.reason === "readFailed") {
      toast.error(t("settings.restore.failed"));
    }
    return;
  }
  pendingImport.value = {
    data: picked.data,
    preview: picked.preview,
  };
  importDialogOpen.value = true;
};

/** 应用预览中的备份并重启应用 */
const confirmRestore = async (): Promise<void> => {
  const pending = pendingImport.value;
  if (!pending || restoring.value) return;
  restoring.value = true;
  try {
    await preferenceStores.settings.restoreSystem(pending.data.main, {
      portable: pending.data.portable,
    });

    if (pending.data.renderer.settings) {
      const mergedSettings = mergeRestoredSettingsState(
        readPersistedJson(SETTINGS_STORE_KEY),
        pending.data.renderer.settings,
        pending.data.portable,
      );
      preferenceStores.settings.$reset();
      localStorage.setItem(SETTINGS_STORE_KEY, JSON.stringify(mergedSettings));
      preferenceStores.settings.$hydrate();
      preferenceStores.settings.$persist();
    }

    if (pending.data.renderer.theme) {
      preferenceStores.theme.$reset();
      localStorage.setItem(THEME_STORE_KEY, JSON.stringify(pending.data.renderer.theme));
      preferenceStores.theme.$hydrate();
      preferenceStores.theme.$persist();
    }

    if (pending.data.renderer.status) {
      const mergedStatus = mergeRestoredStatusState(
        readPersistedJson(STATUS_STORE_KEY),
        pending.data.renderer.status,
      );
      localStorage.setItem(STATUS_STORE_KEY, JSON.stringify(mergedStatus));
    }

    importDialogOpen.value = false;
    await window.api.system.relaunch();
  } catch (error) {
    console.error("[settings] restore backup failed", error);
    toast.error(t("settings.restore.failed"));
  } finally {
    restoring.value = false;
  }
};

/**
 * 持久化默认偏好后重启，让启动时读取的配置一并生效
 * @param key - 重置设置或清除全部数据
 */
const handleReset = async (key: "resetSettings" | "resetAll"): Promise<void> => {
  const confirmed = await dialog.confirm({
    title: t(`settings.${key}.confirmTitle`),
    content: t(`settings.${key}.confirmDesc`),
    type: key === "resetAll" ? "error" : "warning",
  });
  if (!confirmed) return;
  await preferenceStores.settings.resetSystem();
  if (key === "resetAll") {
    await Promise.all(
      ["playlists", "queue", "library"].map((name) =>
        localforage.createInstance({ name: "splayer", storeName: name }).clear(),
      ),
    );
    await usePlaylistStore().clear();
  }
  for (const store of Object.values(preferenceStores)) {
    store.$reset();
    store.$persist();
  }
  await window.api.system.relaunch();
};

/**
 * 互斥执行存储操作，失败时保留界面并显示反馈
 * @param key - 用户选择的操作
 */
const runAction = async (key: ActionKey): Promise<void> => {
  if (key === "backup") {
    openExportDialog();
    return;
  }
  if (running.value) return;
  running.value = key;
  try {
    if (key === "restore") await handleRestore();
    else await handleReset(key);
  } catch (error) {
    console.error("[settings] storage action failed", key, error);
    const message = key === "restore" ? "settings.restore.failed" : "settings.saveFailed";
    toast.error(t(message));
  } finally {
    running.value = null;
  }
};
</script>

<template>
  <div class="flex flex-col gap-3">
    <div
      v-for="row in rows"
      :key="row.key"
      class="rounded-xl bg-surface-panel border border-solid border-outline-variant/15 px-4 py-3.5 flex items-center justify-between gap-4"
    >
      <div class="min-w-0 flex-1">
        <div class="text-base">{{ t(`settings.${row.key}.label`) }}</div>
        <div class="text-sm text-on-surface-variant/70 mt-0.5">
          {{ t(`settings.${row.key}.description`) }}
        </div>
      </div>
      <SButton
        :type="row.destructive ? 'error' : 'primary'"
        variant="secondary"
        :loading="running === row.key"
        :disabled="running !== null && running !== row.key"
        @click="runAction(row.key)"
      >
        {{ t(`settings.${row.buttonKey}`) }}
      </SButton>
    </div>

    <SDialog
      v-model:open="exportDialogOpen"
      :title="t('settings.backup.dialogTitle')"
      :description="t('settings.backup.dialogDesc')"
      :closable="!exporting"
      width="500px"
    >
      <div class="flex flex-col gap-3 py-1">
        <div
          class="rounded-lg bg-surface-panel border border-solid border-outline-variant/15 px-3.5 py-3 flex items-center justify-between gap-4"
        >
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium">{{ t("settings.backup.options.portable.label") }}</div>
            <div class="text-xs text-on-surface-variant/70 mt-0.5">
              {{ t("settings.backup.options.portable.description") }}
            </div>
          </div>
          <SSwitch v-model="exportOptions.portable" :disabled="exporting" />
        </div>

        <div
          class="rounded-lg bg-surface-panel border border-solid border-outline-variant/15 px-3.5 py-3 flex items-center justify-between gap-4"
        >
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium">{{ t("settings.backup.options.theme.label") }}</div>
            <div class="text-xs text-on-surface-variant/70 mt-0.5">
              {{ t("settings.backup.options.theme.description") }}
            </div>
          </div>
          <SSwitch v-model="exportOptions.includeTheme" :disabled="exporting" />
        </div>

        <div
          class="rounded-lg bg-surface-panel border border-solid border-outline-variant/15 px-3.5 py-3 flex items-center justify-between gap-4"
        >
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium">{{ t("settings.backup.options.uiPrefs.label") }}</div>
            <div class="text-xs text-on-surface-variant/70 mt-0.5">
              {{ t("settings.backup.options.uiPrefs.description") }}
            </div>
          </div>
          <SSwitch v-model="exportOptions.includeUiPrefs" :disabled="exporting" />
        </div>

        <SAlert type="info">
          {{ t("settings.backup.securityNote") }}
        </SAlert>
      </div>

      <template #footer="{ close }">
        <SButton variant="secondary" :disabled="exporting" @click="close">
          {{ t("common.cancel") }}
        </SButton>
        <SButton type="primary" :loading="exporting" @click="confirmExport">
          {{ t("settings.backup.confirmExport") }}
        </SButton>
      </template>
    </SDialog>

    <SDialog
      v-model:open="importDialogOpen"
      :title="t('settings.restore.confirmTitle')"
      :description="t('settings.restore.preview.subtitle')"
      :closable="!restoring"
      width="520px"
    >
      <div v-if="pendingImport" class="flex flex-col gap-3 py-1">
        <div
          class="rounded-lg bg-surface-panel border border-solid border-outline-variant/15 p-3.5 flex flex-col gap-2 text-xs"
        >
          <div
            v-if="pendingImport.preview.fileName"
            class="flex items-center justify-between gap-3"
          >
            <span class="text-on-surface-variant/70">
              {{ t("settings.restore.preview.fileName") }}
            </span>
            <span class="font-medium truncate max-w-68" :title="pendingImport.preview.fileName">
              {{ pendingImport.preview.fileName }}
            </span>
          </div>
          <div class="flex items-center justify-between gap-3">
            <span class="text-on-surface-variant/70">{{ t("settings.restore.preview.mode") }}</span>
            <STag :type="pendingImport.preview.portable ? 'success' : 'info'" size="small">
              {{
                pendingImport.preview.portable
                  ? t("settings.restore.preview.modePortable")
                  : t("settings.restore.preview.modeFull")
              }}
            </STag>
          </div>
          <div class="flex items-center justify-between gap-3">
            <span class="text-on-surface-variant/70">
              {{ t("settings.restore.preview.schemaVersion") }}
            </span>
            <span class="font-medium">v{{ pendingImport.preview.schemaVersion }}</span>
          </div>
          <div class="flex items-center justify-between gap-3">
            <span class="text-on-surface-variant/70">
              {{ t("settings.restore.preview.appVersion") }}
            </span>
            <span class="font-medium">{{ pendingImport.preview.appVersion }}</span>
          </div>
          <div class="flex items-center justify-between gap-3">
            <span class="text-on-surface-variant/70">
              {{ t("settings.restore.preview.exportedAt") }}
            </span>
            <span class="font-medium">
              {{ formatExportedAt(pendingImport.preview.exportedAt) }}
            </span>
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <div class="text-xs font-medium text-on-surface-variant/80">
            {{ t("settings.restore.preview.sectionsTitle") }}
          </div>
          <div class="flex flex-wrap gap-1.5">
            <STag
              v-for="section in pendingImport.preview.sections"
              :key="section"
              type="primary"
              size="small"
            >
              {{ getSectionLabel(section) }}
            </STag>
          </div>
        </div>

        <SAlert type="info">
          {{
            pendingImport.preview.portable
              ? t("settings.restore.preview.portableKeepNote")
              : t("settings.restore.preview.fullKeepNote")
          }}
        </SAlert>

        <SAlert
          v-if="pendingImport.preview.warnings.length > 0"
          type="warning"
          :title="
            t('settings.restore.preview.warningsTitle', {
              count: pendingImport.preview.warnings.length,
            })
          "
        >
          <ul class="m-0 pl-4 flex flex-col gap-1 max-h-36 overflow-y-auto">
            <li
              v-for="(warning, idx) in pendingImport.preview.warnings"
              :key="`${warning.code}-${warning.path}-${idx}`"
              class="leading-snug"
            >
              <span>{{ t(`settings.restore.warningCodes.${warning.code}`) }}</span>
              <code class="ml-1.5 font-mono text-[11px] opacity-85">{{ warning.path }}</code>
            </li>
          </ul>
        </SAlert>
      </div>

      <template #footer="{ close }">
        <SButton variant="secondary" :disabled="restoring" @click="close">
          {{ t("common.cancel") }}
        </SButton>
        <SButton type="primary" :loading="restoring" @click="confirmRestore">
          {{ t("settings.restore.confirmApply") }}
        </SButton>
      </template>
    </SDialog>
  </div>
</template>

import "virtual:uno.css";
import "@/styles/global.css";
import { createApp } from "vue";
import { createPinia } from "pinia";
import { installLanBridge } from "./bridge";

installLanBridge();

const [
  { default: LanApp },
  { default: router },
  { default: i18n },
  { vRipple },
  { useThemeStore },
] = await Promise.all([
  import("./LanApp.vue"),
  import("@/router"),
  import("@/i18n"),
  import("@/directives/ripple"),
  import("@/stores/theme"),
]);

const supportedPages = new Set([
  "home",
  "search",
  "library",
  "collection",
  "artist",
  "lan-playlists",
  "liked",
  "favorites",
  "daily",
]);
router.beforeEach((to) => supportedPages.has(String(to.name)) || { name: "home" });

const app = createApp(LanApp);
app.directive("ripple", vRipple);
app.use(createPinia());
app.use(router);
app.use(i18n);
i18n.global.locale.value = navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
useThemeStore().init();
app.mount("#app");

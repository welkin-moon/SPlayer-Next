import "virtual:uno.css";
import "@/styles/global.css";
import { createApp } from "vue";
import { createPinia } from "pinia";
import { installLanBridge } from "./bridge";

installLanBridge();
const initialCode = /^#pair=([a-f0-9]{32})$/i.exec(location.hash)?.[1] ?? "";
if (initialCode) history.replaceState(null, "", location.pathname);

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

const app = createApp(LanApp, { initialCode });
app.directive("ripple", vRipple);
app.use(createPinia());
app.use(router);
app.use(i18n);
i18n.global.locale.value = navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
useThemeStore().init();
app.mount("#app");

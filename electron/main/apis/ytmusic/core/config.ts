import type { InnerTubeClientProfile, YTMClientId } from "./types";

/** YouTube Music InnerTube 网关 */
export const YTM_BASE_URL = "https://music.youtube.com/youtubei/v1";

/** YouTube 通用 InnerTube 网关（移动端 player 客户端） */
export const YT_BASE_URL = "https://www.youtube.com/youtubei/v1";

/** 请求超时时间（毫秒） */
export const YTM_REQUEST_TIMEOUT_MS = 15_000;

/** InnerTube 搜索分类过滤参数 */
export const YTM_SEARCH_PARAMS = {
  songs: "EgWKAQIIAWoKEAoQAxAEEAkQBQ%3D%3D",
  albums: "EgWKAQIYAWoKEAoQAxAEEAkQBQ%3D%3D",
  artists: "EgWKAQIgAWoKEAoQAxAEEAkQBQ%3D%3D",
  playlists: "Eg-KAQwIABAAGAAgACgBMABqChAEEAMQCRAFEAo%3D",
} as const;

/** InnerTube 客户端配置，用于搜索/浏览及多客户端音频直链回退 */
export const YTM_CLIENTS: Record<YTMClientId, InnerTubeClientProfile> = {
  WEB_REMIX: {
    id: "WEB_REMIX",
    baseUrl: YTM_BASE_URL,
    clientNameHeader: "67",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
    origin: "https://music.youtube.com",
    referer: "https://music.youtube.com/",
    clientContext: {
      clientName: "WEB_REMIX",
      clientVersion: "1.20250402.01.00",
      hl: "en",
      gl: "US",
    },
  },
  ANDROID_VR: {
    id: "ANDROID_VR",
    baseUrl: YT_BASE_URL,
    clientNameHeader: "28",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    origin: "https://www.youtube.com",
    referer: "https://www.youtube.com/",
    clientContext: {
      clientName: "ANDROID_VR",
      clientVersion: "1.61.48",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      osName: "Android",
      osVersion: "12L",
      androidSdkVersion: 32,
      hl: "en",
      gl: "US",
    },
  },
  IOS: {
    id: "IOS",
    baseUrl: YT_BASE_URL,
    clientNameHeader: "5",
    userAgent:
      "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X; en_US)",
    origin: "https://www.youtube.com",
    referer: "https://www.youtube.com/",
    clientContext: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
      hl: "en",
      gl: "US",
    },
  },
};

/** 音频流解析时的客户端尝试顺序 */
export const YTM_PLAYER_CLIENT_ORDER: readonly YTMClientId[] = ["ANDROID_VR", "IOS", "WEB_REMIX"];

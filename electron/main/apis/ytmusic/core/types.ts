/** YouTube Music InnerTube 内部请求与响应类型 */

export type YTMParams = Record<string, unknown>;

export type YTMHandler<T = unknown> = (params: YTMParams) => Promise<T>;

export type YTMClientId = "WEB_REMIX" | "ANDROID_VR" | "IOS";

export type YTMQualityLevel = "lq" | "sq" | "hq" | "lossless" | "hi-res";

export type YTMPreferContainer = "m4a" | "auto";

export interface InnerTubeClientProfile {
  id: YTMClientId;
  baseUrl: string;
  clientNameHeader: string;
  userAgent: string;
  origin: string;
  referer: string;
  clientContext: Record<string, unknown>;
}

export interface InnerTubeRun {
  text?: string;
  navigationEndpoint?: {
    browseEndpoint?: {
      browseId?: string;
      browseEndpointContextSupportedConfigs?: {
        browseEndpointContextMusicConfig?: {
          pageType?: string;
        };
      };
    };
    watchEndpoint?: {
      videoId?: string;
      playlistId?: string;
    };
  };
}

export interface InnerTubeText {
  runs?: InnerTubeRun[];
  simpleText?: string;
}

export interface InnerTubeThumbnail {
  url?: string;
  width?: number;
  height?: number;
}

export interface InnerTubeAdaptiveFormat {
  itag?: number;
  url?: string;
  signatureCipher?: string;
  cipher?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  contentLength?: string;
  audioQuality?: string;
  drmFamilies?: unknown[];
  drmTrackType?: string;
  licenseInfos?: unknown[];
  audioSampleRate?: string;
  audioChannels?: number;
  approxDurationMs?: string;
}

export interface InnerTubePlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
    messages?: string[];
    errorScreen?: {
      playerErrorMessageRenderer?: { reason?: InnerTubeText; subreason?: InnerTubeText };
    };
  };
  streamingData?: {
    expiresInSeconds?: string;
    formats?: InnerTubeAdaptiveFormat[];
    adaptiveFormats?: InnerTubeAdaptiveFormat[];
  };
}

export interface SelectedAudioStream {
  itag?: number;
  url: string;
  mimeType: string;
  bitrate: number;
  contentLength?: number;
  audioSampleRate?: number;
  audioChannels?: number;
  codec: string;
  ext: string;
}

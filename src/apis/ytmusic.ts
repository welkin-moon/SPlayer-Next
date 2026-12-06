/**
 * YouTube Music API 渲染端强类型客户端
 *
 * 通过 shared/types/platform/ytmusic.ts 的 YTMusicApiMap 约束入参与返回类型
 */

import type { ApiCallResponse } from "@shared/types/apis";
import type { YTMusicApiMap, YTMusicApiName } from "@shared/types/platform/ytmusic";

/**
 * 调用强类型 YouTube Music API 并返回业务数据
 * @param name - 接口名
 * @param params - 强类型接口参数
 * @returns 强类型业务响应数据
 */
export const ytmusicCall = async <K extends YTMusicApiName>(
  name: K,
  params: YTMusicApiMap[K]["params"],
): Promise<YTMusicApiMap[K]["response"]> => {
  const res: ApiCallResponse = await window.api.apis.call(
    "ytmusic",
    name,
    params as Record<string, unknown>,
  );
  if (!res.ok) throw new Error(res.error);
  return res.data as YTMusicApiMap[K]["response"];
};

type YTMusicClient = {
  [K in YTMusicApiName]: (
    params: YTMusicApiMap[K]["params"],
  ) => Promise<YTMusicApiMap[K]["response"]>;
};

/** 强类型方法集合：`ytmusic.search(...)` / `ytmusic.song_url(...)` / `ytmusic.user_detail(...)` */
export const ytmusic: YTMusicClient = {
  search: (params) => ytmusicCall("search", params),
  song_url: (params) => ytmusicCall("song_url", params),
  album: (params) => ytmusicCall("album", params),
  artist: (params) => ytmusicCall("artist", params),
  playlist: (params) => ytmusicCall("playlist", params),
  lyric: (params) => ytmusicCall("lyric", params),
  user_detail: (params) => ytmusicCall("user_detail", params),
};

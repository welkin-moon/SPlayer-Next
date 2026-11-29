import type { YTMHandler } from "../core/types";
import { search } from "./search";
import { song_url } from "./song_url";
import { album } from "./album";
import { artist } from "./artist";
import { playlist } from "./playlist";
import { lyric } from "./lyric";
import { user_detail } from "./user_detail";

export const modules: Record<string, YTMHandler> = {
  search,
  song_url,
  album,
  artist,
  playlist,
  lyric,
  user_detail,
};

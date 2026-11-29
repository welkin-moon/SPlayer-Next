import type { EqualizerPreset } from "@shared/types/settings";

/** 均衡器十段中心频率（Hz） */
export const EQUALIZER_FREQUENCIES = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

/** 均衡器预设频段增益表（dB） */
export const EQUALIZER_PRESETS: Record<Exclude<EqualizerPreset, "custom">, readonly number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  pop: [-1, 2, 4, 5, 3, 1, -1, -1, 0, 1],
  rock: [4, 3, -2, -3, -1, 2, 4, 5, 5, 5],
  classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
  electronic: [4, 3, 1, -2, -2, 1, 2, 3, 4, 5],
  bass: [6, 5, 4, 2, 0, -1, -2, -3, -3, -3],
  vocal: [-2, -1, -1, 1, 3, 3, 2, 1, 0, -1],
  dance: [4, 5, 3, 0, 1, 3, 4, 4, 3, 0],
  soft: [3, 1, 0, 2, 3, 2, 1, 2, 3, 4],
};

/** 均衡器预设顺序列表 */
export const EQUALIZER_PRESET_ORDER: readonly EqualizerPreset[] = [
  "flat",
  "pop",
  "rock",
  "classical",
  "electronic",
  "bass",
  "vocal",
  "dance",
  "soft",
  "custom",
];

/**
 * 按频段增益匹配最接近的均衡器预设
 * @param bands - 10 频段增益数组（dB）
 * @returns 匹配的预设名，无匹配时返回 custom
 */
export const matchEqualizerPreset = (bands: readonly number[]): EqualizerPreset => {
  for (const [name, preset] of Object.entries(EQUALIZER_PRESETS)) {
    if (preset.length === bands.length && preset.every((v, i) => Math.abs(v - bands[i]) < 0.01)) {
      return name as EqualizerPreset;
    }
  }
  return "custom";
};

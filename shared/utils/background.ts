export const BACKGROUND_TYPES = {
  jpg: "image",
  jpeg: "image",
  png: "image",
  webp: "image",
  bmp: "image",
  gif: "image",
  html: "html",
  htm: "html",
  mp4: "video",
  mov: "video",
} as const;

type BackgroundExtension = keyof typeof BACKGROUND_TYPES;

/**
 * 从文件名识别支持的背景扩展名
 * @param name - 文件名
 * @returns 支持的扩展名
 */
export const backgroundExtension = (name: string): BackgroundExtension | undefined => {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (name.includes(".") && Object.hasOwn(BACKGROUND_TYPES, extension)) {
    return extension as BackgroundExtension;
  }
  return undefined;
};

/**
 * 校验应用导入的背景地址并兼容旧版图片标识
 * @param url - 已保存的背景地址
 * @returns 文件标识与类型
 */
export const parseBackgroundUrl = (url: string) => {
  const match = /^cache:\/\/backgrounds\/([a-f0-9]{16}|[a-f0-9]{32})\.([a-z0-9]+)$/.exec(url);
  const extension = match && backgroundExtension(match[0]);
  if (!match || match[0] !== url || !extension) return null;
  return { name: `${match[1]}.${extension}`, extension, kind: BACKGROUND_TYPES[extension] };
};

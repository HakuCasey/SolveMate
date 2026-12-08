import { readFileSync, renameSync, writeFileSync } from "node:fs";

export function preferredWindowSize(saved) {
  const validSize =
    Number.isSafeInteger(saved?.width) &&
    saved.width > 0 &&
    Number.isSafeInteger(saved?.height) &&
    saved.height > 0;
  return validSize
    ? { width: saved.width, height: saved.height }
    : { width: 1280, height: 760 };
}

export function initialWindowBounds(workArea, saved) {
  const minWidth = Math.min(1024, workArea.width);
  const minHeight = Math.min(680, workArea.height);
  const preferred = preferredWindowSize(saved);
  const width = Math.min(workArea.width, Math.max(minWidth, preferred.width));
  const height = Math.min(
    workArea.height,
    Math.max(minHeight, preferred.height),
  );
  return {
    width,
    height,
    minWidth,
    minHeight,
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height) / 2),
  };
}

export function readWindowSize(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT")
      console.warn("Could not read window size.", error.message);
    return null;
  }
}

export function saveWindowSize(path, { width, height }) {
  try {
    writeFileSync(path + ".tmp", JSON.stringify({ width, height }), "utf8");
    renameSync(path + ".tmp", path);
    return true;
  } catch (error) {
    console.warn("Could not save window size.", error.message);
    return false;
  }
}

/** 管理窗口尺寸写入的确认状态；失败后，同一尺寸仍可再次保存。 */
export class WindowSizeWriter {
  #path;
  #savedSize;

  constructor(path, initialSize) {
    this.#path = path;
    this.#savedSize = { width: initialSize.width, height: initialSize.height };
  }

  save({ width, height }) {
    if (width === this.#savedSize.width && height === this.#savedSize.height)
      return true;
    const size = { width, height };
    if (!saveWindowSize(this.#path, size)) return false;
    this.#savedSize = size;
    return true;
  }
}

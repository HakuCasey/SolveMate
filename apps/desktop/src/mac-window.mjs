import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** 普通尺寸由原生控制器维护；鼠标拖动与系统全屏仍交给 AppKit。 */
export function attachMacWindow(window, preferredSize) {
  const native = require("../native/build/Release/window.node");
  const handle = window.getNativeWindowHandle();
  native.attach(handle, preferredSize);
  return () => native.normalSize(handle);
}

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** 在原生窗口的缩放入口维护还原位置，不干预系统全屏。 */
export function attachMacWindow(window) {
  const native = require("../native/build/Release/window.node");
  const handle = window.getNativeWindowHandle();
  native.attach(handle);
  return () => native.normalSize(handle);
}

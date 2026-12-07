const { app, BrowserWindow, screen } = require("electron");
const { once } = require("node:events");
app.on("window-all-closed", () => {});
const assert = require("node:assert/strict");
let native;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timeout = setTimeout(() => {
  console.error("Native window test timed out.");
  app.exit(1);
}, 240000);
async function settled(window) {
  // 等待真实 AppKit 动画结束后的稳定窗口帧，不用伪造窗口事件。
  let previous = "";
  let stable = 0;
  for (let i = 0; i < 150; i++) {
    await sleep(40);
    const current = JSON.stringify(window.getBounds());
    stable = current === previous ? stable + 1 : 0;
    if (stable >= 3) return;
    previous = current;
  }
  throw Error("Native window did not settle.");
}
async function full(window, value) {
  const done = once(window, value ? "enter-full-screen" : "leave-full-screen");
  window.setFullScreen(value);
  await done;
  await settled(window);
  assert.equal(window.isFullScreen(), value);
}
function assertScreen(window, display) {
  assert.equal(screen.getDisplayMatching(window.getBounds()).id, display.id);
}
app.whenReady().then(async () => {
  try {
    native = require("../build/Release/window.node");
    console.log("Native window regression started.");
    const displays = screen.getAllDisplays();
    assert.ok(
      displays.length >= 2,
      "This regression requires two connected displays.",
    );
    let cases = 0;
    for (const start of displays)
      for (const target of displays) {
        const w = new BrowserWindow({
          x: start.workArea.x + 60,
          y: start.workArea.y + 60,
          width: 1100,
          height: 700,
          title: "SolveMate native regression",
          show: false,
        });
        native.attach(w.getNativeWindowHandle());
        native.attach(w.getNativeWindowHandle()); // 挂载幂等。
        const handle = w.getNativeWindowHandle();
        const events = [];
        w.on("maximize", () => events.push("maximize"));
        w.on("unmaximize", () => events.push("unmaximize"));
        w.show();
        await w.loadURL("data:text/html,<h1>Native window regression</h1>");
        await settled(w);
        assertScreen(w, start);
        assert.equal(w.isFullScreenable(), true);
        for (const zoomBeforeMove of [false, true]) {
          for (const fullscreenBeforeMove of [false, true]) {
            w.setBounds({
              x: start.workArea.x + 60,
              y: start.workArea.y + 60,
              width: 1100,
              height: 700,
            });
            await settled(w);
            if (zoomBeforeMove) {
              w.maximize();
              await settled(w);
            }
            if (fullscreenBeforeMove) {
              await full(w, true);
              assertScreen(w, start);
              await full(w, false);
              assertScreen(w, start);
            }
            w.setPosition(target.workArea.x + 60, target.workArea.y + 60);
            await settled(w);
            assertScreen(w, target);
            if (zoomBeforeMove && fullscreenBeforeMove) {
              await full(w, true);
              assertScreen(w, target);
              await full(w, false);
              assertScreen(w, target);
            }
            w.maximize();
            await settled(w);
            assertScreen(w, target);
            assert.equal(w.isMaximized(), true);
            assert.equal(w.isFullScreen(), false);
            assert.deepEqual(w.getBounds(), target.workArea);
            // 全屏从普通/放大窗口进入，退出后仍可还原、跨屏。
            await full(w, true);
            assertScreen(w, target);
            await full(w, false);
            assertScreen(w, target);
            w.unmaximize();
            await settled(w);
            assertScreen(w, target);
            assert.equal(w.isMaximized(), false);
            const normal = w.getBounds();
            assert.deepEqual(
              { width: normal.width, height: normal.height },
              {
                width: Math.min(1100, target.workArea.width),
                height: Math.min(700, target.workArea.height),
              },
              "Moving a zoomed window must preserve its ordinary size",
            );
            assert.deepEqual(native.normalSize(handle), {
              width: normal.width,
              height: normal.height,
            });
            for (let repeat = 0; repeat < 2; repeat++) {
              w.maximize();
              await settled(w);
              assertScreen(w, target);
              assert.deepEqual(native.normalSize(handle), {
                width: normal.width,
                height: normal.height,
              });
              w.unmaximize();
              await settled(w);
              assertScreen(w, target);
              assert.deepEqual(w.getBounds(), normal);
            }
            cases++;
            console.log(
              `Passed window case ${cases}: ${start.id} -> ${target.id}, zoom=${zoomBeforeMove}, fullscreen=${fullscreenBeforeMove}`,
            );
          }
        }
        assert.ok(events.includes("maximize"));
        assert.ok(events.includes("unmaximize"));
        w.setBounds({
          x: target.workArea.x + 70,
          y: target.workArea.y + 70,
          width: 1080,
          height: 690,
        });
        await settled(w);
        const saved = native.normalSize(handle);
        const minimized = once(w, "minimize");
        w.minimize();
        await minimized;
        assert.deepEqual(native.normalSize(handle), saved);
        w.restore();
        await settled(w);
        assertScreen(w, target);
        w.hide();
        w.show();
        await settled(w);
        assertScreen(w, target);
        w.destroy();
      }
    console.log(
      JSON.stringify({
        status: "passed",
        cases,
        displays: displays.map((d) => ({ id: d.id, workArea: d.workArea })),
        electron: process.versions.electron,
      }),
    );
    clearTimeout(timeout);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

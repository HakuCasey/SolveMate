const { app, BrowserWindow, screen } = require("electron");
const { once } = require("node:events");
const assert = require("node:assert/strict");
const { basename, join } = require("node:path");
app.on("window-all-closed", () => {});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timeout = setTimeout(() => {
  console.error("Native window regression timed out.");
  app.exit(1);
}, 120000);
async function settle(window) {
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
  await settle(window);
  assert.equal(window.isFullScreen(), value);
}
app.whenReady().then(async () => {
  try {
    const native = require("./fixtures/window-move/build/Release/window_move.node");
    const policy = require("../native/build/Release/window.node");
    const { initialWindowBounds, readWindowSize, saveWindowSize } =
      await import("../src/window-size.mjs");
    const profile = app.getPath("userData");
    assert.ok(
      basename(profile).startsWith("solvemate-window-regression-"),
      "Use test:window with its isolated temporary profile",
    );
    const displays = screen.getAllDisplays();
    assert.ok(
      displays.length >= 2,
      "This regression requires two connected displays.",
    );
    // 旧屏保存的大尺寸也必须在首次显示前适配，保存的偏好尺寸保持不变。
    for (const display of displays)
      for (const preferred of [
        { width: 1280, height: 760 },
        { width: 1512, height: 882 },
        { width: 1840, height: 970 },
      ]) {
        const area = display.workArea;
        const window = new BrowserWindow({
          x: area.x,
          y: area.y,
          width: Math.min(preferred.width, area.width),
          height: Math.min(preferred.height, area.height),
          minWidth: Math.min(1024, area.width),
          minHeight: Math.min(680, area.height),
          titleBarStyle: "hiddenInset",
          show: false,
        });
        policy.attach(window.getNativeWindowHandle(), preferred);
        const bounds = window.getBounds();
        assert.equal(screen.getDisplayMatching(bounds).id, display.id);
        assert.ok(bounds.width < area.width && bounds.height < area.height);
        assert.deepEqual(
          policy.normalSize(window.getNativeWindowHandle()),
          preferred,
        );
        window.destroy();
      }
    let moves = 0;
    for (const start of displays) {
      for (const target of displays) {
        const window = new BrowserWindow({
          x: start.workArea.x + 60,
          y: start.workArea.y + 60,
          width: 900,
          height: 620,
          title: "SolveMate window regression",
          titleBarStyle: "hiddenInset",
        });
        await window.loadURL(
          "data:text/html,<h1>Native window regression</h1>",
        );
        await settle(window);
        const before = window.getBounds();
        let moved = 0;
        window.on("moved", () => moved++);
        // 与 setPosition() 不同，这里经过曾丢弃真实拖动坐标的 AppKit 回调。
        native.postMove(window.getNativeWindowHandle(), {
          x: target.workArea.x + 130,
          y: target.workArea.y + 90,
          width: 900,
          height: 620,
        });
        await settle(window);
        const after = window.getBounds();
        assert.notDeepEqual(
          after,
          before,
          "AppKit post-move callback must commit the new frame (Electron #55518)",
        );
        assert.equal(screen.getDisplayMatching(after).id, target.id);
        assert.ok(
          moved > 0,
          "The committed frame must notify Electron of the move",
        );
        console.log(
          JSON.stringify({
            case: "AppKit move",
            from: start.id,
            to: target.id,
            before,
            after,
          }),
        );
        moves++;
        window.destroy();
      }
      // 基础窗口状态另行验证，不把程序移窗视为鼠标拖动验收。
      const window = new BrowserWindow({
        x: start.workArea.x + 60,
        y: start.workArea.y + 60,
        width: 900,
        height: 620,
        titleBarStyle: "hiddenInset",
      });
      policy.attach(window.getNativeWindowHandle(), {
        width: 900,
        height: 620,
      });
      await window.loadURL("data:text/html,<h1>Window states</h1>");
      await settle(window);
      const normal = window.getBounds();
      for (let i = 0; i < 2; i++) {
        window.maximize();
        await settle(window);
        assert.deepEqual(window.getBounds(), start.workArea);
        window.unmaximize();
        await settle(window);
        assert.deepEqual(window.getBounds(), normal);
      }
      await full(window, true);
      await full(window, false);
      assert.equal(screen.getDisplayMatching(window.getBounds()).id, start.id);
      const minimized = once(window, "minimize");
      window.minimize();
      await minimized;
      window.restore();
      await settle(window);
      assert.equal(screen.getDisplayMatching(window.getBounds()).id, start.id);
      window.destroy();
    }
    // 覆盖真实缺陷的数据变化：放大 → 原生跨屏回调压缩 → 当前屏还原。
    // 这是原生动作与回调测试；鼠标抓取点另做实鼠验收。
    for (const start of displays)
      for (const target of displays) {
        const preferred = { width: 900, height: 620 };
        const window = new BrowserWindow({
          x: start.workArea.x + 60,
          y: start.workArea.y + 60,
          ...preferred,
          titleBarStyle: "hiddenInset",
        });
        const handle = window.getNativeWindowHandle();
        policy.attach(handle, preferred);
        await window.loadURL("data:text/html,<h1>Cross-display restore</h1>");
        let enlargedEvents = 0,
          restoredEvents = 0;
        window.on("maximize", () => enlargedEvents++);
        window.on("unmaximize", () => restoredEvents++);
        native.zoom(handle);
        await settle(window);
        assert.deepEqual(window.getBounds(), start.workArea);
        native.postMove(handle, {
          ...target.workArea,
          x: target.workArea.x + 12,
          y: target.workArea.y + 12,
        });
        await settle(window);
        assert.deepEqual(
          policy.normalSize(handle),
          preferred,
          "System fitting must not replace preferred normal size",
        );
        native.zoom(handle);
        await settle(window);
        const restored = window.getBounds();
        assert.equal(screen.getDisplayMatching(restored).id, target.id);
        assert.equal(restored.width, preferred.width);
        assert.equal(restored.height, preferred.height);
        assert.ok(
          restored.x >= target.workArea.x + 16 &&
            restored.y >= target.workArea.y + 16,
        );
        for (let i = 0; i < 2; i++) {
          native.zoom(handle);
          await settle(window);
          assert.deepEqual(window.getBounds(), target.workArea);
          native.zoom(handle);
          await settle(window);
          assert.equal(window.getBounds().width, preferred.width);
          assert.equal(window.getBounds().height, preferred.height);
        }
        assert.equal(enlargedEvents, 3);
        assert.equal(restoredEvents, 3);
        await full(window, true);
        await full(window, false);
        assert.deepEqual(policy.normalSize(handle), preferred);
        native.zoom(handle);
        await settle(window);
        await full(window, true);
        await full(window, false);
        assert.deepEqual(policy.normalSize(handle), preferred);
        assert.equal(window.getBounds().width, preferred.width);
        assert.equal(window.getBounds().height, preferred.height);
        // 全屏内触发同一原生标题栏缩放入口时，应先退出全屏并还原普通尺寸。
        await full(window, true);
        const leaveByZoom = once(window, "leave-full-screen");
        native.zoom(handle);
        await leaveByZoom;
        await settle(window);
        assert.equal(window.isFullScreen(), false);
        assert.equal(window.getBounds().width, preferred.width);
        assert.equal(window.getBounds().height, preferred.height);
        // 系统动画也能产生这些通知；没有用户边缘拖动时不能改写普通尺寸。
        native.resize(handle, "system");
        await settle(window);
        assert.deepEqual(policy.normalSize(handle), preferred);
        console.log(
          JSON.stringify({
            case: "Cross-display restore",
            from: start.id,
            to: target.id,
            restored,
          }),
        );
        window.destroy();
      }
    // 同一尺寸变化分别来自边缘操作、标题栏拖动和系统动画，只有前者保存为新偏好。
    for (const display of displays)
      for (const source of ["system", "titlebar", "edge"]) {
        const preferred = { width: 1280, height: 760 };
        let window = new BrowserWindow({
          ...initialWindowBounds(display.workArea, preferred),
          titleBarStyle: "hiddenInset",
        });
        const handle = window.getNativeWindowHandle();
        policy.attach(handle, preferred);
        await window.loadURL("data:text/html,<h1>Resize sources</h1>");
        console.log(
          JSON.stringify({
            case: "Resize source",
            source,
            display: display.id,
            status: "running",
          }),
        );
        native.zoom(handle);
        await settle(window);
        native.resize(handle, source);
        await settle(window);
        const expected =
          source === "edge" ? { width: 1100, height: 700 } : preferred;
        assert.deepEqual(
          policy.normalSize(handle),
          expected,
          `${source} resize must preserve the correct normal size`,
        );
        if (source === "edge") {
          native.zoom(handle);
          await settle(window);
          assert.deepEqual(
            window.getBounds(),
            display.workArea,
            "User resizing ends enlarged mode",
          );
        }
        native.zoom(handle);
        await settle(window);
        assert.equal(window.getBounds().width, expected.width);
        assert.equal(window.getBounds().height, expected.height);
        const sizeFile = join(profile, "window-size.json");
        saveWindowSize(sizeFile, policy.normalSize(handle));
        window.destroy();
        const saved = readWindowSize(sizeFile);
        assert.deepEqual(saved, expected);
        window = new BrowserWindow({
          ...initialWindowBounds(display.workArea, saved),
          titleBarStyle: "hiddenInset",
          show: false,
        });
        policy.attach(window.getNativeWindowHandle(), saved);
        assert.equal(window.getBounds().width, expected.width);
        assert.equal(window.getBounds().height, expected.height);
        assert.deepEqual(
          policy.normalSize(window.getNativeWindowHandle()),
          expected,
        );
        window.destroy();
        console.log(
          JSON.stringify({
            case: "Resize source",
            source,
            display: display.id,
            status: "passed",
          }),
        );
      }
    const [small, big] = [...displays].sort(
      (a, b) => a.workArea.width - b.workArea.width,
    );
    const preferred = {
      width: big.workArea.width - 80,
      height: big.workArea.height - 80,
    };
    const window = new BrowserWindow({
      x: big.workArea.x + 40,
      y: big.workArea.y + 40,
      ...preferred,
      titleBarStyle: "hiddenInset",
    });
    const handle = window.getNativeWindowHandle();
    policy.attach(handle, preferred);
    await window.loadURL("data:text/html,<h1>Oversized normal size</h1>");
    native.zoom(handle);
    await settle(window);
    native.postMove(handle, small.workArea);
    await settle(window);
    native.zoom(handle);
    await settle(window);
    const fitted = window.getBounds();
    assert.ok(
      fitted.width <= Math.floor(small.workArea.width * 0.85) &&
        fitted.height <= Math.floor(small.workArea.height * 0.85),
    );
    assert.deepEqual(policy.normalSize(handle), preferred);
    native.zoom(handle);
    await settle(window);
    native.postMove(handle, big.workArea);
    await settle(window);
    native.zoom(handle);
    await settle(window);
    assert.equal(window.getBounds().width, preferred.width);
    assert.equal(window.getBounds().height, preferred.height);
    assert.deepEqual(policy.normalSize(handle), preferred);
    window.destroy();
    console.log(
      JSON.stringify({ case: "Oversized restore", preferred, fitted }),
    );
    console.log(
      JSON.stringify({
        status: "passed",
        moves,
        displays: displays.length,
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

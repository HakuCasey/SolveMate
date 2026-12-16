const { contextBridge, ipcRenderer } = require("electron");

// 拖动区域交给 Electron/AppKit；不自行计算鼠标坐标或搬动窗口。
// 启动页和业务页共用这一层桌面窗口外观，不影响 Web/PWA。
if (process.platform === "darwin") {
  let closed = false;
  const listeners = new Set();
  ipcRenderer.on("window:closed-to-dock", (_event, value) => {
    closed = value;
    for (const listener of listeners) listener(closed);
  });
  contextBridge.exposeInMainWorld("solvemateWindow", {
    onCloseChange(listener) {
      listeners.add(listener);
      listener(closed);
      return () => listeners.delete(listener);
    },
  });
  window.addEventListener(
    "DOMContentLoaded",
    () => {
      const style = document.createElement("style");
      style.textContent = `
      :root { --sm-viewport-height: calc(100dvh - 36px); }
      /* 标题栏在文档流中独立占位，菜单的 body 滚动锁不参与窗口布局。 */
      body {
        height: 100dvh; display: flex; flex-direction: column;
        align-items: stretch; justify-content: flex-start;
      }
      #root, body > main { flex: 1; min-height: 0; }
      body > main { align-content: center; }
      #solvemate-window-titlebar {
        flex: 0 0 36px; height: 36px;
        display: grid; place-items: center;
        background: var(--sm-ground, #f7f7fb);
        color: var(--sm-soft, #72768a);
        font: 500 12px/1 -apple-system, BlinkMacSystemFont, sans-serif;
        user-select: none; -webkit-app-region: drag;
      }
      @media (prefers-color-scheme: dark) {
        #solvemate-window-titlebar {
          background: var(--sm-ground, #1b1d28);
          color: var(--sm-soft, #a8acbd);
        }
      }
    `;
      const titlebar = document.createElement("header");
      titlebar.id = "solvemate-window-titlebar";
      // 与系统窗口标题共用页面标题，导航切换只更新文字，不触碰窗口布局。
      const updateTitle = () => {
        titlebar.textContent = document.title;
      };
      updateTitle();
      document.head.append(style);
      document.body.prepend(titlebar);
      new MutationObserver(updateTitle).observe(document.head, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    },
    { once: true },
  );
}

contextBridge.exposeInMainWorld("solvemateUserData", {
  quit: () => ipcRenderer.invoke("user-data-cleanup:quit"),
});

if (process.argv.includes("--solvemate-app-update"))
  contextBridge.exposeInMainWorld("solvemateAppUpdate", {
    getState: () => ipcRenderer.invoke("app-update", "state"),
    check: () => ipcRenderer.invoke("app-update", "check"),
    download: () => ipcRenderer.invoke("app-update", "download"),
    cancelDownload: () => ipcRenderer.invoke("app-update", "cancel-download"),
    openInstaller: () => ipcRenderer.invoke("app-update", "open-installer"),
    revealInstaller: () => ipcRenderer.invoke("app-update", "reveal-installer"),
    subscribe: (listener) => {
      const callback = (_event, state) => listener(state);
      ipcRenderer.on("app-update:state", callback);
      return () => ipcRenderer.removeListener("app-update:state", callback);
    },
  });

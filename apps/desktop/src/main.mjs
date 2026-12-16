import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  screen,
  session,
  shell,
} from "electron";
import { desktopHttpResponse } from "./http-response.mjs";
import { desktopAppUpdate } from "./app-update.mjs";
import { installerTarget } from "./installers.mjs";
import { attachMacWindow } from "./mac-window.mjs";
import {
  initialWindowBounds,
  preferredWindowSize,
  readWindowSize,
  WindowSizeWriter,
} from "./window-size.mjs";
import {
  DESKTOP_PORT,
  belongsToService,
  clearDesktopHttpCache,
  desktopEnvironment,
  localExecutable,
  prepareDesktopSession,
  waitForService,
} from "./runtime.mjs";

app.setName("SolveMate");
// 安装包提供网页和资源，桌面版每次启动直接读取当前安装包。
app.commandLine.appendSwitch("disable-http-cache");
const cacheRoot =
  process.platform === "win32"
    ? process.env.LOCALAPPDATA || app.getPath("userData")
    : process.platform === "darwin"
      ? join(app.getPath("home"), "Library", "Caches")
      : app.getPath("temp");
const cacheDirectory = join(cacheRoot, "SolveMate");
const sessionDirectory = join(app.getPath("userData"), "desktop-session");
console.info("Desktop main process loaded.");

const hasLock = app.requestSingleInstanceLock();

let mainWindow = null;
let localService = null;
let stopping = false;
let recovering = false;
const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const updateTarget =
  app.isPackaged && installerTarget(process.platform, process.arch);

function resourcesDirectory() {
  return app.isPackaged
    ? process.resourcesPath
    : join(desktopDirectory, "resources");
}

function serviceUrl() {
  return `http://127.0.0.1:${DESKTOP_PORT}`;
}

function desktopUserDirectory() {
  return process.env.SOLVEMATE_DESKTOP_USER_DIR || app.getPath("userData");
}

function registerDataCleanup() {
  ipcMain.handle("user-data-cleanup:quit", (event) => {
    if (
      event.sender !== mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !belongsToService(event.senderFrame?.url, serviceUrl())
    )
      throw new Error("Untrusted user data cleanup request.");
    setImmediate(() => app.quit());
  });
}

function installerDownloader(downloadSession) {
  let pending;
  downloadSession.on("will-download", (event, item, source) => {
    const url = item.getURLChain()[0];
    if (!url?.includes("?solvemate-download=")) return;
    if (pending?.url !== url || pending.contents !== source) {
      // 原请求取消或超时后仍可能收到下载事件，不能把它当成下一次下载。
      event.preventDefault();
      return;
    }
    pending.attach(item);
  });

  return (contents, url, onProgress, signal) => {
    if (!contents || contents.isDestroyed())
      throw new Error("The download window is unavailable.");
    const request = new URL(url);
    const filename = request.pathname.split("/").at(-1);
    const defaultPath = join(app.getPath("downloads"), filename);
    request.searchParams.set("solvemate-download", randomUUID());
    const requestURL = request.href;
    return new Promise((resolve, reject) => {
      let item;
      const cancel = () => {
        if (item) item.cancel();
        else finish("cancelled");
      };
      const updated = (_event, status) => {
        if (status === "progressing")
          onProgress(item.getReceivedBytes(), item.getTotalBytes());
      };
      function finish(status, path) {
        cleanup();
        resolve({ status, path });
      }
      function cleanup() {
        clearTimeout(timeout);
        if (pending?.url === requestURL) pending = undefined;
        signal.removeEventListener("abort", cancel);
        item?.off("updated", updated);
      }
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("The installer download did not start."));
      }, 30_000);
      pending = {
        url: requestURL,
        contents,
        attach(download) {
          clearTimeout(timeout);
          pending = undefined;
          item = download;
          item.setSaveDialogOptions({ title: "保存安装包", defaultPath });
          item.on("updated", updated);
          item.once("done", (_event, status) =>
            finish(status, item.getSavePath()),
          );
        },
      };
      if (signal.aborted) {
        finish("cancelled");
        return;
      }
      signal.addEventListener("abort", cancel, { once: true });
      try {
        contents.downloadURL(requestURL);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  };
}

function registerDesktopUpdate(target) {
  const downloadInstaller = installerDownloader(session.defaultSession);
  const update = desktopAppUpdate({
    request: (url, options) =>
      desktopHttpResponse((input) => net.request(input), url, options),
    version: app.getVersion(),
    target,
    downloadInstaller: (url, onProgress, signal) =>
      downloadInstaller(mainWindow?.webContents, url, onProgress, signal),
    openInstaller: (path) => shell.openPath(path),
    revealInstaller: (path) => shell.showItemInFolder(path),
    publishState(state) {
      const contents = mainWindow?.webContents;
      if (
        contents &&
        !contents.isDestroyed() &&
        belongsToService(contents.getURL(), serviceUrl())
      )
        contents.send("app-update:state", state);
    },
  });
  ipcMain.handle("app-update", (event, action) => {
    if (
      event.sender !== mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !belongsToService(event.senderFrame?.url, serviceUrl())
    )
      throw new Error("Untrusted application update request.");
    return update(action);
  });
}

async function requirePort() {
  const server = createServer();
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(
      { host: "127.0.0.1", port: DESKTOP_PORT, exclusive: true },
      accept,
    );
  });
  await new Promise((accept, reject) =>
    server.close((error) => (error ? reject(error) : accept())),
  );
}

function processResult(child) {
  return new Promise((accept) => {
    child.once("error", (error) => accept({ code: null, signal: null, error }));
    child.once("exit", (code, signal) => accept({ code, signal, error: null }));
    if (child.exitCode !== null || child.signalCode !== null)
      accept({
        code: child.exitCode,
        signal: child.signalCode,
        error: null,
      });
  });
}

async function startLocalService() {
  console.info("Starting desktop local service.");
  await requirePort().catch((error) => {
    throw new Error(
      `本机端口 ${DESKTOP_PORT} 已被占用，请关闭仍在运行的 SolveMate 或其他占用该端口的程序后重试。`,
      { cause: error },
    );
  });
  const logs = app.getPath("logs");
  await mkdir(logs, { recursive: true });
  const output = await open(join(logs, "desktop-service.log"), "a");
  const resources = resourcesDirectory();
  const executable = localExecutable(resources);
  const userDirectory = desktopUserDirectory();
  let child;
  try {
    child = spawn(
      executable,
      ["--port", String(DESKTOP_PORT), "--parent-pid", String(process.pid)],
      {
        env: desktopEnvironment({
          resourcesDirectory: resources,
          userDirectory,
          port: DESKTOP_PORT,
        }),
        stdio: ["ignore", "pipe", output.fd],
        windowsHide: true,
      },
    );
  } finally {
    await output.close();
  }
  let progressAt = 0;
  let startupFailure = null;
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line === "data-copy-progress") progressAt = Date.now();
    else {
      try {
        const event = JSON.parse(line);
        if (
          event.type === "startup-error" &&
          typeof event.message === "string" &&
          typeof event.directory === "string"
        )
          startupFailure = event;
      } catch {
        /* 非结构化服务输出仍写入日志。 */
      }
      console.info(line);
    }
  });
  const exited = processResult(child);
  try {
    await waitForService(serviceUrl(), exited, {
      // 直接使用 ClientRequest；net.fetch 仍会加载 Node 的 Request/Response。
      request: (url, options) =>
        desktopHttpResponse((input) => net.request(input), url, options),
      lastProgress: () => progressAt,
      startupFailure: () => startupFailure,
    });
  } catch (error) {
    child.kill();
    throw error;
  }
  console.info("Desktop local service is ready.");
  localService = { child, exited };
  void exited.then((result) => {
    if (localService?.child === child) localService = null;
    if (!stopping && !result.error) void recoverLocalService();
    if (!stopping && result.error)
      void recoverLocalService(result.error.message);
  });
}

async function startWithPrompt() {
  while (!localService) {
    try {
      await startLocalService();
      return true;
    } catch (error) {
      console.error("Desktop local service failed to start.", error);
      let retry = false;
      while (!retry) {
        const result = await dialog.showMessageBox({
          type: "error",
          title: "SolveMate 启动失败",
          message: "本机服务未能启动",
          detail:
            error instanceof Error
              ? `${error.message}${
                  error.dataDirectory
                    ? `
用户数据目录：${error.dataDirectory}`
                    : ""
                }`
              : "请重新启动应用后再试。",
          buttons: error.dataDirectory
            ? ["重试", "退出", "打开数据目录"]
            : ["重试", "退出"],
          defaultId: 0,
          cancelId: 1,
        });
        if (result.response === 1) return false;
        retry = result.response === 0;
        if (result.response === 2 && error.dataDirectory) {
          const failure = await shell.openPath(error.dataDirectory);
          if (failure)
            console.error("Failed to open the user data directory.", failure);
        }
      }
    }
  }
  return true;
}

async function recoverLocalService(detail = "本机服务意外停止。") {
  if (recovering || stopping) return;
  recovering = true;
  const result = await dialog.showMessageBox(mainWindow ?? undefined, {
    type: "error",
    title: "本机服务已停止",
    message: "资料和记录仍保存在电脑中",
    detail,
    buttons: ["重新启动", "退出"],
    defaultId: 0,
    cancelId: 1,
  });
  if (result.response === 0) {
    try {
      await startLocalService();
      await mainWindow?.loadURL(serviceUrl());
      recovering = false;
      return;
    } catch (error) {
      recovering = false;
      return recoverLocalService(
        error instanceof Error ? error.message : "本机服务重新启动失败。",
      );
    }
  }
  recovering = false;
  app.quit();
}

async function createMainWindow() {
  const sizePath = join(app.getPath("userData"), "window-size.json");
  const preferredSize = preferredWindowSize(readWindowSize(sizePath));
  const bounds = initialWindowBounds(
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    preferredSize,
  );
  const window = new BrowserWindow({
    ...bounds,
    title: "SolveMate",
    icon:
      process.platform === "win32"
        ? join(
            app.isPackaged
              ? process.resourcesPath
              : join(desktopDirectory, "assets"),
            "icon.ico",
          )
        : join(resourcesDirectory(), "icon.png"),
    backgroundColor: "#f7f7fb",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" } : {}),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(desktopDirectory, "src", "preload.cjs"),
      additionalArguments: updateTarget ? ["--solvemate-app-update"] : [],
    },
  });
  const normalSize =
    process.platform === "darwin"
      ? attachMacWindow(window, preferredSize)
      : () => window.getNormalBounds();
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://"))
      void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (belongsToService(url, serviceUrl())) return;
    event.preventDefault();
    if (url.startsWith("https://") || url.startsWith("http://"))
      void shell.openExternal(url);
  });
  window.once("ready-to-show", () => window.show());
  const sizeWriter = new WindowSizeWriter(
    sizePath,
    process.platform === "darwin" ? preferredSize : bounds,
  );
  // macOS 关闭主窗口仍保留渲染进程。只对真正的关闭和随后的重新显示交接编辑权。
  let closedToDock = false;
  const notifyClose = () => {
    window.webContents.send("window:closed-to-dock", closedToDock);
  };
  window.webContents.on("did-finish-load", () => {
    if (closedToDock) notifyClose();
  });
  window.on("show", () => {
    if (!closedToDock) return;
    closedToDock = false;
    notifyClose();
  });
  window.on("close", (event) => {
    // 只保存普通窗口尺寸，不保存屏幕编号和全屏状态。
    sizeWriter.save(normalSize());
    if (process.platform === "darwin" && !stopping) {
      event.preventDefault();
      closedToDock = true;
      window.hide();
      notifyClose();
    }
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  mainWindow = window;
  await window.loadFile(join(resourcesDirectory(), "startup.html"));
  return window;
}

async function openMainWindow() {
  const window = await createMainWindow();
  if (localService || (await startWithPrompt())) {
    await window.loadURL(serviceUrl());
    return;
  }
  app.quit();
}

function showMainWindow() {
  if (!mainWindow) {
    if (app.isReady() && !stopping) void openMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

app.on("second-instance", showMainWindow);
app.on("activate", showMainWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  stopping = true;
});

if (!hasLock) {
  app.quit();
} else {
  let activeSessionDirectory = sessionDirectory;
  try {
    prepareDesktopSession(sessionDirectory, cacheDirectory);
  } catch (error) {
    // 迁移未完成时继续读取原记录，下次启动可重试。
    console.warn("Failed to move desktop session data.", error);
    activeSessionDirectory = cacheDirectory;
  }
  app.setPath("sessionData", activeSessionDirectory);
  try {
    clearDesktopHttpCache(cacheDirectory);
  } catch (error) {
    console.warn("Failed to remove the previous desktop HTTP cache.", error);
  }
  // Electron 会在主模块加载完成后进入 ready。这里注册回调，不能在模块顶层等待，
  // 否则主模块和 ready 事件会互相等待，应用只能停留在启动状态。
  void app
    .whenReady()
    .then(() => {
      console.info("Desktop application is ready.");
      session.defaultSession.setCodeCachePath(
        join(cacheDirectory, "Code Cache"),
      );
      if (updateTarget) {
        registerDesktopUpdate(updateTarget);
        registerDataCleanup();
      }
      return openMainWindow();
    })
    .catch((error) => {
      console.error("Desktop startup failed.", error);
      dialog.showErrorBox(
        "SolveMate 启动失败",
        error instanceof Error ? error.message : "本机应用未能完成启动。",
      );
      app.quit();
    });
}

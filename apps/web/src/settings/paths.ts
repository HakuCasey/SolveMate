import { localRequest } from "../storage/local-client";

export interface PathSettings {
  output: string;
  configured: string | null;
  default: string;
  workspace: string;
}
export interface MessageLocation {
  conversationId?: string;
  messageId?: string;
}

export async function openSystemTarget(
  target: string,
  location: MessageLocation = {},
  action: "reveal" | "open" = "reveal",
) {
  await localRequest("/open", {
    method: "POST",
    body: JSON.stringify({ target, ...location, action }),
  });
}

export async function resolveMessagePath(
  target: string,
  location: MessageLocation = {},
): Promise<string> {
  const response = await localRequest("/paths/resolve", {
    method: "POST",
    body: JSON.stringify({ target, ...location }),
  });
  return ((await response.json()) as { path: string }).path;
}

export async function copyMessagePath(
  target: string,
  location?: MessageLocation,
) {
  if (!navigator.clipboard) {
    throw new Error("当前环境无法访问剪贴板，请检查浏览器权限后重试。");
  }
  // 在用户点击时交给剪贴板一个 Promise，保留 Safari 的用户操作授权。
  const path = resolveMessagePath(target, location);
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    const data = path.then((text) => new Blob([text], { type: "text/plain" }));
    // 同时接收解析和剪贴板的失败；拒绝授权后仍可能收到解析失败。
    await Promise.all([
      data,
      navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]),
    ]);
  } else {
    await navigator.clipboard.writeText(await path);
  }
}
export async function readPathSettings(): Promise<PathSettings> {
  return (await localRequest("/paths")).json();
}
export async function saveOutputPath(
  path: string | null,
  expected: string | null,
): Promise<PathSettings> {
  return (
    await localRequest("/paths", {
      method: "PUT",
      body: JSON.stringify({ path, expected }),
    })
  ).json();
}
export async function chooseOutputPath(): Promise<string | null> {
  const result = await localRequest("/paths/choose", {
    method: "POST",
    body: "{}",
    signal: AbortSignal.timeout(190000),
  });
  return ((await result.json()) as { path: string | null }).path;
}

export async function openConfiguredPath(kind: "output" | "workspace") {
  await localRequest("/paths/open", {
    method: "POST",
    body: JSON.stringify({ kind }),
  });
}

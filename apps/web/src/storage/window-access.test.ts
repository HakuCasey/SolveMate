import { afterEach, expect, it, vi } from "vitest";
import { WindowAccess } from "./window-access";

const note = { kind: "notes", id: "a" } as const;
const chat = { kind: "conversations", id: "a" } as const;
class Socket {
  static OPEN = 1;
  readyState = 1;
  sent: { sequence: number; items: unknown[] }[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  static sockets: Socket[] = [];
  constructor() {
    Socket.sockets.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  reply(
    token: string,
    busy: unknown[] = [],
    sequence = this.sent.at(-1)!.sequence,
  ) {
    this.onmessage?.({ data: JSON.stringify({ sequence, token, busy }) });
  }
}
function setup(refresh: () => Promise<void>) {
  vi.useFakeTimers();
  const page = new EventTarget();
  let notify!: (closed: boolean) => void;
  vi.stubGlobal(
    "window",
    Object.assign(page, {
      solvemateWindow: {
        onCloseChange(fn: typeof notify) {
          notify = fn;
          return () => {};
        },
      },
    }),
  );
  vi.stubGlobal("location", { href: "http://localhost/" });
  vi.stubGlobal("WebSocket", Socket);
  const access = new WindowAccess();
  const stop = access.start("dir", refresh);
  access.update([note, note]);
  const first = Socket.sockets[0];
  first.onopen!();
  return { page, access, stop, first, notify };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Socket.sockets = [];
});
it("关闭到 Dock 时释放，重新显示后旧连接的迟到确认不能解锁", async () => {
  const gate = Promise.withResolvers<void>();
  const { page, access, stop, first, notify } = setup(() => gate.promise);
  expect(first.sent[0].items).toEqual([note]);
  first.reply("old");
  page.dispatchEvent(new Event("blur"));
  expect(first.readyState).toBe(1);
  notify(true);
  expect(first.readyState).toBe(3);
  page.dispatchEvent(new Event("online"));
  expect(Socket.sockets).toHaveLength(1);
  notify(false);
  const current = Socket.sockets[1];
  current.onopen!();
  current.reply("new", [note]);
  first.reply("old");
  gate.resolve();
  await gate.promise;
  expect(access.headers()).toEqual({ "X-SolveMate-Window": "new" });
  expect(access.reason("notes", "a")).toContain("只读");
  await vi.advanceTimersByTimeAsync(1000);
  current.reply("new");
  await gate.promise;
  expect(access.reason("notes", "a")).toBe("");
  page.dispatchEvent(new Event("pagehide"));
  expect(access.headers()).toEqual({});
  expect(current.readyState).toBe(3);
  stop();
});
it("快速切换忽略旧回执，接手读取失败时只释放未能读取的对象", async () => {
  const refresh = vi.fn(async () => {});
  const { access, stop, first, page } = setup(refresh);
  first.reply("window");
  await Promise.resolve();
  access.update([note, chat]);
  first.reply("window", [note], 1);
  expect(access.reason("notes", "a")).toBe("");
  refresh.mockRejectedValueOnce(new Error("offline"));
  first.reply("window");
  await Promise.resolve();
  expect(first.sent.at(-1)?.items).toEqual([note]);
  first.reply("window");
  expect(access.reason("conversations", "a")).toContain("未能读取");
  expect(access.reason("notes", "a")).toBe("");
  page.dispatchEvent(new Event("focus"));
  first.reply("window");
  await Promise.resolve();
  expect(access.reason("conversations", "a")).toBe("");
  first.onclose!({ code: 1006 });
  expect(access.reason("notes", "a")).toContain("断开");
  stop();
  await vi.advanceTimersByTimeAsync(2000);
  expect(Socket.sockets).toHaveLength(1);
});

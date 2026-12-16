/** 一个页面一条连接。刷新、复制标签页时都由服务重新分配身份。 */
declare global {
  interface Window {
    solvemateWindow?: {
      onCloseChange(listener: (closed: boolean) => void): () => void;
    };
  }
}

export type ItemKind = "notes" | "conversations" | "robots" | "skills";
interface OpenItem {
  kind: ItemKind;
  id: string;
}
type Reply = { token: string; sequence: number; busy: OpenItem[] };
const keyOf = ({ kind, id }: OpenItem) => kind + ":" + id;
const inUse = "已在其他窗口打开，当前只读。";
const disconnected = "与本机服务的连接已断开，暂时只读。";
const readFailed = "未能读取最新内容，请刷新后重试。";
const checking = "正在读取最新内容…";

export class WindowAccess {
  private socket?: WebSocket;
  private token?: string;
  private storeId = "";
  private sequence = 0;
  private items = new Map<string, OpenItem>();
  private state = new Map<string, string>();
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private reconnects = 0;
  private closed = false;
  private hidden = false;
  private refresh!: () => Promise<void>;

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(next: Map<string, string>) {
    if (
      next.size === this.state.size &&
      [...next].every(([key, value]) => this.state.get(key) === value)
    )
      return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
  headers(): Record<string, string> {
    return this.token ? { "X-SolveMate-Window": this.token } : {};
  }
  reason(kind: ItemKind, id: string | null | undefined) {
    if (!id) return "";
    return (
      this.state.get(keyOf({ kind, id })) ??
      (this.storeId ? checking : disconnected)
    );
  }

  start(storeId: string, refresh: () => Promise<void>) {
    this.storeId = storeId;
    this.refresh = refresh;
    const unsubscribe = window.solvemateWindow?.onCloseChange((closed) => {
      this.closed = closed;
      if (closed) this.disconnect();
      else this.resume();
    });
    const hide = () => {
      this.hidden = true;
      this.disconnect();
    };
    const show = () => {
      this.hidden = false;
      this.resume();
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    window.addEventListener("online", this.resume);
    window.addEventListener("focus", this.resume);
    return () => {
      unsubscribe?.();
      this.closed = false;
      this.hidden = false;
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("online", this.resume);
      window.removeEventListener("focus", this.resume);
      this.disconnect();
      this.items.clear();
      this.publish(new Map());
      this.storeId = "";
    };
  }
  update(items: OpenItem[]) {
    if (!this.storeId) return;
    const next = new Map(items.map((item) => [keyOf(item), item]));
    if (
      next.size === this.items.size &&
      [...next.keys()].every((key) => this.items.has(key))
    )
      return;
    this.items = next;
    this.publish(
      new Map(
        [...next.keys()].map((key) => [key, this.state.get(key) ?? checking]),
      ),
    );
    this.sync();
  }
  private disconnect = () => {
    clearTimeout(this.timer);
    this.socket?.close();
    this.socket = undefined;
    this.token = undefined;
    this.sequence++;
    this.publish(
      new Map([...this.items.keys()].map((key) => [key, disconnected])),
    );
  };
  private resume = () => {
    const next = new Map(this.state);
    for (const [key, reason] of next)
      if (reason === readFailed) next.set(key, disconnected);
    this.publish(next);
    if (
      !this.socket ||
      [...this.state.values()].some((reason) => reason && reason !== checking)
    ) {
      this.reconnects = 0;
      this.sync();
    }
  };
  private sync = () => {
    clearTimeout(this.timer);
    if (this.closed || this.hidden) return;
    if (!this.socket) {
      if (!this.items.size) return;
      const url = new URL("/local-api/v1/user/window", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(url);
      this.socket = socket;
      socket.onopen = () => {
        if (this.socket === socket) this.sync();
      };
      socket.onmessage = (event) => {
        if (this.socket !== socket) return;
        const reply: Reply = JSON.parse(event.data);
        if (reply.sequence !== this.sequence) return;
        this.token = reply.token;
        this.reconnects = 0;
        void this.accept(reply);
      };
      socket.onclose = (event) => {
        if (this.socket !== socket) return;
        this.disconnect();
        if (event.code === 4001) {
          this.publish(
            new Map(
              [...this.items.keys()].map((key) => [
                key,
                "用户数据已更换，请重新打开应用。",
              ]),
            ),
          );
        } else if (this.reconnects++ < 3) {
          this.timer = setTimeout(this.sync, 1000);
        }
      };
      return;
    }
    if (this.socket.readyState === WebSocket.OPEN)
      this.socket.send(
        JSON.stringify({
          storeId: this.storeId,
          sequence: ++this.sequence,
          items: [...this.items.values()].filter(
            (item) => this.state.get(keyOf(item)) !== readFailed,
          ),
        }),
      );
  };
  private async accept({ sequence, busy }: Reply) {
    const denied = new Set(busy.map(keyOf));
    const next = new Map(this.state);
    const acquired: string[] = [];
    for (const [key, reason] of next) {
      if (denied.has(key)) next.set(key, inUse);
      else if (reason && reason !== readFailed) acquired.push(key);
    }
    // 交接前另一个窗口可能刚刚保存过，不能用之前读到的内容直接进入编辑。
    if (acquired.length) {
      let failure = "";
      try {
        await this.refresh();
      } catch {
        failure = readFailed;
      }
      if (this.sequence !== sequence) return;
      for (const key of acquired) next.set(key, failure);
      if (failure) {
        // 读取失败的条目立即让给其他窗口，保留本窗口仍在正常使用的条目。
        this.publish(next);
        this.sync();
        return;
      }
    }
    this.publish(next);
    // 仅有占用冲突时重新申请。没有逐对象的心跳或按闲置时长强制解锁。
    if (busy.length) this.timer = setTimeout(this.sync, 1000);
  }
}

export const windowAccess = new WindowAccess();

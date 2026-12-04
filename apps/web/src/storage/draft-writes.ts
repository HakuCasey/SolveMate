type Write = (id: string) => Promise<void>;

/** 每份草稿最多一笔在途、一份最新输入。发送可作废在途写入。 */
export class DraftWrites {
  private readonly pending = new Map<
    string,
    { write: Write; timer?: ReturnType<typeof setTimeout> }
  >();
  private readonly settling = new Map<string, Promise<void>>();
  private readonly active = new Map<string, string>();

  schedule(key: string, write: Write) {
    this.cancel(key);
    const entry = {
      write,
      timer: setTimeout(() => {
        this.pending.set(key, { write });
        this.flush(key);
      }, 400),
    };
    this.pending.set(key, entry);
  }

  cancel(key: string) {
    clearTimeout(this.pending.get(key)?.timer);
    this.pending.delete(key);
    return this.active.get(key);
  }

  close() {
    this.flushAll();
  }

  /** 页面离开前立即提交延迟输入；窗口快照负责保留尚未确认的内容。 */
  flushAll() {
    for (const key of this.pending.keys()) {
      const entry = this.pending.get(key)!;
      clearTimeout(entry.timer);
      this.pending.set(key, { write: entry.write });
      this.flush(key);
    }
  }

  /** 取回队列项前等待旧草稿落盘，防止晚到的写入覆盖取回内容。 */
  async settle(key: string) {
    const pending = this.pending.get(key);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.set(key, { write: pending.write });
    }
    this.flush(key);
    while (this.settling.has(key)) await this.settling.get(key);
  }

  private flush(key: string) {
    const next = this.pending.get(key);
    if (!next || next.timer || this.active.has(key)) return;
    this.pending.delete(key);
    const id = crypto.randomUUID();
    this.active.set(key, id);
    const saving = next.write(id).finally(() => {
      this.settling.delete(key);
      this.active.delete(key);
      this.flush(key);
    });
    this.settling.set(key, saving);
  }
}

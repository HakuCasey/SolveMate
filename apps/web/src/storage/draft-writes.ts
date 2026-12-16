type Write = (id: string) => Promise<void>;

/** 每份草稿最多一笔在途、一份最新输入。发送可作废在途写入。 */
export class DraftWrites {
  private readonly pending = new Map<
    string,
    { write: Write; timer?: ReturnType<typeof setTimeout> }
  >();
  private readonly settling = new Map<string, Promise<void>>();
  private readonly failed = new Map<string, { write: Write; error: unknown }>();
  private readonly submitting = new Map<string, Write>();
  private readonly active = new Map<string, string>();

  schedule(key: string, write: Write) {
    this.failed.delete(key);
    clearTimeout(this.pending.get(key)?.timer);
    const entry = {
      write,
      timer: setTimeout(() => {
        this.pending.set(key, { write });
        this.flush(key);
      }, 400),
    };
    this.pending.set(key, entry);
  }

  /** 上一笔还在写时，发送事务作废旧写入。最新输入保留到发送确认，失败再写回。 */
  async prepareSubmission(key: string) {
    const active = this.active.get(key);
    const pending = this.pending.get(key);
    if (!pending) return active;
    if (active) {
      clearTimeout(pending.timer);
      this.pending.delete(key);
      this.submitting.set(key, pending.write);
      return active;
    }
    await this.settle(key);
    return undefined;
  }

  submissionFailed(key: string) {
    const write = this.submitting.get(key);
    this.submitting.delete(key);
    if (write && !this.pending.has(key)) this.schedule(key, write);
  }

  submitted(key: string) {
    this.submitting.delete(key);
    this.failed.delete(key);
    this.active.delete(key);
    this.settling.delete(key);
    this.flush(key);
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
    const failed = this.failed.get(key);
    if (failed) {
      this.failed.delete(key);
      this.pending.set(key, { write: failed.write });
    }
    const pending = this.pending.get(key);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.set(key, { write: pending.write });
    }
    this.flush(key);
    while (this.settling.has(key)) await this.settling.get(key);
    const failure = this.failed.get(key);
    if (failure) throw failure.error;
  }

  private flush(key: string) {
    const next = this.pending.get(key);
    if (!next || next.timer || this.settling.has(key)) return;
    this.pending.delete(key);
    const id = crypto.randomUUID();
    this.active.set(key, id);
    const saving = next
      .write(id)
      .catch((error: unknown) => {
        if (this.active.get(key) === id && !this.pending.has(key))
          this.failed.set(key, { write: next.write, error });
      })
      .finally(() => {
        if (this.active.get(key) !== id) return;
        this.settling.delete(key);
        this.active.delete(key);
        this.flush(key);
      });
    this.settling.set(key, saving);
  }
}

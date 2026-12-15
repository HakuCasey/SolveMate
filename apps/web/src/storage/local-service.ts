import type { AppData } from "@solvemate/contracts";
import { assertAppData } from "../data/validation";
import {
  applyRecords,
  type RecordChange,
  type RecordWriteOptions,
} from "./application-records";
import {
  LocalDataConflictError,
  type AppStorage,
  type RefreshedRecords,
  type UnsavedRecord,
} from "./index";
import {
  userCache,
  publishStorageStatus,
  localRequest,
  LocalServiceError,
  envelope,
  cachedEnvelope,
  isRecordUpgradeFailure,
  readStartupState,
  readCachedState,
  rememberState,
  rememberStateChanges,
  type StateEnvelope,
} from "./local-client";
export {
  userCache,
  UserCache,
  localRequest,
  LocalServiceError,
  userStorageStatus,
  remember,
  toBase64,
  fromBase64,
} from "./local-client";
/** 页面保留现有存储接口；数据库版本由本机服务统一检查。 */
export class LocalAppStorage implements AppStorage {
  private revision = 0;
  private snapshotRevision = 0;
  private storeId = "";
  currentStoreId = () => this.storeId;
  private cached: AppData | null = null;
  private readonly savedRevisions = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  async preserve(record: UnsavedRecord) {
    await userCache.put(`unsaved:${record.id}`, {
      ...record,
      storeId: record.storeId ?? this.storeId,
    });
  }
  async recoveries(): Promise<UnsavedRecord[]> {
    const rows = await userCache.records
      .where("key")
      .startsWith("unsaved:")
      .toArray();
    return rows
      .map((row) => row.value as UnsavedRecord)
      .filter((record) => record?.storeId && record.storeId === this.storeId);
  }
  async forget(id: string) {
    await userCache.records.delete(`unsaved:${id}`);
  }
  private async accept(saved: StateEnvelope) {
    if (
      this.storeId === saved.storeId &&
      saved.revision < this.revision &&
      this.cached
    )
      return { value: this.cached, previousStoreId: undefined };
    const previousStoreId =
      this.storeId !== saved.storeId ? this.storeId || undefined : undefined;
    this.revision = saved.revision;
    this.snapshotRevision = saved.revision;
    this.storeId = saved.storeId;
    this.cached = saved.value;
    this.savedRevisions.clear();
    await rememberState(saved);
    return { value: saved.value, previousStoreId };
  }
  async refresh(): Promise<RefreshedRecords> {
    await this.queue.catch(() => undefined);
    const next =
      (await this.readChanges()) ??
      (await this.accept(await readStartupState()));
    publishStorageStatus({ loadFailure: null });
    return next;
  }

  private async readChanges(): Promise<RefreshedRecords | null> {
    if (!this.cached || !this.storeId) return null;
    const storeId = this.storeId;
    const since = this.snapshotRevision;
    const query = new URLSearchParams({ storeId, since: String(since) });
    const saved = await (await localRequest(`/records?${query}`)).json();
    if (saved.storeId !== this.storeId || saved.changes === null) return null;
    const changes = this.acceptRecords(saved, storeId);
    if (saved.revision >= this.snapshotRevision) {
      this.snapshotRevision = saved.revision;
      for (const [key, revision] of this.savedRevisions)
        if (revision <= this.snapshotRevision) this.savedRevisions.delete(key);
    }
    return { value: this.cached, previousStoreId: undefined, changes };
  }
  async load(): Promise<AppData | null> {
    await this.queue.catch(() => undefined);
    let saved: StateEnvelope;
    try {
      saved = await readStartupState();
    } catch (error) {
      if (isRecordUpgradeFailure(error)) throw error;
      if (
        !(error instanceof LocalServiceError) ||
        (error.code !== "unavailable" &&
          error.code !== "invalid_response" &&
          error.code !== "invalid_user_data" &&
          error.status < 500)
      )
        throw error;
      publishStorageStatus({ loadFailure: error });
      const cached = await readCachedState();
      if (!cached?.value) throw error;
      saved = await cachedEnvelope(cached);
      if (saved.value === null) throw error;
      // 仅用于离线显示以及标记未确认的修改，不参与下次正式读取。
      this.revision = saved.revision;
      this.storeId = saved.storeId;
      return saved.value;
    }
    publishStorageStatus({ loadFailure: null });
    return (await this.accept(saved)).value;
  }
  save(value: AppData): Promise<void> {
    assertAppData(value);
    const copy = structuredClone(value);
    const task = this.queue
      .catch(() => undefined)
      .then(async () => {
        let saved: StateEnvelope;
        try {
          // 防止用户换了本机数据目录后，旧页面把另一套记录覆盖。
          const current = envelope(await (await localRequest("/state")).json());
          if (current.storeId !== this.storeId)
            throw new LocalDataConflictError();
          saved = envelope(
            await (
              await localRequest("/state", {
                method: "PUT",
                body: JSON.stringify({
                  value: copy,
                  expectedRevision: this.revision,
                  expectedStoreId: this.storeId,
                }),
              })
            ).json(),
          );
        } catch (error) {
          if (
            error instanceof LocalServiceError &&
            error.code === "revision_conflict"
          )
            throw new LocalDataConflictError();
          throw error;
        }
        await this.accept(saved);
      });
    this.queue = task;
    return task;
  }

  private acceptRecords(
    saved: { storeId?: string; revision?: number; changes?: RecordChange[] },
    storeId: string,
  ) {
    if (
      saved.storeId !== storeId ||
      this.storeId !== storeId ||
      typeof saved.revision !== "number" ||
      !Number.isSafeInteger(saved.revision) ||
      !Array.isArray(saved.changes)
    )
      throw new LocalDataConflictError();
    const revision = saved.revision;
    if (revision < this.snapshotRevision) return [];
    this.revision = Math.max(this.revision, revision);
    const confirmedChanges = saved.changes.filter(({ kind, owner, id }) => {
      const key = JSON.stringify([kind, owner, id]);
      if ((this.savedRevisions.get(key) ?? 0) >= revision) return false;
      this.savedRevisions.set(key, revision);
      return true;
    });
    if (this.cached && confirmedChanges.length) {
      this.cached = applyRecords(this.cached, confirmedChanges);
      void rememberStateChanges(storeId, revision, confirmedChanges);
    }
    return confirmedChanges;
  }

  async readExecution(conversationId: string, turnId: string) {
    const storeId = this.storeId;
    const path = `/records/execution/${encodeURIComponent(conversationId)}/${encodeURIComponent(turnId)}`;
    return this.acceptRecords(await (await localRequest(path)).json(), storeId);
  }

  async saveRecords(changes: RecordChange[], options?: RecordWriteOptions) {
    if (!changes.length && !options?.consumeDraft) return [];
    const storeId = this.storeId;
    try {
      const body = JSON.stringify({ storeId, changes, ...options });
      const saved = await (
        await localRequest("/records", {
          method: "PUT",
          // 小草稿允许刷新后完成请求；大引用仍由窗口快照保留，避免超过 keepalive 上限。
          keepalive:
            !!options?.draftWriteId &&
            new TextEncoder().encode(body).length <= 60_000,
          body,
        })
      ).json();
      return this.acceptRecords(saved, storeId);
    } catch (error) {
      if (
        error instanceof LocalServiceError &&
        error.code === "revision_conflict"
      )
        throw new LocalDataConflictError();
      throw error;
    }
  }
}
export const appStorage = new LocalAppStorage();

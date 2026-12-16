import { operations } from "../operations/store";
import { recordOperation } from "../operations/records";
import { migrateAppRecords } from "../data/migrate-app-records";
import { assertAppData } from "../data/validation";
import type { AppData } from "@solvemate/contracts";
import {
  LocalDataConflictError,
  type AppStorage,
  type UnsavedRecord,
} from "./index";
import { logError } from "../logger";
import { dataRefresh } from "../refresh/coordinator";
import {
  applyRecords,
  recordChanges,
  type RecordWriteOptions,
} from "./application-records";
import type { RecordChange } from "./application-records";
import type { TurnInput } from "@solvemate/contracts";
import { DataRequestError, isStaleData } from "../refresh/errors";
import {
  dataEqual,
  mergeData,
  resolveDataConflict,
  pendingConflicts,
  type DataConflict,
} from "../refresh/merge";
import {
  retryKey,
  recoveryOperation,
  confirmed,
  recoveryResult,
  resolveRecovery,
  repeatedWrite,
  continuedWrite,
} from "./recovery";

const readRecoveries = { key: "records:recoveries", label: "读取未保存的修改" };
const backupWarning = "本次修改也未能备份，请保持页面打开并重试。";

type Change = AppData | null | ((previous: AppData | null) => AppData | null);
interface Snapshot {
  data: AppData | null;
  loadState: "loading" | "ready" | "error";
  loadFailure: unknown | null;
  saveState: "saving" | "saved" | "error";
  conflict: boolean;
  refreshError: string;
  saveError: string;
  conflicts: DataConflict[];
  recoveries: UnsavedRecord[];
}

/** 保存与刷新共用顺序；刷新基线与工作副本分开，未确认的内容另外保留。 */
export class LocalDataController {
  private state: Snapshot = {
    data: null,
    loadState: "loading",
    loadFailure: null,
    saveState: "saved",
    conflict: false,
    refreshError: "",
    saveError: "",
    conflicts: [],
    recoveries: [],
  };
  private base: AppData | null = null;
  private listeners = new Set<() => void>();
  private lastWrite: Promise<RecordChange[] | void> = Promise.resolve();
  private readingWrite: Promise<void> = Promise.resolve();
  private localReadingProgress: AppData["readingProgress"];
  private generation = 0;
  private scopedGeneration = 0;
  private locked = false;
  private deferred: Change[] = [];
  private unlocked = new Set<() => void>();
  private appliedReads = 0;
  private refreshPromise?: Promise<void>;
  private refreshWanted = false;
  private refreshSkipped = false;
  private recoveryId = crypto.randomUUID();
  private resolving: UnsavedRecord | null = null;
  private temporaryBase: AppData | null = null;
  constructor(
    private readonly storage: AppStorage,
    fallback?: AppData,
  ) {
    if (fallback) {
      this.state.data = fallback;
      this.temporaryBase = structuredClone(fallback);
    }
  }
  snapshot = () => this.state;
  readData = () => this.state.data;
  subscribe = (callback: () => void) => {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  };
  private publish(change: Partial<Snapshot>) {
    this.state = { ...this.state, ...change };
    for (const callback of this.listeners) callback();
  }
  /** 单次请求结束后，按仍待处理的修改和冲突确定整个窗口的保存状态。 */
  private saveResult(
    conflicts: DataConflict[],
    recoveries = this.state.recoveries,
  ): Pick<Snapshot, "saveState" | "saveError" | "conflict"> {
    const conflict = conflicts.length > 0;
    const saveError = conflict
      ? "内容存在修改冲突，请在「备份与恢复 → 诊断」中核对。"
      : recoveries.length
        ? "仍有修改未保存，请在「备份与恢复 → 诊断」中查看。"
        : "";
    return { conflict, saveError, saveState: saveError ? "error" : "saved" };
  }
  initialize = (data: AppData) => {
    this.base = data;
    this.localReadingProgress = data.readingProgress;
    this.publish({
      data,
      loadState: "ready",
      loadFailure: null,
      refreshError: "",
    });
  };
  restoreRecoveries = async () => {
    if (!this.storage.recoveries) return;
    let unreadable = false;
    let saved: UnsavedRecord[] = [];
    try {
      saved = await this.storage.recoveries();
    } catch (error) {
      logError("Failed to read recovery snapshots.", error);
      unreadable = true;
    }
    const pending = [...this.state.recoveries];
    // 每份备份独立迁移、校验。无法读取的原件留在缓存中，不影响其他操作。
    for (const item of saved) {
      try {
        if (
          !item.id ||
          typeof item.id !== "string" ||
          !Number.isFinite(item.createdAt)
        )
          throw new Error("Invalid recovery snapshot metadata.");
        if (pending.some((record) => record.id === item.id)) continue;
        const base = migrateAppRecords(item.base);
        const value = migrateAppRecords(item.value);
        assertAppData(base);
        assertAppData(value);
        pending.push({ ...item, base, value });
      } catch (error) {
        logError("Failed to decode a recovery snapshot.", error);
        unreadable = true;
      }
    }
    if (unreadable) {
      operations.finish(
        operations.start(readRecoveries),
        new Error("部分修改无法读取，备份已保留。请重试。"),
      );
    } else operations.resolve(readRecoveries.key);
    const recoveries = [];
    for (const item of pending) {
      if (this.base && confirmed(item, this.base)) this.forget(item);
      else recoveries.push(item);
    }
    this.publish({
      recoveries,
      ...(this.state.saveState !== "saving" &&
        this.saveResult(this.state.conflicts, recoveries)),
    });
    for (const item of this.state.recoveries)
      operations.restoreFailure(
        recoveryOperation(item),
        item.id,
        item.createdAt,
      );
  };
  failLoad = (error: unknown) =>
    this.publish({ loadState: "error", loadFailure: error });
  private async retain(
    value: AppData,
    id: string = this.recoveryId,
    storeId?: string,
    base = this.base ?? this.temporaryBase,
  ) {
    if (!base) return;
    const record: UnsavedRecord = {
      id,
      createdAt: Date.now(),
      base: structuredClone(base),
      value: structuredClone(value),
      ...(storeId ? { storeId } : {}),
    };
    if (!storeId)
      operations.restoreFailure(
        recoveryOperation(record),
        id,
        record.createdAt,
      );
    this.publish({
      recoveries: [
        record,
        ...this.state.recoveries.filter((item) => item.id !== record.id),
      ],
    });
    try {
      await this.storage.preserve?.(record);
    } catch (error) {
      operations.updateFailure(retryKey(id), { guidance: backupWarning });
      this.publish({ saveError: backupWarning });
      throw error;
    }
  }
  private requestRefresh(error: unknown) {
    if (!isStaleData(error)) return;
    if (this.locked) this.refreshWanted = true;
    else dataRefresh.recover(error, ["records"]);
  }
  private forget(record: UnsavedRecord) {
    operations.resolve(retryKey(record.id));
    if (this.resolving?.id === record.id) this.resolving = null;
    const recoveries = this.state.recoveries.filter(
      (item) => item.id !== record.id,
    );
    this.publish({ recoveries });
    void this.storage
      .forget?.(record.id)
      .catch((error) =>
        logError("Failed to remove a confirmed recovery snapshot.", error),
      );
  }
  private confirmRetainedCommits(latest: AppData) {
    for (const item of this.state.recoveries) {
      if (confirmed(item, latest)) this.forget(item);
    }
  }
  private persist(
    data: AppData,
    previous?: AppData,
    retry?: UnsavedRecord,
    commit = false,
  ) {
    if (!this.base)
      return Promise.reject(
        new Error(
          "用户数据尚未读取成功，输入已保留。请在“备份与恢复”中加载用户数据。",
        ),
      );
    const generation = ++this.generation;
    // 增量提交只保存本次操作前后的差异。其他失败操作可能仍显示在页面上。
    let before = this.storage.saveRecords && previous ? previous : this.base;
    let changes = this.storage.saveRecords
      ? recordChanges(before, data)
      : undefined;
    let repeated = retry;
    if (!retry && changes && this.state.recoveries.length) {
      const submitted = changes;
      repeated = this.state.recoveries.find((item) =>
        repeatedWrite(item, submitted),
      );
      if (!repeated) {
        repeated = this.state.recoveries.find((item) =>
          continuedWrite(item, submitted),
        );
        if (repeated) {
          before = applyRecords(
            before,
            recordChanges(repeated.value, repeated.base),
          );
          changes = recordChanges(before, data);
        }
      }
    }
    const backupId = repeated?.id ?? crypto.randomUUID();
    const description = retry
      ? recoveryOperation(retry)
      : recordOperation(before, data);
    const operation = description
      ? operations.start({ ...description, key: retryKey(backupId) })
      : null;
    this.publish({ saveState: "saving" });
    const result = Promise.resolve()
      .then<RecordChange[] | void>(() =>
        changes && this.storage.saveRecords
          ? this.storage.saveRecords(changes)
          : this.storage.save(data),
      )
      .then((applied) => {
        this.base =
          applied && this.base
            ? applyRecords(this.base, applied)
            : structuredClone(data);
        if (
          repeated &&
          changes &&
          !dataEqual(applyRecords(this.base, changes), this.base)
        )
          throw new LocalDataConflictError();
        if (operation) operations.finish(operation);
        if (repeated) this.forget(repeated);
        this.confirmRetainedCommits(this.base);
        if (generation === this.generation)
          this.publish(this.saveResult(this.state.conflicts));
        return applied;
      })
      .catch(async (error: unknown) => {
        // 列表操作在成功后才更新界面。明确拒绝的删除或改名不能留作以后重放的修改。
        if (
          commit &&
          error instanceof DataRequestError &&
          error.code === "item_in_use"
        ) {
          if (operation) operations.finish(operation);
          this.publish(this.saveResult(this.state.conflicts));
          throw error;
        }
        const failed =
          operation ??
          operations.start({
            key: retryKey(backupId),
            label: "保存用户数据",
          });
        operations.finish(failed, error);
        let saveError =
          error instanceof Error ? error.message : "本次更改尚未保存，请重试。";
        try {
          await this.retain(data, backupId, undefined, before);
        } catch (failure) {
          logError("Failed to retain unconfirmed local changes.", failure);
          saveError = backupWarning;
        }
        if (generation === this.generation)
          this.publish({
            saveState: "error",
            conflict: isStaleData(error),
            saveError,
          });
        this.requestRefresh(error);
        logError("Failed to save local learning data.", error);
        throw error;
      });
    return result;
  }
  private schedulePersist(
    data: AppData,
    previous?: AppData,
    retry?: UnsavedRecord,
    commit = false,
  ) {
    const task = this.lastWrite
      .catch(() => undefined)
      .then(() => this.persist(data, previous, retry, commit));
    this.lastWrite = task;
    return task;
  }
  update = (change: Change) => {
    if (this.locked) {
      this.deferred.push(change);
      return;
    }
    const previous = this.state.data;
    const next = typeof change === "function" ? change(previous) : change;
    if (next === previous) return;
    this.publish({ data: next });
    if (!next) return;
    if (!this.base) {
      void this.retain(next).catch((error: unknown) =>
        logError("Failed to retain changes before records loaded.", error),
      );
      return;
    }
    if (this.state.conflict || this.state.conflicts.length) {
      void this.retain(next, crypto.randomUUID(), undefined, previous).catch(
        (error: unknown) =>
          logError("Failed to retain pending changes.", error),
      );
      return;
    }
    // 常规保存按工作区生成顺序提交。独立的对话事务不进入这个等待链。
    if (!this.storage.saveRecords) {
      this.lastWrite = this.persist(next);
      void this.lastWrite.catch(() => undefined);
      return;
    }
    void this.schedulePersist(next, previous ?? undefined).catch(
      () => undefined,
    );
  };
  commit = async (change: (previous: AppData) => AppData): Promise<AppData> => {
    if (this.refreshPromise && !this.storage.saveRecords)
      await this.refreshPromise;
    if (this.locked) throw new Error("正在保存另一项修改，请稍后重试。");
    if (this.state.conflicts.length)
      throw new Error("有尚未确认的修改冲突，请先在“处理修改冲突”中核对。");
    this.locked = true;
    try {
      await this.lastWrite.catch(() => undefined);
      if (!this.state.data) throw new Error("用户数据尚未读取完成。");
      const previous = this.state.data;
      const next = change(previous);
      if (!this.base) {
        await this.retain(next);
        throw new Error(
          "用户数据尚未读取成功，输入已保留。请在“备份与恢复”中加载用户数据。",
        );
      }
      const applied = await this.schedulePersist(
        next,
        previous,
        undefined,
        true,
      );
      const committed =
        applied && this.state.data
          ? applyRecords(this.state.data, applied)
          : next;
      this.publish({ data: committed });
      return committed;
    } catch (error) {
      this.requestRefresh(error);
      throw error;
    } finally {
      this.unlock();
    }
  };
  saveReadingProgress = (next: NonNullable<AppData["readingProgress"]>) => {
    const task = this.readingWrite
      .catch(() => undefined)
      .then(async () => {
        const previous = this.localReadingProgress;
        const changedPositions = Object.entries(next.positions).filter(
          ([id, value]) => !dataEqual(value, previous?.positions[id]),
        );
        const changedDocuments = Object.entries(next.documents).filter(
          ([id, value]) => !dataEqual(value, previous?.documents[id]),
        );
        if (!changedPositions.length && !changedDocuments.length) return;
        await this.commitScoped((data) => ({
          ...data,
          readingProgress: {
            positions: {
              ...data.readingProgress?.positions,
              ...Object.fromEntries(changedPositions),
            },
            documents: {
              ...data.readingProgress?.documents,
              ...Object.fromEntries(changedDocuments),
            },
          },
        }));
        this.localReadingProgress = next;
      });
    this.readingWrite = task;
    return task;
  };
  commitScoped = async (
    change: (previous: AppData) => AppData,
    options?: RecordWriteOptions,
    prepareTurn?: (data: AppData) => TurnInput | undefined,
  ): Promise<AppData> => {
    if (!this.storage.saveRecords) return this.commit(change);
    const previous = this.state.data;
    if (!this.base || !previous) throw new Error("本机数据尚未读取完成。");
    const next = change(previous);
    const turn = prepareTurn?.(next);
    try {
      const changes = await this.storage.saveRecords(
        recordChanges(previous, next),
        turn ? { ...options, turn } : options,
      );
      return this.adoptRecords(changes) ?? previous;
    } catch (error) {
      this.requestRefresh(error);
      throw error;
    }
  };
  adoptRecords = (changes: RecordChange[]): AppData | null => {
    if (changes.length) this.scopedGeneration++;
    if (this.base) this.base = applyRecords(this.base, changes);
    if (this.state.data && changes.length)
      this.publish({ data: applyRecords(this.state.data, changes) });
    return this.state.data;
  };
  private unlock() {
    this.locked = false;
    for (const resolve of this.unlocked) resolve();
    this.unlocked.clear();
    for (const change of this.deferred.splice(0)) this.update(change);
    if (this.refreshWanted && !this.refreshPromise) {
      this.refreshWanted = false;
      void dataRefresh.refresh(["records"], true);
    }
  }
  /** 只恢复失败记录相对原基线的修改；与当前记录冲突时交给现有核对流程。 */
  restoreRecovery = async (id: string): Promise<boolean> => {
    if (this.locked) throw new Error("正在保存其他修改，请稍后重试。");
    if (this.state.conflicts.length) throw new Error("请先处理当前修改冲突。");
    try {
      await this.refresh();
    } catch (error) {
      operations.updateFailure(retryKey(id), {
        error: "未能读取最新用户数据，本次未提交修改。请重试。",
      });
      throw error;
    }
    await this.lastWrite.catch(() => undefined);
    const record = this.state.recoveries.find((item) => item.id === id);
    // 刷新可能已经确认上次写入。此时不能再次提交，也不能改为提交别的操作。
    if (!record) return true;
    if (
      this.locked ||
      this.state.conflicts.length ||
      !this.base ||
      !this.state.data
    )
      throw new Error("记录已变化，请先核对当前内容。");
    this.locked = true;
    try {
      const before = this.base;
      const result = recoveryResult(record, before);
      if (result.conflicts.length) {
        this.resolving = record;
        this.publish({
          data: applyRecords(this.state.data, result.changes),
          conflicts: result.conflicts,
          conflict: true,
          saveState: "error",
          saveError: "备份与当前用户数据存在修改冲突，请选择要保留的内容。",
        });
        return false;
      }
      const applied = await this.schedulePersist(result.data, before, record);
      const changes = applied ?? result.changes;
      this.publish({ data: applyRecords(this.state.data, changes) });
      return true;
    } catch (error) {
      this.requestRefresh(error);
      throw error;
    } finally {
      this.unlock();
    }
  };
  retry = async (key?: string) => {
    if (key === readRecoveries.key) return this.restoreRecoveries();
    if (this.state.conflicts.length || this.locked) return;
    const records = this.state.recoveries;
    const record =
      key !== undefined
        ? records.find((item) => retryKey(item.id) === key)
        : records.length === 1
          ? records[0]
          : undefined;
    if (record)
      await this.restoreRecovery(record.id).catch((error: unknown) =>
        logError("Failed to retry a pending save.", error),
      );
  };
  resolve = (index: number, choice: "local" | "remote") => {
    const conflict = this.state.conflicts[index];
    if (
      !conflict ||
      !this.state.data ||
      (conflict.deleted && choice === "local")
    )
      return;
    const data = resolveDataConflict(
      this.state.data,
      conflict,
      choice,
      this.base,
    );
    const conflicts = this.state.conflicts.filter(
      (_, current) => current !== index,
    );
    if (
      data.defaultRobotId &&
      !data.robots.some((robot) => robot.id === data.defaultRobotId)
    )
      data.defaultRobotId =
        this.base?.defaultRobotId &&
        data.robots.some((robot) => robot.id === this.base?.defaultRobotId)
          ? this.base.defaultRobotId
          : (data.robots[0]?.id ?? null);
    if (this.base) {
      for (const item of this.resolving
        ? [this.resolving]
        : this.state.recoveries) {
        const resolved = resolveRecovery(item, this.base, conflict, choice);
        if (!resolved) continue;
        if (confirmed({ ...item, ...resolved }, this.base)) this.forget(item);
        else {
          void this.retain(
            resolved.value,
            item.id,
            undefined,
            resolved.base,
          ).catch((error) =>
            logError("Failed to retain a resolved change.", error),
          );
          if (this.resolving) this.resolving = { ...item, ...resolved };
        }
      }
    }
    if (!conflicts.length) this.resolving = null;
    this.publish({
      data,
      conflicts,
      ...this.saveResult(conflicts),
    });
  };
  // 已进入保存队列的修改结束后，其他窗口才可接手。失败由原保存流程报告并保留输入。
  waitForWrites = async () => {
    if (this.locked)
      await new Promise<void>((resolve) => this.unlocked.add(resolve));
    await this.lastWrite.catch(() => undefined);
  };
  // 交接之前发出的读取可能尚未返回，不能用它确认交接后的内容。
  refreshForOpen = async () => {
    if (this.refreshPromise) await this.refreshPromise.catch(() => undefined);
    const before = this.appliedReads;
    while (this.appliedReads === before) {
      if (this.locked)
        await new Promise<void>((resolve) => this.unlocked.add(resolve));
      if (!this.base || !this.state.data)
        throw new Error("用户数据尚未读取完成。");
      // 并发提交会使在途快照失效。只在快照确实被跳过时补读，读取失败直接交给上层。
      await this.refresh();
    }
  };
  refresh = (): Promise<void> => {
    if (this.refreshPromise) return this.refreshPromise;
    const task = (async () => {
      const concurrent = !!this.storage.saveRecords && !!this.storage.refresh;
      if (!concurrent) await this.lastWrite.catch(() => undefined);
      if (this.locked) {
        this.refreshWanted = true;
        return;
      }
      if (!this.state.data || !this.base) return;
      let ownsLock = !concurrent;
      if (ownsLock) this.locked = true;
      try {
        const scopedGeneration = this.scopedGeneration;
        const startingBase = this.base;
        const {
          value: latest,
          previousStoreId,
          changes,
        } = this.storage.refresh
          ? await this.storage.refresh()
          : {
              value: await this.storage.load(),
              previousStoreId: undefined,
              changes: undefined,
            };
        if (concurrent) {
          await this.lastWrite.catch(() => undefined);
          if (this.locked) {
            this.refreshSkipped = true;
            this.refreshWanted = true;
            return;
          }
          ownsLock = true;
          this.locked = true;
        }
        if (
          !previousStoreId &&
          (scopedGeneration !== this.scopedGeneration ||
            startingBase !== this.base)
        ) {
          this.refreshSkipped = true;
          this.refreshWanted = true;
          return;
        }
        const working = this.state.data;
        if (!working || !this.base) return;
        this.appliedReads++;
        if (
          changes?.length === 0 &&
          !this.refreshSkipped &&
          !this.state.conflict
        ) {
          if (this.state.refreshError) this.publish({ refreshError: "" });
          return;
        }
        this.refreshSkipped = false;
        const dirty = !dataEqual(working, this.base);
        if (previousStoreId) {
          // 此前排队的修改基于旧记录，只能回到原数据时使用。
          let retained: AppData | null = working;
          for (const change of this.deferred.splice(0))
            retained = typeof change === "function" ? change(retained) : change;
          if (retained && (dirty || !dataEqual(working, retained)))
            void this.retain(retained, this.recoveryId, previousStoreId).catch(
              (error: unknown) =>
                logError(
                  "Failed to retain edits for the previous data directory.",
                  error,
                ),
            );
          const current = latest ?? this.temporaryBase;
          if (!current) throw new Error("本机数据尚未初始化。");
          this.base = current;
          this.localReadingProgress = current.readingProgress;
          this.recoveryId = crypto.randomUUID();
          this.resolving = null;
          this.publish({
            data: current,
            refreshError: "",
            saveState: "saved",
            saveError: "",
            conflict: false,
            conflicts: [],
            recoveries: [],
          });
          for (const failure of operations.snapshot().failures)
            if (failure.key.startsWith("records:"))
              operations.resolve(failure.key);
          return;
        }
        if (!latest) throw new Error("暂时无法读取用户数据，当前内容仍保留。");
        this.confirmRetainedCommits(latest);
        const result =
          dirty || this.state.conflicts.length
            ? mergeData(this.base, working, latest)
            : { data: latest, conflicts: [] };
        // 保留尚未解决的字段冲突；一次普通刷新不能把冲突解释成用户已确认。
        const conflicts = pendingConflicts(
          this.state.conflicts,
          result.conflicts,
          result.data,
          latest,
        );
        this.base = latest;
        const data = {
          ...result.data,
          selection: working.selection,
          materialSelection: working.materialSelection,
        };
        this.publish({
          data,
          conflicts,
          refreshError: "",
          ...this.saveResult(conflicts),
        });
      } catch (error) {
        this.publish({
          refreshError:
            error instanceof Error
              ? error.message
              : "对话、笔记和配置未能读取，请重试。",
        });
        logError("Failed to refresh local records.", error);
        throw error;
      } finally {
        if (ownsLock) this.unlock();
      }
    })().finally(() => {
      if (this.refreshPromise === task) this.refreshPromise = undefined;
      if (this.refreshWanted && !this.locked) {
        this.refreshWanted = false;
        void dataRefresh.refresh(["records"], true);
      }
    });
    this.refreshPromise = task;
    return task;
  };
}

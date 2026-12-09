import { operations } from "../operations/store";
import { recordOperation } from "../operations/records";
import { migrateAppRecords } from "../data/migrate-app-records";
import type { AppData } from "@solvemate/contracts";
import type { AppStorage, UnsavedRecord } from "./index";
import { logError } from "../logger";
import { dataRefresh } from "../refresh/coordinator";
import {
  applyRecords,
  recordChanges,
  type RecordWriteOptions,
} from "./application-records";
import type { RecordChange } from "./application-records";
import type { TurnInput } from "@solvemate/contracts";
import { isStaleData } from "../refresh/errors";
import {
  dataEqual,
  mergeData,
  resolveDataConflict,
  pendingConflicts,
  type DataConflict,
} from "../refresh/merge";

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
  private refreshPromise?: Promise<void>;
  private refreshWanted = false;
  private refreshSkipped = false;
  private recoveryId = crypto.randomUUID();
  private restoringRecoveryId: string | null = null;
  private failedCommits = new Map<string, string>();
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
    if (this.storage.recoveries)
      this.publish({ recoveries: await this.storage.recoveries() });
  };
  failLoad = (error: unknown) =>
    this.publish({ loadState: "error", loadFailure: error });
  private async retain(value: AppData, id = this.recoveryId, storeId?: string) {
    const base = this.base ?? this.temporaryBase;
    if (!base) return;
    const record: UnsavedRecord = {
      id,
      createdAt: Date.now(),
      base: structuredClone(base),
      value: structuredClone(value),
      ...(storeId ? { storeId } : {}),
    };
    // 本窗口持续收到的回复更新同一份保留记录，不为每个文本片段增加一份备份。
    this.publish({
      recoveries: [
        record,
        ...this.state.recoveries.filter((item) => item.id !== record.id),
      ],
    });
    try {
      await this.storage.preserve?.(record);
    } catch (error) {
      this.publish({
        refreshError: "本次修改未能备份到浏览器，请保持页面打开并重试。",
      });
      throw error;
    }
  }
  private requestRefresh(error: unknown) {
    if (!isStaleData(error)) return;
    if (this.locked) this.refreshWanted = true;
    else dataRefresh.recover(error, ["records"]);
  }
  private confirmRetainedCommits(latest: AppData) {
    const confirmed = new Set<string>();
    for (const [key, id] of this.failedCommits) {
      const retained = this.state.recoveries.find((item) => item.id === id);
      if (!retained) continue;
      const changes = recordChanges(retained.base, retained.value);
      // 逐项核对完整写入结果；无关更新可以保留，部分写入或内容不同不能算成功。
      if (!dataEqual(applyRecords(latest, changes), latest)) continue;
      this.failedCommits.delete(key);
      operations.resolve(key);
      confirmed.add(id);
      void this.storage
        .forget?.(id)
        .catch((error) =>
          logError("Failed to remove a confirmed recovery snapshot.", error),
        );
    }
    if (confirmed.size)
      this.publish({
        recoveries: this.state.recoveries.filter(
          (item) => !confirmed.has(item.id),
        ),
      });
  }
  private persist(data: AppData, transactional = false, previous?: AppData) {
    if (!this.base)
      return Promise.reject(
        new Error(
          "用户数据尚未读取成功，输入已保留。请在“备份与恢复”中加载用户数据。",
        ),
      );
    const generation = ++this.generation;
    const changes = this.storage.saveRecords
      ? recordChanges(previous ?? this.base, data)
      : undefined;
    // 未发布的配置提交独立保留，后续回复或阅读进度不能覆盖这份候选内容。
    const backupId = transactional ? crypto.randomUUID() : this.recoveryId;
    const description = recordOperation(this.base, data);
    const operation = description
      ? operations.start(
          transactional
            ? { ...description, key: `records:commit:${description.key}` }
            : description,
        )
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
        if (operation) operations.finish(operation);
        if (transactional && operation)
          this.failedCommits.delete(operation.key);
        // 完整快照成功落盘后，先前未确认的同一批修改已一并完成；独立提交失败仍需恢复。
        if (!transactional) {
          for (const failed of operations.snapshot().failures) {
            if (
              failed.key.startsWith("records:") &&
              !failed.key.startsWith("records:commit:")
            )
              operations.resolve(failed.key);
          }
        }
        if (this.restoringRecoveryId && !this.state.conflicts.length) {
          const restored = this.restoringRecoveryId;
          this.restoringRecoveryId = null;
          this.publish({
            recoveries: this.state.recoveries.filter(
              (item) => item.id !== restored,
            ),
          });
          void this.storage
            .forget?.(restored)
            .catch((error) =>
              logError("Failed to remove a saved recovery snapshot.", error),
            );
        }
        if (this.state.recoveries.some((item) => item.id === this.recoveryId))
          this.recoveryId = crypto.randomUUID();
        if (generation === this.generation)
          this.publish({ saveState: "saved", conflict: false, saveError: "" });
        return applied;
      })
      .catch(async (error: unknown) => {
        const failed =
          operation ??
          operations.start({
            key: "records:background",
            label: "更新阅读记录",
          });
        operations.finish(failed, error);
        if (transactional) this.failedCommits.set(failed.key, backupId);
        try {
          await this.retain(data, backupId);
        } catch (failure) {
          logError("Failed to retain unconfirmed local changes.", failure);
          this.publish({
            refreshError: "本次修改未能备份到浏览器，请保持页面打开并重试。",
          });
        }
        if (generation === this.generation)
          this.publish({
            saveState: "error",
            conflict: isStaleData(error),
            saveError:
              error instanceof Error
                ? error.message
                : "本次更改尚未保存，请重试。",
          });
        this.requestRefresh(error);
        logError("Failed to save local learning data.", error);
        throw error;
      });
    return result;
  }
  private schedulePersist(
    data: AppData,
    transactional = false,
    previous?: AppData,
  ) {
    const task = this.lastWrite
      .catch(() => undefined)
      .then(() => this.persist(data, transactional, previous));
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
      void this.retain(next).catch((error: unknown) =>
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
    void this.schedulePersist(next, false, previous ?? undefined).catch(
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
      const applied = await this.schedulePersist(next, true, previous);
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
    await this.refresh();
    if (this.locked || this.state.conflicts.length)
      throw new Error("记录已变化，请先处理当前修改冲突。");
    const record = this.state.recoveries.find((item) => item.id === id);
    if (!record || !this.state.data)
      throw new Error("未找到这份记录，请重新打开后查看。");
    this.locked = true;
    try {
      const current = this.state.data;
      const result = mergeData(
        migrateAppRecords(record.base),
        migrateAppRecords(record.value),
        current,
      );
      const restored = {
        ...result.data,
        selection: current.selection,
        materialSelection: current.materialSelection,
      };
      this.restoringRecoveryId = id;
      if (result.conflicts.length) {
        this.publish({
          data: restored,
          conflicts: result.conflicts,
          conflict: true,
          saveState: "error",
          saveError: "备份与当前用户数据存在修改冲突，请选择要保留的内容。",
        });
        return false;
      }
      await this.schedulePersist(restored, true, current);
      this.publish({ data: restored });
      return true;
    } catch (error) {
      // 恢复未成功时，后续无关保存不能把这份备份误当作已恢复而移除。
      this.restoringRecoveryId = null;
      this.requestRefresh(error);
      throw error;
    } finally {
      this.unlock();
    }
  };
  retry = (key?: string) => {
    const candidate =
      key && this.failedCommits.has(key)
        ? [key, this.failedCommits.get(key)!]
        : this.failedCommits.entries().next().value;
    if (candidate && !this.state.conflicts.length) {
      const [operationKey, id] = candidate;
      return (
        this.restoringRecoveryId === id && this.state.data
          ? this.schedulePersist(this.state.data, true).then(() => true)
          : this.restoreRecovery(id)
      )
        .then((restored) => {
          if (restored) {
            operations.resolve(operationKey);
            this.failedCommits.delete(operationKey);
          }
        })
        .catch(() => undefined);
    }
    if (!this.state.data || this.state.conflicts.length)
      return Promise.resolve();
    if (this.state.conflict) {
      return dataRefresh.refresh(["records"]).then(() => undefined);
    }
    return this.schedulePersist(this.state.data).catch(() => undefined);
  };
  resolve = (index: number, choice: "local" | "remote") => {
    const conflict = this.state.conflicts[index];
    if (
      !conflict ||
      !this.state.data ||
      (conflict.deleted && choice === "local")
    )
      return;
    const data = resolveDataConflict(this.state.data, conflict, choice);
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
    this.publish({
      data,
      conflicts,
      conflict: !!conflicts.length,
      saveState: dataEqual(data, this.base) ? "saved" : "error",
      saveError: conflicts.length
        ? "请核对剩余的修改冲突。"
        : dataEqual(data, this.base)
          ? ""
          : "本页修改已保留，确认后可点击“重试保存”。",
    });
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
        if (dirty && !previousStoreId)
          void this.retain(working).catch((error: unknown) =>
            logError(
              "Failed to retain edits before reading current records.",
              error,
            ),
          );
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
          this.restoringRecoveryId = null;
          this.failedCommits.clear();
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
          conflict: !!conflicts.length,
          refreshError: "",
          saveState: dataEqual(data, latest)
            ? "saved"
            : dirty
              ? "error"
              : "saved",
          saveError: conflicts.length
            ? "内容存在修改冲突，输入已保留，请在“处理修改冲突”中核对。"
            : dirty
              ? "已读取最新的用户数据，本页修改已保留，请确认后重试保存。"
              : "",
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

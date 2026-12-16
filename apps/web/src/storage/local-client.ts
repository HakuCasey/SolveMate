import { windowAccess } from "./window-access";
import { migrateAppRecords } from "../data/migrate-app-records";
import Dexie, { type Table } from "dexie";
import type { AppData } from "@solvemate/contracts";
import { assertAppData } from "../data/validation";
import { logError } from "../logger";
import { DataRequestError } from "../refresh/errors";
import { dataRefresh } from "../refresh/coordinator";
import { applyRecords, type RecordChange } from "./application-records";

interface CacheRecord {
  key: string;
  value: unknown;
}
type CachedChange = RecordChange & { storeId: string; revision: number };
export interface StateEnvelope {
  storeId: string;
  revision: number;
  value: AppData | null;
}
export class UserCache extends Dexie {
  records!: Table<CacheRecord, string>;
  stateChanges!: Table<CachedChange, [string, string, string, string]>;
  constructor(name = "solvemate-server-cache") {
    super(name);
    // 保留历史表结构，启动时不读写旧的候选快照。
    this.version(1).stores({ records: "key", pending: "id" });
    this.version(2).stores({
      stateChanges: "[storeId+kind+owner+id], storeId",
    });
    // 社区包属于可重新下载的缓存；旧包包含已下线题目，不带入新版。
    this.version(3)
      .stores({})
      .upgrade(async (tx) => {
        await tx
          .table("records")
          .filter(
            (item) => item.key.startsWith("package:") || item.key === "content",
          )
          .delete();
      });
  }
  async get<T>(key: string): Promise<T | undefined> {
    return (await this.records.get(key))?.value as T | undefined;
  }
  async put(key: string, value: unknown) {
    await this.records.put({ key, value });
  }
}
export const userCache = new UserCache();

/** 正式快照定期替换离线基线，平时只更新确认过的条目。 */
export async function rememberState(saved: StateEnvelope) {
  await userCache
    .transaction("rw", userCache.records, userCache.stateChanges, async () => {
      const previous = await userCache.get<StateEnvelope>("state");
      if (
        previous?.storeId === saved.storeId &&
        previous.revision > saved.revision
      )
        return;
      await userCache.put("state", saved);
      await userCache.stateChanges
        .filter(
          (item) =>
            item.storeId !== saved.storeId || item.revision <= saved.revision,
        )
        .delete();
    })
    .catch(cacheFailure);
}

export async function rememberStateChanges(
  storeId: string,
  revision: number,
  changes: RecordChange[],
) {
  await userCache
    .transaction("rw", userCache.records, userCache.stateChanges, async () => {
      const base = await userCache.get<StateEnvelope>("state");
      if (base?.storeId !== storeId || revision <= base.revision) return;
      const previous = await userCache.stateChanges.bulkGet(
        changes.map(({ kind, owner, id }) => [storeId, kind, owner, id]),
      );
      await userCache.stateChanges.bulkPut(
        changes.flatMap((change, index) =>
          (previous[index]?.revision ?? 0) <= revision
            ? [{ ...change, storeId, revision }]
            : [],
        ),
      );
    })
    .catch(cacheFailure);
}

export async function readCachedState() {
  return userCache.transaction(
    "r",
    userCache.records,
    userCache.stateChanges,
    async () => {
      const base = await userCache.get<StateEnvelope>("state");
      if (!base?.value) return base;
      const changes = await userCache.stateChanges
        .where("storeId")
        .equals(base.storeId)
        .toArray();
      if (!changes.length) return base;
      return {
        ...base,
        value: applyRecords(base.value, changes),
        revision: changes.reduce(
          (revision, item) => Math.max(revision, item.revision),
          base.revision,
        ),
      };
    },
  );
}
export class LocalServiceError extends DataRequestError {
  constructor(message: string, code: string, status = 0) {
    super(message, code, status);
  }
}
export type StorageStatus = {
  online: boolean;
  upgrading: boolean;
  upgrade?: UpgradeProgress | null;
  warning: string;
  loadFailure: unknown | null;
};
export type UpgradeStep = "checking" | "backup" | "converting" | "saving";
export type UpgradeProgress = {
  state: "running" | "failed" | "completed";
  step?: UpgradeStep;
  completed: UpgradeStep[];
  startedAt: number;
  finishedAt?: number;
  error?: string;
};

export async function readUpgradeProgress(signal?: AbortSignal) {
  const value = (await (
    await localRequest("/state/upgrade", { signal })
  ).json()) as UpgradeProgress | null;
  if (
    !value ||
    !["running", "failed", "completed"].includes(value.state) ||
    !Array.isArray(value.completed) ||
    !Number.isSafeInteger(value.startedAt) ||
    (value.finishedAt !== undefined && !Number.isSafeInteger(value.finishedAt))
  )
    return null;
  return value;
}
let status: StorageStatus = {
  online: true,
  upgrading: false,
  warning: "",
  loadFailure: null,
};
const listeners = new Set<() => void>();
export const userStorageStatus = {
  snapshot: () => status,
  subscribe(callback: () => void) {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  },
};
export function publishStorageStatus(change: Partial<StorageStatus>) {
  status = { ...status, ...change };
  for (const callback of listeners) callback();
}
const serviceUnavailableMessage =
  "无法连接本机服务。请在项目目录运行 npm start，服务启动后点击“重新读取”。";

export async function localRequest(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/local-api/v1/user${path}`, {
      ...init,
      cache: "no-store",
      signal: init.signal ?? AbortSignal.timeout(60000),
      headers: {
        "X-SolveMate-Client": "web",
        ...windowAccess.headers(),
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (error) {
    if (init.signal?.aborted && init.signal.reason?.name === "AbortError")
      throw error;
    publishStorageStatus({ online: false });
    logError("Failed to connect to local storage.", error);
    throw new LocalServiceError(serviceUnavailableMessage, "unavailable");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      detail?: unknown;
      code?: string;
    };
    // 代理无法连接本机服务时会返回空的 5xx；服务自身的结构化错误须原样保留。
    const unavailable =
      response.status >= 500 && !body.code && typeof body.detail !== "string";
    publishStorageStatus({ online: !unavailable });
    const failure = new LocalServiceError(
      typeof body.detail === "string"
        ? body.detail
        : unavailable
          ? serviceUnavailableMessage
          : "本机服务未能完成请求，请重试。原有数据已保留。",
      unavailable ? "unavailable" : (body.code ?? "request_failed"),
      response.status,
    );
    if (init.method && init.method !== "GET") {
      if (path.startsWith("/content"))
        dataRefresh.recover(failure, ["content"]);
    }
    throw failure;
  }
  publishStorageStatus({ online: true });
  return response;
}
export function isRecordUpgradeFailure(
  error: unknown,
): error is LocalServiceError {
  return (
    error instanceof LocalServiceError &&
    [
      "record_upgrade_failed",
      "record_format_newer",
      "record_service_outdated",
    ].includes(error.code)
  );
}

let pendingRecordUpgrade: Promise<StateEnvelope> | undefined;

export async function readStartupState(): Promise<StateEnvelope> {
  try {
    return envelope(await (await localRequest("/state")).json());
  } catch (error) {
    if (
      !(error instanceof LocalServiceError) ||
      error.code !== "record_upgrade_required"
    )
      throw error;
  }
  pendingRecordUpgrade ??= upgradeRecords().finally(() => {
    pendingRecordUpgrade = undefined;
  });
  return pendingRecordUpgrade;
}

async function upgradeRecords(): Promise<StateEnvelope> {
  publishStorageStatus({
    upgrading: true,
    loadFailure: null,
    upgrade: {
      state: "running",
      step: "checking",
      completed: [],
      startedAt: Date.now(),
    },
  });
  const polling = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function poll() {
    try {
      const progress = await readUpgradeProgress(polling.signal);
      if (!polling.signal.aborted && progress?.state === "running")
        publishStorageStatus({ upgrade: progress });
    } catch {
      // 升级请求负责报告错误；进度暂时不可用时保留上次实际步骤。
    } finally {
      if (!polling.signal.aborted) timer = setTimeout(() => void poll(), 250);
    }
  }
  timer = setTimeout(() => void poll(), 250);
  try {
    return envelope(
      await (
        await localRequest("/state/upgrade", {
          method: "POST",
          body: "{}",
          signal: AbortSignal.timeout(600_000),
        })
      ).json(),
    );
  } catch (error) {
    const progress = await readUpgradeProgress(AbortSignal.timeout(2000)).catch(
      () => null,
    );
    if (progress?.state === "failed")
      publishStorageStatus({ upgrade: progress });
    if (isRecordUpgradeFailure(error)) throw error;
    throw new LocalServiceError(
      "未能确认本地数据更新结果。请检查本机服务后重试。",
      "record_upgrade_failed",
    );
  } finally {
    polling.abort();
    clearTimeout(timer);
    publishStorageStatus({ upgrading: false });
  }
}
export function envelope(value: unknown): StateEnvelope {
  const item = value as StateEnvelope;
  if (
    !item ||
    typeof item.storeId !== "string" ||
    !Number.isSafeInteger(item.revision) ||
    item.revision < 0
  )
    throw new LocalServiceError(
      "本机服务返回的用户数据格式不正确，请确认网页与本机服务版本一致。",
      "invalid_response",
      422,
    );
  if ((item.value as { schemaVersion?: number } | null)?.schemaVersion === 3)
    throw new LocalServiceError(
      "网页和本机服务版本不同，请更新软件或重启本机服务后重试。",
      "record_service_outdated",
      409,
    );
  try {
    if (item.value !== null) assertAppData(item.value);
  } catch (error) {
    logError("Local records did not pass application validation.", error);
    throw new LocalServiceError(
      "用户数据未通过校验，原有数据已保留，请检查备份或使用对应版本打开。",
      "invalid_response",
      422,
    );
  }
  return item;
}
/** 离线缓存也须先备份再转换；写入备份失败时不覆盖原缓存。 */
export async function cachedEnvelope(
  value: StateEnvelope | undefined,
): Promise<StateEnvelope> {
  if (!value) return envelope(value);
  const upgraded = value?.value ? migrateAppRecords(value.value) : value?.value;
  const current = envelope({ ...value, value: upgraded });
  if (upgraded !== value.value)
    await userCache.put(
      `records-backup:${value.storeId}:${value.revision}`,
      value,
    );
  return current;
}
export function toBase64(bytes: Uint8Array): string {
  let result = "";
  for (let i = 0; i < bytes.length; i += 16384)
    result += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(result);
}
export function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
export async function remember(key: string, value: unknown) {
  try {
    await userCache.put(key, value);
  } catch (error) {
    cacheFailure(error);
  }
}

function cacheFailure(error: unknown) {
  logError("Failed to cache local records.", error);
  publishStorageStatus({
    warning: "数据已保存在 user 目录，但浏览器缓存未能更新。",
  });
}

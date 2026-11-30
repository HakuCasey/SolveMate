import { migrateAppRecords } from "../data/migrate-app-records";
import Dexie, { type Table } from "dexie";
import type { AppData } from "@solvemate/contracts";
import { assertAppData } from "../data/validation";
import { logError } from "../logger";
import { DataRequestError } from "../refresh/errors";
import { dataRefresh } from "../refresh/coordinator";

interface CacheRecord {
  key: string;
  value: unknown;
}
export interface StateEnvelope {
  acceptLegacyBrowserData?: boolean;
  storeId: string;
  revision: number;
  value: AppData | null;
}
export class UserCache extends Dexie {
  records!: Table<CacheRecord, string>;
  pending!: Table<
    { id: string; value: AppData; updatedAt?: number; storeId?: string },
    string
  >;
  constructor(name = "solvemate-server-cache") {
    super(name);
    this.version(1).stores({ records: "key", pending: "id" });
  }
  async get<T>(key: string): Promise<T | undefined> {
    return (await this.records.get(key))?.value as T | undefined;
  }
  async put(key: string, value: unknown) {
    await this.records.put({ key, value });
  }
}
export const userCache = new UserCache();
// sessionStorage 只保存窗口编号；未确认的数据本身保存在 IndexedDB 缓存中。
function windowWriterId() {
  try {
    const key = "solvemate:writer-id";
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}
export const writerId = windowWriterId();
export class LocalServiceError extends DataRequestError {
  constructor(message: string, code: string, status = 0) {
    super(message, code, status);
  }
}
export type StorageStatus = {
  online: boolean;
  upgrading: boolean;
  warning: string;
  loadFailure: unknown | null;
};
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
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (error) {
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
  publishStorageStatus({ upgrading: true, loadFailure: null });
  try {
    return envelope(
      await (
        await localRequest("/state/upgrade", { method: "POST", body: "{}" })
      ).json(),
    );
  } catch (error) {
    if (isRecordUpgradeFailure(error)) throw error;
    throw new LocalServiceError(
      "未能确认本地数据更新结果。请检查本机服务后重试。",
      "record_upgrade_failed",
    );
  } finally {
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
      "本机服务返回的记录格式不正确，请确认网页与本机服务版本一致。",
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
      "本机学习记录未通过校验，原数据已保留，请检查备份或使用对应版本打开。",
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
    logError("Failed to cache local records.", error);
    publishStorageStatus({
      warning: "数据已保存在 user 目录，但浏览器缓存未能更新。",
    });
  }
}

import {
  appRecordFormat,
  migrateNoteMetadata,
  type AppData,
} from "@solvemate/contracts";

/** 仅用于读取旧缓存、浏览器导入和未确认的保存。本机记录由本机服务升级。 */
export function migrateAppRecords(value: unknown): AppData {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Saved records are not an object.");
  const record = value as { schemaVersion?: number; drafts?: unknown };
  if (record.schemaVersion === appRecordFormat) return value as AppData;
  if (record.schemaVersion !== 3)
    throw new Error("Local data has an unsupported schema version.");
  const next: AppData = {
    ...migrateNoteMetadata(value),
    schemaVersion: appRecordFormat,
  };
  if (record.drafts !== undefined) {
    if (
      !record.drafts ||
      typeof record.drafts !== "object" ||
      Array.isArray(record.drafts)
    )
      throw new Error("Saved drafts are not an object.");
    next.drafts = Object.fromEntries(
      Object.entries(record.drafts).map(([key, draft]) => [
        key,
        typeof draft === "string" ? { text: draft, references: [] } : draft,
      ]),
    );
  }
  return next;
}

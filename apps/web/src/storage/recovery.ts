import type { AppData } from "@solvemate/contracts";
import { recordOperation } from "../operations/records";
import {
  dataEqual,
  mergeData,
  resolveDataConflict,
  type DataConflict,
} from "../refresh/merge";
import {
  applyRecords,
  recordChanges,
  type RecordChange,
} from "./application-records";
import type { UnsavedRecord } from "./index";

export const retryKey = (id: string) => `records:retry:${id}`;
export function recoveryOperation(record: UnsavedRecord) {
  return {
    ...(recordOperation(record.base, record.value) ?? {
      label: "保存用户数据",
    }),
    key: retryKey(record.id),
  };
}

const sameTarget = (a: RecordChange, b: RecordChange) =>
  a.kind === b.kind && a.owner === b.owner && a.id === b.id;

export function confirmed(record: UnsavedRecord, latest: AppData) {
  const changes = recordChanges(record.base, record.value);
  return dataEqual(applyRecords(latest, changes), latest);
}

// 原表单再次提交相同内容时，笔记会重新生成时间戳。不能只按名称或操作类型判断。
function sameSubmission(a: RecordChange, b: RecordChange) {
  if (!sameTarget(a, b) || !dataEqual(a.before?.value, b.before?.value))
    return false;
  if (dataEqual(a.after?.value, b.after?.value)) return true;
  if (a.kind !== "notes" || !a.after || !b.after) return false;
  const withoutTime = (value: unknown) => ({
    ...(value as object),
    updatedAt: undefined,
    ...(!a.before ? { createdAt: undefined } : {}),
  });
  return dataEqual(withoutTime(a.after.value), withoutTime(b.after.value));
}

export function repeatedWrite(record: UnsavedRecord, changes: RecordChange[]) {
  const prior = recordChanges(record.base, record.value);
  return (
    prior.length > 0 &&
    prior.length === changes.length &&
    prior.every((old) => changes.some((next) => sameSubmission(old, next)))
  );
}

/** 连续调节同一设置时，上一档可能只显示在页面上。沿用这次修改前已确认的值。 */
export function continuedWrite(record: UnsavedRecord, changes: RecordChange[]) {
  const prior = recordChanges(record.base, record.value);
  return (
    prior.length > 0 &&
    prior.length === changes.length &&
    prior.every(
      (old) =>
        old.after &&
        old.before &&
        changes.some(
          (next) =>
            sameTarget(old, next) &&
            next.after &&
            dataEqual(old.after?.value, next.before?.value),
        ),
    )
  );
}

/** 只把所选操作合并到已确认的数据上，保留其他操作原有的重试范围。 */
export function recoveryResult(record: UnsavedRecord, latest: AppData) {
  const { data, conflicts } = mergeData(record.base, record.value, latest);
  const scope = recordChanges(record.base, record.value);
  const changes = recordChanges(latest, data).filter((change) =>
    scope.some((item) => sameTarget(item, change)),
  );
  return { data: applyRecords(latest, changes), changes, conflicts };
}

export function resolveRecovery(
  record: UnsavedRecord,
  latest: AppData,
  conflict: DataConflict,
  choice: "local" | "remote",
) {
  const result = recoveryResult(record, latest);
  if (
    !result.conflicts.some(
      (item) =>
        dataEqual(item.path, conflict.path) &&
        dataEqual(item.local, conflict.local),
    )
  )
    return;
  return {
    base: resolveDataConflict(record.base, conflict, "remote", latest),
    value: resolveDataConflict(record.value, conflict, choice, latest),
  };
}

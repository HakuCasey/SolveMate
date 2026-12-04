import type { AppData } from "@solvemate/contracts";
import { DataRequestError } from "../refresh/errors";
import type { RecordChange, RecordWriteOptions } from "./application-records";

export interface UnsavedRecord {
  id: string;
  createdAt: number;
  base: AppData;
  value: AppData;
  storeId?: string;
}

export interface RefreshedRecords {
  value: AppData | null;
  previousStoreId?: string;
  changes?: RecordChange[];
}

export interface AppStorage {
  load(): Promise<AppData | null>;
  save(data: AppData): Promise<void>;
  saveRecords?(
    changes: RecordChange[],
    options?: RecordWriteOptions,
  ): Promise<RecordChange[]>;
  refresh?(): Promise<RefreshedRecords>;
  preserve?(record: UnsavedRecord): Promise<void>;
  recoveries?(): Promise<UnsavedRecord[]>;
  forget?(id: string): Promise<void>;
}

export class LocalDataConflictError extends DataRequestError {
  constructor() {
    super(
      "其他窗口已更新记录，本页更改尚未保存，请刷新后核对。",
      "revision_conflict",
      409,
    );
    this.name = "LocalDataConflictError";
  }
}

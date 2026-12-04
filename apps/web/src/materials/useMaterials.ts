import type { UploadEvent } from "./upload-progress";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Material } from "@solvemate/contracts";
import { materialApi } from "./api";
import { requireActiveSubject, type SubjectDirectory } from "../state/subjects";
import { createMaterialOperations } from "./operations";
import { createMaterialQuery } from "./query";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { dataRefresh } from "../refresh/coordinator";

export function useMaterials(readSubjects: () => SubjectDirectory) {
  const [items, setItems] = useState<Material[]>([]);
  const latestItems = useRef(items);
  const readItems = useCallback(() => latestItems.current, []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const importing = useRef(false);
  const [query] = useState(() =>
    createMaterialQuery(
      materialApi.list,
      (next) => {
        latestItems.current = next.items;
        setItems(next.items);
        setError(next.warning);
      },
      setError,
    ),
  );
  const refresh = query.refresh;
  useRefreshResource("materials", query.refreshOrThrow);
  const applyRecord = useCallback(
    (record: Material) => {
      query.invalidate();
      const previous = latestItems.current;
      const next = [
        previous.find(
          (item) => item.id === record.id && item.revision > record.revision,
        ) ?? record,
        ...previous.filter((item) => item.id !== record.id),
      ];
      latestItems.current = next;
      setItems(next);
    },
    [query],
  );
  const operations = useMemo(
    () =>
      createMaterialOperations({
        readSubjects,
        importFile: materialApi.import,
        assignCourse: materialApi.assignCourse,
      }),
    [readSubjects],
  );
  useEffect(() => {
    let alive = true;
    void query.restoreCached(materialApi.cached).then(async () => {
      if (alive) await refresh();
    });
    return () => {
      alive = false;
      query.invalidate();
    };
  }, [query, refresh]);
  const processing = items.some(
    (item) =>
      item.version.status === "processing" ||
      ["running", "stopping"].includes(
        item.availability?.processing?.phase ?? "",
      ),
  );
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => {
      void refresh();
    }, 2000);
    return () => clearInterval(timer);
  }, [processing, refresh]);
  async function importFiles(
    files: File[],
    courseId: string | null,
    onProgress?: (event: UploadEvent) => void,
    signal?: AbortSignal,
  ) {
    if (importing.current) throw new Error("正在上传另一批资料，请稍后重试。");
    importing.current = true;
    setError("");
    query.invalidate();
    try {
      const result = await operations.importFiles(
        files,
        courseId,
        (file, loaded = 0, total = file.size) => {
          // 传输字节变化不修改资料记录，只在文件开始上传时使旧查询失效。
          if (loaded === 0) query.invalidate();
          setBusy(`正在上传 ${file.name}…`);
          onProgress?.({ file, loaded, total, phase: "uploading" });
        },
        (record, file, reused) => {
          applyRecord(record);
          onProgress?.({
            file,
            loaded: file.size,
            total: file.size,
            phase: "uploaded",
            record,
            reused,
          });
        },
        (file, error) =>
          onProgress?.({
            file,
            loaded: 0,
            total: file.size,
            phase: "failed",
            error,
          }),
        signal,
      );
      await refresh();
      if (result.failed.length)
        setError((previous) =>
          [
            previous,
            ...result.failed.map(
              ({ file, message }) => `${file.name}：${message}`,
            ),
          ]
            .filter(Boolean)
            .join("\n"),
        );
      return result;
    } finally {
      importing.current = false;
      setBusy("");
    }
  }
  async function importImages(
    files: File[],
    title: string,
    courseId: string | null,
    signal: AbortSignal,
    onProgress: (count: number) => void,
    onUploaded?: () => void,
  ) {
    if (importing.current) throw new Error("正在上传另一批资料，请稍后重试。");
    requireActiveSubject(readSubjects(), courseId);
    importing.current = true;
    query.invalidate();
    try {
      const result = await materialApi.importImages(
        files,
        title,
        courseId,
        signal,
        onProgress,
        onUploaded,
      );
      applyRecord(result.record);
      void materialApi.remember(result.record);
      return result;
    } finally {
      importing.current = false;
    }
  }
  async function controlProcessing(
    item: Material,
    action: "stop" | "resume" | "retry" | "redo",
    page?: number,
  ) {
    const status = await materialApi.controlProcessing(
      `${encodeURIComponent(item.id)}/${encodeURIComponent(item.version.contentVersion)}`,
      action,
      page,
    );
    const latest = latestItems.current.find((entry) => entry.id === item.id);
    if (
      latest?.version.contentVersion === item.version.contentVersion &&
      latest.availability
    ) {
      applyRecord({
        ...latest,
        availability: {
          ...latest.availability,
          readerAvailable: status.ready,
          processing: status,
        },
      });
    }
    await refresh();
  }
  async function retry(id: string) {
    try {
      query.invalidate();
      const record = await materialApi.retry(id);
      applyRecord(record);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "重试处理失败。");
    }
  }
  async function updateRecord(
    change: () => Promise<Material>,
    onSaved?: (record: Material) => void,
  ) {
    query.invalidate();
    try {
      const record = await change();
      applyRecord(record);
      onSaved?.(record);
      const warning = await materialApi.remember(record);
      const next = await refresh();
      if (!next) setError(warning || "资料已保存，列表尚未刷新，请重新读取。");
      return record;
    } catch (failure) {
      dataRefresh.recover(failure, ["records", "materials"]);
      throw failure;
    }
  }
  const assignCourse = (item: Material, courseId: string | null) =>
    updateRecord(() => operations.assignCourse(item, courseId, applyRecord));
  const rename = (item: Material, title: string) =>
    updateRecord(() => materialApi.rename(item, title));
  const remove = (
    item: Material,
    deleteCopies: boolean,
    onRemoved?: (record: Material) => void,
  ) => updateRecord(() => materialApi.remove(item, deleteCopies), onRemoved);
  return {
    items,
    readItems,
    error,
    busy,
    refresh,
    importFiles,
    importImages,
    controlProcessing,
    retry,
    assignCourse,
    rename,
    remove,
  };
}
export type PersonalMaterials = ReturnType<typeof useMaterials>;

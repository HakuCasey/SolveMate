import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ContentApi } from "./api";
import { contentApiBase, useContentServiceUrl } from "./settings";
import {
  ContentError,
  type RemoteCourse,
  type UpdateResponse,
} from "./contracts";
import {
  makeSnapshot,
  storedVersion,
  type ContentSnapshot,
  type InstalledCourse,
  type InstallOptions,
} from "./storage";
import { contentStorage } from "./local-storage";
import { logError } from "../logger";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { dataRefresh } from "../refresh/coordinator";

type Phase =
  "downloading" | "verifying" | "saving" | "done" | "error" | "cancelled";
export interface Transfer {
  courseId: string;
  materialId?: string;
  phase: Phase;
  received: number;
  total: number;
  message: string;
}
function message(error: unknown, fallback: string): string {
  if (error instanceof ContentError) return error.message;
  if (error instanceof Error && error.name === "QuotaExceededError")
    return "本地存储空间不足，原有版本仍可使用。";
  return fallback;
}

export function useOfficialContent() {
  const configuredServiceUrl = useContentServiceUrl();
  const apiBase = contentApiBase(configuredServiceUrl);
  const api = useMemo(() => new ContentApi(apiBase), [apiBase]);
  const [snapshot, setSnapshot] = useState<ContentSnapshot>(() =>
    makeSnapshot(),
  );
  const snapshotRef = useRef(snapshot);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [remote, setRemote] = useState<RemoteCourse[]>([]);
  const [updates, setUpdates] = useState<Record<string, UpdateResponse>>({});
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const downloading = useRef<AbortController | null>(null);
  const refreshing = useRef<Promise<void> | null>(null);
  const catalogServiceUrl = useRef(apiBase);
  const localGeneration = useRef({ version: 0 });
  const localRead = useRef<Promise<ContentSnapshot> | null>(null);
  const catalogGeneration = useRef({ version: 0 });

  const applySnapshot = useCallback((next: ContentSnapshot) => {
    snapshotRef.current = next;
    setSnapshot(next);
  }, []);
  const readSnapshot = useCallback(() => snapshotRef.current, []);
  const reloadLocal = useCallback(async () => {
    if (!(await dataRefresh.refresh(["content"], true)))
      throw new Error("无法重新读取本机课程，已有文件和记录仍保留。");
    return snapshotRef.current;
  }, []);
  // 本机快照和远端目录各自管理读取顺序，窗口刷新不能取消目录查询的收尾。
  const readLocal = useCallback((): Promise<ContentSnapshot> => {
    if (downloading.current) return Promise.resolve(snapshotRef.current);
    if (localRead.current) return localRead.current;
    const request = ++localGeneration.current.version;
    const task = (async () => {
      try {
        const latest = await contentStorage.load();
        if (
          request === localGeneration.current.version &&
          !downloading.current
        ) {
          applySnapshot(latest);
          setLoadError("");
          setReady(true);
        }
        return snapshotRef.current;
      } catch (error) {
        if (request !== localGeneration.current.version)
          return snapshotRef.current;
        logError("Failed to restore downloaded courses.", error);
        setReady(true);
        setLoadError(
          error instanceof Error
            ? error.message
            : "无法读取本机课程，已有数据已保留，请重新读取。",
        );
        throw error;
      } finally {
        if (request === localGeneration.current.version)
          localRead.current = null;
      }
    })();
    localRead.current = task;
    return task;
  }, [applySnapshot]);
  useRefreshResource("content", readLocal);
  useEffect(() => {
    const localRequests = localGeneration.current;
    const catalogRequests = catalogGeneration.current;
    void readLocal().catch(() => undefined);
    return () => {
      localRequests.version++;
      localRead.current = null;
      catalogRequests.version++;
      downloading.current?.abort();
    };
  }, [readLocal]);

  const refresh = useCallback((): Promise<void> => {
    const serviceChanged = catalogServiceUrl.current !== apiBase;
    if (refreshing.current && !serviceChanged) return refreshing.current;
    if (downloading.current) return Promise.resolve();
    if (serviceChanged) {
      catalogServiceUrl.current = apiBase;
      setRemote([]);
      setUpdates({});
      setCheckedAt(null);
    }
    const request = ++catalogGeneration.current.version;
    setChecking(true);
    setConnectionError("");
    setTransfer((previous) =>
      previous &&
      ["downloading", "verifying", "saving"].includes(previous.phase)
        ? previous
        : null,
    );
    const task = (async () => {
      try {
        if (!(await dataRefresh.refresh(["records", "materials"], true)))
          throw new ContentError("无法刷新资料归属和删除状态，请重试。");
        // 先读取本机版本，避免其他窗口已完成下载后仍按旧指针查询。
        const local = await readLocal();
        if (
          request !== catalogGeneration.current.version ||
          downloading.current
        )
          return;
        const catalog = await api.catalog();
        const results = await Promise.all(
          catalog.map((course) =>
            api.update(course, storedVersion(local, course.id)),
          ),
        );
        if (
          request !== catalogGeneration.current.version ||
          downloading.current
        )
          return;
        setRemote(catalog);
        setUpdates(
          Object.fromEntries(results.map((item) => [item.course_id, item])),
        );
        setCheckedAt(Date.now());
      } catch (error) {
        if (request !== catalogGeneration.current.version) return;
        logError("Failed to check official course updates.", error);
        setConnectionError(
          message(error, "无法连接社区内容服务，已下载的内容仍可使用。"),
        );
      } finally {
        if (request === catalogGeneration.current.version) {
          setChecking(false);
          refreshing.current = null;
        }
      }
    })();
    refreshing.current = task;
    return task;
  }, [api, apiBase, readLocal]);

  const install = useCallback(
    async (
      courseId: string,
      forceUpdate = false,
      options: InstallOptions = {},
    ): Promise<InstalledCourse | null> => {
      if (downloading.current) return null;
      localGeneration.current.version++;
      localRead.current = null;
      catalogGeneration.current.version++;
      refreshing.current = null;
      setChecking(false);
      const controller = new AbortController();
      downloading.current = controller;
      const current = snapshotRef.current;
      const previousVersion = storedVersion(current, courseId);
      const local = current.installed.find(
        (item) =>
          item.courseId === courseId && item.version === previousVersion,
      );
      const repairVersion = options.repairVersion;
      const repair = !forceUpdate
        ? repairVersion
          ? current.installed.find(
              (item) =>
                item.courseId === courseId && item.version === repairVersion,
            )
          : local?.available === false
            ? local
            : undefined
        : undefined;
      const operation: { phase: Phase } = { phase: "downloading" };
      const report = (next: Phase, received = 0, total = 0, text = "") => {
        operation.phase = next;
        setTransfer({
          courseId,
          materialId: options.materialId,
          phase: next,
          received,
          total,
          message: text,
        });
      };
      report("downloading");
      try {
        let update: UpdateResponse;
        if (repair) {
          update = {
            latest: repair.manifest,
            status: "up_to_date",
            course_id: courseId,
            current_version: previousVersion,
            update_available: false,
          };
        } else {
          const catalog = await api.catalog(controller.signal);
          const course = catalog.find((entry) => entry.id === courseId);
          if (!course) throw new ContentError("社区目录中没有这门课程。");
          update = await api.update(course, previousVersion, controller.signal);
        }
        if (update.status === "unknown_version")
          throw new ContentError("社区服务无法确认本地版本，已保留当前内容。");
        if (
          update.status === "up_to_date" &&
          local &&
          local.available !== false
        ) {
          setUpdates((previous) => ({ ...previous, [courseId]: update }));
          report("done", 0, 0, "当前已是最新版本。");
          return null;
        }
        const manifest = update.latest;
        const bytes =
          repair?.archive ??
          (await api.download(manifest, controller.signal, (received) =>
            report("downloading", received, manifest.size_bytes),
          ));
        report("verifying", bytes.length, bytes.length);
        const installed = await contentStorage.install(
          manifest,
          bytes,
          previousVersion,
          controller.signal,
          () => report("saving", bytes.length, bytes.length),
        );
        const nextInstalled = [
          ...current.installed.filter(
            (item) =>
              !(
                item.courseId === courseId && item.version === installed.version
              ),
          ),
          installed,
        ];
        const nextHeads = [
          ...current.heads.filter((head) => head.courseId !== courseId),
          { courseId, version: installed.version },
        ];
        applySnapshot(
          makeSnapshot(
            nextInstalled,
            nextHeads,
            current.missingHeads.filter((head) => head.courseId !== courseId),
          ),
        );
        if (!repair)
          setUpdates((previous) => ({
            ...previous,
            [courseId]: {
              ...update,
              status: "up_to_date",
              current_version: installed.version,
              update_available: false,
            },
          }));
        report(
          "done",
          bytes.length,
          bytes.length,
          previousVersion
            ? "更新已保存，可继续阅读新版本。"
            : "课程已下载并保存，可离线阅读。",
        );
        return installed;
      } catch (error) {
        if (controller.signal.aborted && operation.phase !== "saving")
          report("cancelled", 0, 0, "已取消下载，原有内容未被替换。");
        else {
          logError("Failed to install official course content.", error);
          report(
            "error",
            0,
            0,
            message(
              error,
              operation.phase === "saving"
                ? "保存失败，原有版本未被替换，请重试。"
                : "下载或校验失败，原有版本未被替换，请重试。",
            ),
          );
        }
        return null;
      } finally {
        downloading.current = null;
        // 写入期间略过的读取在操作结束后执行，不重复下载或保存。
        void dataRefresh.refresh(["content"], true);
      }
    },
    [api, applySnapshot],
  );

  const catalogMatchesCurrentService = catalogServiceUrl.current === apiBase;
  return {
    checkedAt: catalogMatchesCurrentService ? checkedAt : null,
    snapshot,
    readSnapshot,
    reloadLocal,
    ready,
    loadError,
    remote: catalogMatchesCurrentService ? remote : [],
    updates: catalogMatchesCurrentService ? updates : {},
    checking,
    connectionError,
    transfer,
    refresh,
    install,
    cancel: () => {
      if (transfer?.phase !== "saving") downloading.current?.abort();
    },
  };
}
export type OfficialContent = ReturnType<typeof useOfficialContent>;

import { operations, trackOperation } from "../operations/store";
import { uploadRequest } from "./upload-request";
import Dexie, { type Table } from "dexie";
import {
  assertMetadata,
  type Material,
  type MaterialProcessing,
  type MaterialLocation,
} from "@solvemate/contracts";
import { DataRequestError } from "../refresh/errors";
import { dataRefresh } from "../refresh/coordinator";
import type {
  AnnotationContent,
  AnnotationList,
  AnnotationTarget,
  PdfAnnotation,
} from "./pdf-annotations";

class MaterialCache extends Dexie {
  materials!: Table<Material, string>;
  files!: Table<{ key: string; blob: Blob; revision?: string | null }, string>;
  versions!: Table<{ key: string; record: Material }, string>;
  pages!: Table<{ key: string; text: string }, string>;
  annotations!: Table<{ key: string; value: AnnotationList }, string>;
  constructor() {
    super("solvemate-materials");
    this.version(1).stores({ materials: "id", files: "key", pages: "key" });
    this.version(2).stores({ versions: "key", questions: "key" });
    this.version(3).stores({ annotations: "key" });
    // 已安装的版本 3 也必须执行题目缓存清理，同时保留资料和批注。
    this.version(4).stores({ questions: null });
  }
}
const cache = new MaterialCache();
export const locationKey = (location: MaterialLocation) =>
  `${location.materialId}/${location.contentVersion}/${location.pageNumber}`;
const prefix = "/local-api/v1/materials";
function annotationsPath({ materialId, contentVersion }: AnnotationTarget) {
  return `/${encodeURIComponent(materialId)}/${encodeURIComponent(contentVersion)}/annotations`;
}
let cacheGeneration = 0;

async function request(path = "", options: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetch(prefix + path, {
      ...options,
      headers: { "X-SolveMate-Client": "web", ...options.headers },
      cache: "no-store",
      signal: options.signal ?? AbortSignal.timeout(120000),
    });
  } catch {
    throw new DataRequestError(
      "无法连接本机资料服务，请在项目目录运行 npm start 后重试。",
      "unavailable",
    );
  }
  return checkedResponse(response);
}
async function checkedResponse(response: Response) {
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as {
      detail?: unknown;
      code?: string;
    };
    const failure = new DataRequestError(
      typeof error.detail === "string"
        ? error.detail
        : "资料请求失败，请重试。",
      error.code ?? `http_${response.status}`,
      response.status,
    );
    dataRefresh.recover(failure, ["records", "materials"]);
    throw failure;
  }
  return response;
}
function material(value: unknown): Material {
  try {
    assertMetadata("Material", value);
  } catch (error) {
    if (error instanceof Error)
      operations.recordDiagnosticFailure(
        { key: "materials:metadata", label: "读取资料记录" },
        Date.now(),
        error,
      );
    throw new DataRequestError(
      "资料记录格式无法读取，请刷新应用后重试。",
      "material_metadata_invalid",
    );
  }
  return value as Material;
}
const api = {
  async annotations(target: AnnotationTarget, signal: AbortSignal) {
    const key = annotationsPath(target);
    try {
      const value = (await (
        await request(key, { signal })
      ).json()) as AnnotationList;
      if (!signal.aborted)
        await cache.annotations.put({ key, value }).catch(() => undefined);
      return value;
    } catch (error) {
      if (
        signal.aborted ||
        !(error instanceof DataRequestError) ||
        error.code !== "unavailable"
      )
        throw error;
      const cached = await cache.annotations.get(key).catch(() => undefined);
      if (!cached) throw error;
      return cached.value;
    }
  },
  async writeAnnotation(
    target: AnnotationTarget,
    id: string,
    expectedStoreId: string,
    expectedRevision: number,
    content: AnnotationContent | null,
  ) {
    const key = annotationsPath(target);
    const response = await request(`${key}/${encodeURIComponent(id)}`, {
      method: content ? "PUT" : "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedStoreId,
        expectedRevision,
        ...(content ? { content } : {}),
      }),
    });
    const annotation = content
      ? ((await response.json()) as PdfAnnotation)
      : null;
    await cache.annotations
      .update(key, (cached) => {
        if (cached.value.storeId !== expectedStoreId) return;
        const items = cached.value.items.filter((item) => item.id !== id);
        if (annotation) items.push(annotation);
        cached.value.items = items;
      })
      .catch(() => undefined);
    return annotation;
  },
  cached: async () => {
    const items = await cache.materials.toArray();
    return items.map((item) => {
      // 浏览器只有缓存；正式记录由本机迁移。缓存更新前保留已下载文件的可读性。
      const old = item as Material & { courseId?: string | null };
      if (old.kind) return material(item);
      const { courseId, ...value } = old;
      return material({
        ...value,
        subjectId: courseId ?? null,
        kind: "textbooks",
        version: {
          ...value.version,
          storagePath: `uploads/${value.id}/${value.currentVersion}`,
        },
      });
    });
  },
  async remember(record: Material) {
    cacheGeneration++;
    try {
      await cache.transaction("rw", cache.materials, async () => {
        const previous = await cache.materials.get(record.id);
        if (!previous || previous.revision <= record.revision)
          await cache.materials.put(record);
      });
      return "";
    } catch {
      return "资料已保存，但浏览器未能缓存本次修改。";
    }
  },
  async list() {
    const generation = ++cacheGeneration;
    const response = await request("?processing=true");
    const values: unknown = await response.json();
    if (!Array.isArray(values))
      throw new Error("资料列表格式无效，请重新读取。");
    let items = values.map(material);
    // 本机记录是原件保存结果，浏览器缓存失败不能把原件标为保存失败。
    const unreadable = Number(
      response.headers.get("X-SolveMate-Material-Errors") || 0,
    );
    let warning =
      unreadable > 0
        ? `有 ${unreadable} 份资料记录无法读取，原文件仍保留。请检查本机服务日志。`
        : "";
    if (unreadable > 0) {
      const previous = await cache.materials.toArray().catch(() => []);
      items = [
        ...items,
        ...previous
          .filter((old) => !items.some((item) => item.id === old.id))
          .map((old) => ({
            ...old,
            availability: {
              originalAvailable: false,
              readerAvailable: false,
              error: "资料记录暂时无法读取，请恢复文件后刷新。",
            },
          })),
      ];
    }
    dataRefresh.reportIssue(
      "materials",
      warning ||
        items
          .map((item) => item.availability?.error)
          .filter(Boolean)
          .slice(0, 1)
          .join(""),
    );
    try {
      await cache.transaction("rw", cache.materials, async () => {
        // 修改完成后，较早发出的列表请求不能覆盖已缓存的新名称或删除标记。
        if (generation !== cacheGeneration) return;
        await cache.materials.clear();
        await cache.materials.bulkPut(items);
      });
    } catch {
      warning = "资料已保存在本机，但浏览器未能缓存资料列表。";
    }
    return { items, warning };
  },
  async import(
    file: File,
    courseId: string,
    onProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal,
  ) {
    if (file.size > 100 * 1024 * 1024)
      throw new Error("文件超过 100 MiB，请拆分或压缩后重新导入。");
    const query = new URLSearchParams({
      filename: file.name,
      processing: "true",
      ...(courseId ? { courseId } : {}),
    });
    const response = await (onProgress
      ? uploadRequest(`${prefix}?${query}`, file, onProgress, { signal }).then(
          checkedResponse,
        )
      : request(`?${query}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: file,
          signal,
        }));
    return {
      record: material(await response.json()),
      reused: response.status === 200,
    };
  },
  async importImages(
    files: File[],
    title: string,
    courseId: string | null,
    signal: AbortSignal,
    onProgress: (count: number) => void,
    onUploaded?: () => void,
  ) {
    const query = new URLSearchParams({
      title,
      ...(courseId ? { courseId } : {}),
    });
    const sizes = files.map((file) => file.size);
    let total = 0;
    const boundaries = sizes.map((size) => (total += size));
    const response = await uploadRequest(
      `${prefix}/images?${query}`,
      new Blob(files),
      (loaded) => onProgress(boundaries.filter((end) => end <= loaded).length),
      { signal, sizes, onUploaded },
    ).then(checkedResponse);
    return {
      record: material(await response.json()),
      reused: response.status === 200,
    };
  },
  async controlProcessing(
    key: string,
    action: "stop" | "resume" | "retry" | "redo",
    page?: number,
  ) {
    const status: unknown = await (
      await request(`/${key}/ocr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, page }),
        signal: AbortSignal.timeout(10000),
      })
    ).json();
    assertMetadata("MaterialProcessing", status);
    return status as MaterialProcessing;
  },
  async assignCourse(item: Material, courseId: string | null) {
    return material(
      await (
        await request(`/${encodeURIComponent(item.id)}/subject`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subjectId: courseId,
            expectedRevision: item.revision,
          }),
        })
      ).json(),
    );
  },
  async activate(item: Material, version: string) {
    return material(
      await (
        await request(`/${encodeURIComponent(item.id)}/version`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ version, expectedRevision: item.revision }),
        })
      ).json(),
    );
  },
  async version(id: string, version: string) {
    const key = `${id}/${version}`;
    try {
      const record = material(
        await (
          await request(
            `/${encodeURIComponent(id)}/${encodeURIComponent(version)}/metadata?processing=true`,
          )
        ).json(),
      );
      await cache.versions.put({ key, record }).catch(() => undefined);
      return record;
    } catch (error) {
      if (!(error instanceof DataRequestError) || error.code !== "unavailable")
        throw error;
      const saved = await cache.versions.get(key).catch(() => undefined);
      if (!saved) throw error;
      return saved.record;
    }
  },
  async rename(item: Material, title: string) {
    return material(
      await (
        await request(`/${encodeURIComponent(item.id)}/title`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, expectedRevision: item.revision }),
        })
      ).json(),
    );
  },
  async remove(item: Material, deleteCopies = false) {
    const path = `/${encodeURIComponent(item.id)}${deleteCopies ? "?processing=true" : ""}`;
    const removed = material(
      await (
        await request(path, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevision: item.revision,
            ...(deleteCopies ? { deleteCopies } : {}),
          }),
        })
      ).json(),
    );
    if (removed.availability?.copiesRemoved) {
      const prefix = `${item.id}/`;
      await Promise.allSettled(
        [cache.files, cache.versions, cache.pages].map((table) =>
          table.where("key").startsWith(prefix).delete(),
        ),
      );
    }
    return removed;
  },
  async retry(id: string) {
    return material(
      await (
        await request(`/${encodeURIComponent(id)}/retry?processing=true`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
      ).json(),
    );
  },
  async reader(
    location: Pick<MaterialLocation, "materialId" | "contentVersion">,
    force = false,
    revision?: string | null,
  ): Promise<{ blob: Blob; warning: string }> {
    const key = `${location.materialId}/${location.contentVersion}`;
    const saved = await cache.files.get(key).catch(() => undefined);
    const validCache =
      saved && (await saved.blob.slice(0, 5).text()) === "%PDF-";
    if (
      validCache &&
      !force &&
      (revision === undefined || (!!revision && revision === saved.revision))
    )
      return { blob: saved.blob, warning: "" };
    let blob: Blob;
    let actualRevision: string | null | undefined;
    try {
      const response = await request(`/${key}/reader`);
      blob = await response.blob();
      actualRevision =
        response.headers.get("X-SolveMate-Ocr-Revision") ?? revision;
    } catch (failure) {
      if (
        validCache &&
        failure instanceof DataRequestError &&
        failure.code === "unavailable"
      )
        return {
          blob: saved.blob,
          warning: "本机服务未连接，正在显示上次保存的阅读文件。",
        };
      throw failure;
    }
    if ((await blob.slice(0, 5).text()) !== "%PDF-")
      throw new Error("本机服务返回的阅读文件不是有效 PDF，请重试读取。");
    let warning = "";
    try {
      await cache.files.put({ key, blob, revision: actualRevision });
    } catch {
      warning =
        "原件已保存在本机，浏览器未能缓存阅读文件；本机服务停止时可能无法重新打开。";
    }
    return { blob, warning };
  },
  async page(location: MaterialLocation) {
    const key = locationKey(location);
    try {
      const value = (await (
        await request(
          `/${location.materialId}/${location.contentVersion}/pages/${location.pageNumber}`,
          { signal: AbortSignal.timeout(15000) },
        )
      ).json()) as Record<string, unknown>;
      if (
        value.materialId !== location.materialId ||
        value.contentVersion !== location.contentVersion ||
        value.pageNumber !== location.pageNumber ||
        typeof value.text !== "string"
      )
        throw new Error("本页文字与资料位置不一致。");
      const text = value.text;
      await cache.pages.put({ key, text }).catch(() => undefined);
      return text;
    } catch (error) {
      if (
        !(error instanceof DataRequestError) ||
        (error.code !== "unavailable" && error.status < 500)
      )
        throw error;
      const saved = await cache.pages.get(key).catch(() => undefined);
      if (saved) return saved.text;
      throw error;
    }
  },
};

export const materialApi = {
  ...api,
  clearCache() {
    cacheGeneration++;
    return cache.transaction("rw", cache.tables, () =>
      Promise.all(cache.tables.map((table) => table.clear())),
    );
  },
  rename: trackOperation(
    ([item]) => ({
      key: `materials:rename:${item.id}`,
      label: "重命名资料",
      targetId: item.id,
      targetName: item.title,
      guidance: "请返回资料列表，核对名称后重试。",
    }),
    api.rename,
  ),
  remove: trackOperation(
    ([item]) => ({
      key: `materials:remove:${item.id}`,
      label: "删除资料",
      targetId: item.id,
      targetName: item.title,
      guidance: "请返回资料列表，核对资料是否仍存在后重试。",
    }),
    api.remove,
  ),
  assignCourse: trackOperation(
    ([item]) => ({
      key: `materials:move:${item.id}`,
      label: "移动资料",
      targetId: item.id,
      targetName: item.title,
      guidance: "请返回资料列表，重新选择目标学科。",
    }),
    api.assignCourse,
  ),
};

import { discoveryVersion } from "../discovery/catalog";
import {
  decodeDiscoverySnapshot,
  type DiscoverySnapshot,
} from "../discovery/snapshot";
import {
  parseSkills,
  decodeSkill,
  type RemoteSkill,
} from "../research/catalog";
import { DEFAULT_CONTENT_SERVICE_URL } from "./settings";
import {
  ContentError,
  MAX_PACKAGE_BYTES,
  courseUpdate,
  parseCatalog,
  parseManifest,
  type ReleaseManifest,
  type RemoteCourse,
} from "./contracts";

/** 请求仅发送公开课程编号与版本，不携带浏览器凭据或学习记录。 */
export class ContentApi {
  constructor(private base = DEFAULT_CONTENT_SERVICE_URL) {}
  private async bytes(
    path: string,
    limit: number,
    signal?: AbortSignal,
    onProgress?: (received: number) => void,
  ): Promise<Uint8Array> {
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(
      () =>
        controller.abort(
          new DOMException("Content request timed out.", "TimeoutError"),
        ),
      30_000,
    );
    try {
      const response = await fetch(`${this.base.replace(/\/$/, "")}${path}`, {
        signal: controller.signal,
        credentials: "omit",
        cache: "no-cache",
        redirect: "error",
      });
      if (!response.ok)
        throw new ContentError(
          response.status === 503
            ? "社区内容暂时不可用，请稍后重试。"
            : "无法获取社区内容，请稍后重试。",
        );
      const declared = response.headers.get("Content-Length");
      if (declared && Number(declared) > limit)
        throw new ContentError("内容超过当前支持的大小。");
      if (!response.body) throw new ContentError("没有收到完整的内容数据。");
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = [];
      let received = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > limit)
            throw new ContentError("内容大小与清单不一致。");
          chunks.push(value);
          onProgress?.(received);
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      }
      const bytes = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return bytes;
    } catch (error) {
      // 主动取消由调用方处理，网络与超时错误在公共请求层统一转为可读提示。
      if (signal?.aborted) throw signal.reason;
      if (controller.signal.aborted)
        throw new ContentError(
          "连接社区内容服务超时，请稍后重试。已下载的内容仍可使用。",
        );
      if (error instanceof TypeError)
        throw new ContentError(
          "无法连接社区内容服务，请检查地址和网络。已下载的内容仍可使用。",
        );
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    }
  }
  private async json(path: string, signal?: AbortSignal): Promise<unknown> {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await this.bytes(path, 512 * 1024, signal),
      ),
    );
  }
  async discovery(signal?: AbortSignal, previous?: DiscoverySnapshot) {
    const version = discoveryVersion(await this.json("/catalog.json", signal));
    if (previous?.version === version) return previous;
    const bytes = await this.bytes(
      `/discovery/${version}.json`,
      512 * 1024,
      signal,
    );
    return decodeDiscoverySnapshot(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      version,
    );
  }
  async skills(signal?: AbortSignal) {
    return parseSkills(await this.json("/catalog.json", signal));
  }
  async downloadSkill(entry: RemoteSkill, signal?: AbortSignal) {
    const bytes = await this.bytes(
      `/tools/${encodeURIComponent(entry.id)}/${entry.latest_version}.json`,
      256 * 1024,
      signal,
    );
    return decodeSkill(bytes, entry);
  }
  async catalog(signal?: AbortSignal) {
    return parseCatalog(await this.json("/catalog.json", signal));
  }
  async update(
    course: RemoteCourse,
    currentVersion: string | null,
    signal?: AbortSignal,
  ) {
    const manifest = parseManifest(
      await this.json(
        `/courses/${encodeURIComponent(course.id)}/${course.latest_version}/manifest.json`,
        signal,
      ),
    );
    return courseUpdate(course, currentVersion, manifest);
  }
  async download(
    manifest: ReleaseManifest,
    signal?: AbortSignal,
    progress?: (received: number) => void,
  ) {
    const bytes = await this.bytes(
      `/courses/${encodeURIComponent(manifest.course.id)}/${manifest.version}/content.zip`,
      Math.min(manifest.size_bytes, MAX_PACKAGE_BYTES),
      signal,
      progress,
    );
    if (bytes.length !== manifest.size_bytes)
      throw new ContentError("下载未完成，原有内容未被替换。");
    return bytes;
  }
}

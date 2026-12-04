import { ContentError } from "../content/contracts";
import { parseDiscovery, type DiscoveryCatalog } from "./catalog";

export interface DiscoverySnapshot {
  version: string;
  payload: string;
  catalog: DiscoveryCatalog;
}

/** 网络响应和公开缓存共用校验，版本与原始发布内容始终配对。 */
export async function decodeDiscoverySnapshot(
  payload: string,
  version: string,
): Promise<DiscoverySnapshot> {
  const hash = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  if (hash !== version)
    throw new ContentError("发现目录校验失败，未替换原有内容。");
  return { version, payload, catalog: parseDiscovery(JSON.parse(payload)) };
}

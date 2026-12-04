import { useCallback, useEffect, useRef, useState } from "react";
import { contentApiBase, useContentServiceUrl } from "../content/settings";
import { localRequest } from "../storage/local-client";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { operations } from "../operations/store";

export type FavoriteKind = "discovery" | "material" | "skill" | "local";
export interface FavoriteIdentity {
  source: string;
  kind: FavoriteKind;
  resourceId: string;
}
interface Snapshot {
  storeId: string;
  entries: FavoriteIdentity[];
}
export interface FavoriteControl {
  selected: boolean;
  busy: boolean;
  onToggle: () => void;
}
export const favoriteKey = (entry: FavoriteIdentity) =>
  JSON.stringify([entry.source, entry.kind, entry.resourceId]);

/** 只合并服务已确认的条目，避免同时收藏不同内容时互相覆盖。 */
export function applyFavorite(
  snapshot: Snapshot,
  entry: FavoriteIdentity,
  saved: boolean,
): Snapshot {
  const key = favoriteKey(entry);
  const entries = snapshot.entries.filter((e) => favoriteKey(e) !== key);
  if (saved) entries.push(entry);
  return { ...snapshot, entries };
}

export function useDiscoveryFavorites() {
  const source = contentApiBase(useContentServiceUrl());
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const current = useRef<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(new Set<string>());
  const writes = useRef(new Set<string>());
  const sequence = useRef(0);
  const update = useCallback((value: Snapshot) => {
    current.current = value;
    setSnapshot(value);
  }, []);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const response = await localRequest("/discovery-favorites");
      const value = (await response.json()) as Snapshot;
      if (request === sequence.current) {
        update(value);
        setError("");
      }
    } catch (failure) {
      if (request === sequence.current)
        setError(
          failure instanceof Error ? failure.message : "无法读取收藏，请重试。",
        );
      throw failure;
    }
  }, [update]);
  useRefreshResource("discoveryFavorites", refresh);
  useEffect(() => {
    void refresh().catch(() => {});
    const version = sequence;
    return () => {
      version.current++;
    };
  }, [refresh]);
  const keys = new Set(snapshot?.entries.map(favoriteKey));
  const identity = (
    kind: FavoriteKind,
    resourceId: string,
  ): FavoriteIdentity => ({
    source: kind === "local" ? "" : source,
    kind,
    resourceId,
  });
  const has = (kind: FavoriteKind, id: string) =>
    keys.has(favoriteKey(identity(kind, id)));
  async function toggle(entry: FavoriteIdentity) {
    const key = favoriteKey(entry);
    const before = current.current;
    if (!before || writes.current.has(key)) return;
    const saved = !before.entries.some((e) => favoriteKey(e) === key);
    writes.current.add(key);
    setPending(new Set(writes.current));
    sequence.current++;
    setError("");
    try {
      await operations.run(
        {
          key: `discovery:favorite:${key}`,
          label: saved ? "收藏内容" : "取消收藏",
        },
        async () => {
          const response = await localRequest("/discovery-favorites", {
            method: "PUT",
            body: JSON.stringify({ ...entry, saved, storeId: before.storeId }),
          });
          const result = (await response.json()) as {
            storeId: string;
            entry: FavoriteIdentity;
            saved: boolean;
          };
          sequence.current++;
          const latest = current.current;
          if (!latest || latest.storeId !== result.storeId)
            throw new Error("用户数据目录已变化，请重新读取收藏。");
          update(applyFavorite(latest, result.entry, result.saved));
        },
      );
    } catch (failure) {
      // 写入结果不确定时重新读取本机状态，保留错误供用户判断是否重试。
      await refresh().catch(() => {});
      setError(
        failure instanceof Error ? failure.message : "收藏未能保存，请重试。",
      );
    } finally {
      writes.current.delete(key);
      setPending(new Set(writes.current));
    }
  }
  function control(kind: FavoriteKind, id: string): FavoriteControl {
    const entry = identity(kind, id);
    return {
      selected: has(kind, id),
      busy: !snapshot || pending.has(favoriteKey(entry)),
      onToggle: () => {
        void toggle(entry);
      },
    };
  }
  return { has, control, error, refresh };
}
export type DiscoveryFavorites = ReturnType<typeof useDiscoveryFavorites>;

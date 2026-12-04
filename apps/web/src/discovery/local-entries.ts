import { useCallback, useEffect, useRef, useState } from "react";
import { isStaleData } from "../refresh/errors";
import { localRequest } from "../storage/local-client";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { operations } from "../operations/store";
import type { DiscoveryResource } from "./catalog";

export const localCategories = {
  competitions: "竞赛",
  courses: "课程",
  "ai-tools": "skills",
  research: "科研",
} as const;
export type LocalCategory = keyof typeof localCategories;
export interface LocalFields {
  category: LocalCategory;
  title: string;
  url: string;
  publisher: string;
  description: string;
  tags: string[];
  registrationDeadline: string | null;
  startsAt: string | null;
  endsAt: string | null;
}
export interface LocalEntry extends LocalFields {
  schemaVersion: 1;
  id: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}
interface Snapshot {
  storeId: string;
  entries: LocalEntry[];
}
export function resourceForLocal(entry: LocalEntry): DiscoveryResource {
  return {
    id: entry.id,
    categories: [entry.category],
    title: entry.title,
    publisher: entry.publisher,
    description: entry.description,
    tags: entry.tags,
    url: entry.url,
    kind:
      entry.category === "competitions"
        ? "competition"
        : entry.category === "courses"
          ? "course"
          : entry.category === "ai-tools"
            ? "skill"
            : "website",
    schedule:
      entry.registrationDeadline || entry.startsAt || entry.endsAt
        ? {
            edition: "",
            registration_deadline: entry.registrationDeadline,
            starts_at: entry.startsAt,
            ends_at: entry.endsAt,
          }
        : null,
  };
}

/** 本机服务是自建内容的唯一来源；未确认的写入不提前显示成功。 */
export function useLocalDiscovery() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const current = useRef<Snapshot | null>(null);
  const sequence = useRef(0);
  const update = useCallback((value: Snapshot) => {
    current.current = value;
    setSnapshot(value);
  }, []);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const response = await localRequest("/discovery");
      const value = (await response.json()) as Snapshot;
      if (request === sequence.current) {
        update(value);
        setError("");
      }
    } catch (failure) {
      if (request === sequence.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "无法读取本地内容，请重试。",
        );
      throw failure;
    }
  }, [update]);
  useRefreshResource("discovery", refresh);
  useEffect(() => {
    void refresh().catch(() => {});
    const pending = sequence;
    return () => {
      pending.current++;
    };
  }, [refresh]);
  async function save(
    id: string,
    value: LocalFields | null,
    expectedRevision: number,
    storeId: string,
  ) {
    return operations.run(
      {
        key: `discovery:local:${id}`,
        label: value ? "保存发现内容" : "删除发现内容",
      },
      async () => {
        const response = await localRequest(
          `/discovery/${encodeURIComponent(id)}`,
          {
            method: "PUT",
            body: JSON.stringify({ value, expectedRevision, storeId }),
          },
        ).catch((failure) => {
          if (isStaleData(failure)) void refresh().catch(() => {});
          throw failure;
        });
        const saved = (await response.json()) as {
          storeId: string;
          entry: LocalEntry | null;
        };
        const latest = current.current;
        if (!latest || latest.storeId !== saved.storeId)
          throw new Error("用户数据目录已变化，请关闭表单并重新读取。");
        sequence.current++;
        const known = latest.entries.find((e) => e.id === id);
        if (
          known &&
          known.revision > (saved.entry?.revision ?? expectedRevision)
        )
          return;
        const entries = latest.entries.filter((e) => e.id !== id);
        if (saved.entry) entries.push(saved.entry);
        entries.sort(
          (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id),
        );
        update({ storeId: saved.storeId, entries });
        setError("");
      },
    );
  }
  return { snapshot, error, refresh, save };
}
export type LocalDiscovery = ReturnType<typeof useLocalDiscovery>;

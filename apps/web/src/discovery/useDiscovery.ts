import { useEffect, useState, useCallback, useRef } from "react";
import { ContentApi } from "../content/api";
import { contentApiBase, useContentServiceUrl } from "../content/settings";
import { discoveryFailureMessage, type DiscoveryCatalog } from "./catalog";
import { decodeDiscoverySnapshot, type DiscoverySnapshot } from "./snapshot";
import { logError } from "../logger";
import { operations } from "../operations/store";

/** 公开缓存按来源保存原始快照；进入页面或手动刷新时才检查版本。 */
export function useDiscovery() {
  const base = contentApiBase(useContentServiceUrl());
  const [state, setState] = useState<{
    base: string;
    catalog: DiscoveryCatalog | null;
    loading: boolean;
    error: string;
  }>({ base, catalog: null, loading: true, error: "" });
  const snapshot = useRef<{ base: string; value: DiscoverySnapshot } | null>(
    null,
  );
  const request = useRef<{
    base: string;
    controller: AbortController;
    task: Promise<void>;
  } | null>(null);
  const refresh = useCallback(() => {
    if (
      request.current?.base === base &&
      !request.current.controller.signal.aborted
    )
      return request.current.task;
    request.current?.controller.abort();
    const controller = new AbortController();
    const startedAt = Date.now();
    setState((previous) => ({
      base,
      catalog: previous.base === base ? previous.catalog : null,
      loading: true,
      error: "",
    }));
    const task = (async () => {
      const key = `${base}/discovery-cache.json`;
      let previous =
        snapshot.current?.base === base ? snapshot.current.value : undefined;
      if (!previous) {
        try {
          const cached = await caches
            .open("solvemate-discovery-v2")
            .then((cache) => cache.match(key));
          if (cached) {
            previous = await decodeDiscoverySnapshot(
              await cached.text(),
              cached.headers.get("X-Discovery-Version") ?? "",
            );
            if (controller.signal.aborted) return;
            snapshot.current = { base, value: previous };
            setState({
              base,
              catalog: previous.catalog,
              loading: true,
              error: "",
            });
          }
        } catch (failure) {
          logError("Discovery cache read failed.", failure);
        }
      }
      if (controller.signal.aborted) return;
      try {
        const next = await new ContentApi(base).discovery(
          controller.signal,
          previous,
        );
        if (controller.signal.aborted) return;
        snapshot.current = { base, value: next };
        setState({ base, catalog: next.catalog, loading: false, error: "" });
        if (next === previous) return;
        try {
          const cache = await caches.open("solvemate-discovery-v2");
          if (controller.signal.aborted) return;
          await cache.put(
            key,
            new Response(next.payload, {
              headers: {
                "Content-Type": "application/json",
                "X-Discovery-Version": next.version,
              },
            }),
          );
        } catch (failure) {
          logError("Discovery cache write failed.", failure);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        logError("Discovery refresh failed.", failure);
        operations.recordDiagnosticFailure(
          { key: `discovery:${base}`, label: "更新发现内容" },
          startedAt,
          failure instanceof Error
            ? failure
            : new Error("Discovery refresh failed."),
        );
        setState((previous) => ({
          ...previous,
          loading: false,
          error: discoveryFailureMessage(failure),
        }));
      }
    })().finally(() => {
      if (request.current?.controller === controller) request.current = null;
    });
    request.current = { base, controller, task };
    return task;
  }, [base]);
  useEffect(() => {
    void refresh();
    return () => request.current?.controller.abort();
  }, [refresh]);
  return {
    ...(state.base === base
      ? state
      : { catalog: null, loading: true, error: "" }),
    refresh,
  };
}

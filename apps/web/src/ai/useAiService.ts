import { useCallback, useEffect, useRef, useState } from "react";
import type { AppData } from "@solvemate/contracts";
import {
  localAi,
  LocalAiError,
  type AiSettings,
  type AiTurn,
} from "./local-api";
import { latestAiSettings, shouldApplyTurn } from "./state";
import { useRefreshResource } from "../refresh/useDataRefresh";

type Update = (change: (data: AppData) => AppData) => void;

export function useAiService(
  update: Update,
  syncExecution: (turn: AiTurn) => Promise<void>,
) {
  const [settings, setSettingsState] = useState<AiSettings | null>(null);
  const [error, setError] = useState("");
  const [connectionErrors, setConnectionErrors] = useState<
    Record<string, string>
  >({});
  const streams = useRef(new Map<string, AbortController>());
  const [turns, setTurns] = useState<Record<string, AiTurn>>({});
  const updateRef = useRef(update);
  const syncRef = useRef(syncExecution);
  useEffect(() => {
    updateRef.current = update;
    syncRef.current = syncExecution;
  }, [update, syncExecution]);
  const checkpointRequests = useRef(new Map<string, Promise<void>>());
  const polling = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const mounted = useRef(true);
  const restoreRequests = useRef(new Map<string, Promise<void>>());
  const settingsValue = useRef<AiSettings | null>(null);
  const settingsGeneration = useRef(0);
  const settingsRead = useRef<Promise<AiSettings | null> | null>(null);

  const setSettings = useCallback((next: AiSettings) => {
    const accepted = latestAiSettings(settingsValue.current, next);
    settingsGeneration.current++;
    settingsRead.current = null;
    settingsValue.current = accepted;
    setSettingsState(accepted);
    setError("");
    return accepted;
  }, []);

  const refreshOrThrow = useCallback(() => {
    const generation = ++settingsGeneration.current;
    const task = localAi.settings().then(
      (next): AiSettings | null | Promise<AiSettings | null> => {
        if (!mounted.current) return null;
        // 以最新发起的读取或已保存的配置为准，忽略迟到响应。
        if (generation !== settingsGeneration.current)
          return settingsRead.current ?? settingsValue.current;
        return setSettings(next);
      },
      (failure: unknown): AiSettings | null | Promise<AiSettings | null> => {
        if (!mounted.current) return null;
        if (generation !== settingsGeneration.current)
          return settingsRead.current ?? settingsValue.current;
        settingsRead.current = null;
        setError(
          failure instanceof Error ? failure.message : "读取连接设置失败。",
        );
        throw failure;
      },
    );
    settingsRead.current = task;
    return task;
  }, [setSettings]);

  const refresh = useCallback(
    () => refreshOrThrow().catch(() => null),
    [refreshOrThrow],
  );

  const accept = useCallback((turn: AiTurn) => {
    if (!mounted.current) return;
    const checkpoint = `${turn.id}:${turn.status === "running" ? "start" : turn.revision}`;
    const requests = checkpointRequests.current;
    if (!requests.has(checkpoint)) {
      requests.set(
        checkpoint,
        syncRef.current(turn).catch((failure: unknown) => {
          requests.delete(checkpoint);
          setConnectionErrors((previous) => ({
            ...previous,
            [turn.id]:
              failure instanceof Error
                ? failure.message
                : "读取对话保存结果失败，请重试。",
          }));
        }),
      );
    }
    setTurns((previous) => {
      const existing = previous[turn.id];
      if (!shouldApplyTurn(existing, turn)) return previous;
      return { ...previous, [turn.id]: turn };
    });
    return requests.get(checkpoint);
  }, []);

  const watch = useCallback(
    function watch(id: string) {
      if (polling.current.has(id) || !mounted.current) return;
      let streaming = true;
      let failures = 0;
      const received = (turn: AiTurn) => {
        accept(turn);
        // 生成结束后更新连接状态，恢复历史时无需为每条结果重新查询。
        if (turn.status !== "running") void refresh();
        failures = 0;
        if (mounted.current)
          setConnectionErrors((previous) => ({ ...previous, [id]: "" }));
      };
      const tick = async () => {
        const controller = new AbortController();
        streams.current.set(id, controller);
        try {
          if (streaming) {
            try {
              await localAi.stream(id, received, controller.signal);
              polling.current.delete(id);
              return;
            } catch (failure) {
              if (!mounted.current || controller.signal.aborted) return;
              if (
                failure instanceof LocalAiError &&
                [
                  "http_404",
                  "http_405",
                  "http_501",
                  "stream_unsupported",
                ].includes(failure.code)
              )
                streaming = false;
              else
                setConnectionErrors((previous) => ({
                  ...previous,
                  [id]: "实时回复连接中断，正在重新连接。",
                }));
            }
          }
          // 断线后先读取已有执行；旧版服务不支持 SSE 时继续轮询，不能重新提交问题。
          const turn = await localAi.turn(id);
          received(turn);
          if (turn.status !== "running") {
            polling.current.delete(id);
            return;
          }
        } catch (failure) {
          if (!mounted.current) return;
          if (failure instanceof LocalAiError && failure.code === "http_404") {
            updateRef.current((data) => ({
              ...data,
              conversations: data.conversations.map((conversation) => ({
                ...conversation,
                turns: conversation.turns?.map((turn) =>
                  turn.id === id && turn.status === "running"
                    ? {
                        ...turn,
                        status: "interrupted" as const,
                        submissionStatus: "rejected" as const,
                        completedAt: Date.now(),
                        error: "本机服务未保存此请求，可以重试回复。",
                      }
                    : turn,
                ),
              })),
            }));
            polling.current.delete(id);
            return;
          }
          failures += 1;
          setConnectionErrors((previous) => ({
            ...previous,
            [id]:
              failure instanceof Error ? failure.message : "读取 AI 回复失败。",
          }));
        } finally {
          if (streams.current.get(id) === controller)
            streams.current.delete(id);
          controller.abort();
        }
        if (failures >= 6) {
          polling.current.delete(id);
          setConnectionErrors((previous) => ({
            ...previous,
            [id]: "暂时无法读取生成状态，自动重连已停止。请重新查询这次请求。",
          }));
          return;
        }
        if (mounted.current)
          polling.current.set(
            id,
            setTimeout(
              () => void tick(),
              Math.min(1000 * 2 ** Math.min(failures, 3), 8000),
            ),
          );
      };
      polling.current.set(
        id,
        setTimeout(() => void tick(), 0),
      );
    },
    [accept, refresh],
  );

  useRefreshResource("ai", refreshOrThrow);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timers = polling.current;
    const subscriptions = streams.current;
    return () => {
      mounted.current = false;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const controller of subscriptions.values()) controller.abort();
      subscriptions.clear();
    };
  }, [refresh]);

  const restore = useCallback(
    (conversationId: string, pendingIds: string[] = [], recheck = false) => {
      const existing = restoreRequests.current.get(conversationId);
      if (existing) return existing;
      const promise = localAi
        .history(conversationId, recheck ? pendingIds[0] : undefined)
        .then(async (items) => {
          for (const turn of items) {
            if (turn.status === "running") watch(turn.id);
            await accept(turn);
          }
          for (const id of pendingIds)
            if (!items.some((turn) => turn.id === id)) watch(id);
        })
        .catch(() => {
          // 离线查看历史时保留记录，未结束请求继续按原编号读取，不能重新提交。
          for (const id of pendingIds) watch(id);
        })
        .finally(() => {
          restoreRequests.current.delete(conversationId);
        });
      restoreRequests.current.set(conversationId, promise);
      return promise;
    },
    [accept, watch],
  );

  async function cancel(id: string) {
    try {
      accept(await localAi.cancel(id));
      watch(id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "停止请求失败。");
    }
  }

  async function decide(id: string, permissionId: string, optionId: string) {
    try {
      await localAi.decide(id, permissionId, optionId);
      accept(await localAi.turn(id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "权限确认失败。");
    }
  }

  return {
    follow: watch,
    settings,
    setSettings,
    error,
    turns,
    connectionErrors,
    refresh,
    refreshOrThrow,
    restore,
    cancel,
    decide,
  };
}
export type AiService = ReturnType<typeof useAiService>;

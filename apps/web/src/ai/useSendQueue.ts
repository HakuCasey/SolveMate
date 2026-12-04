import { useCallback, useEffect, useRef, useState } from "react";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { logError } from "../logger";
import type {
  ReadingReference,
  ConversationDraft,
  TurnInput,
  ChatFile,
} from "@solvemate/contracts";
import type { ServicePlan } from "./service-selection";
import { localRequest } from "../storage/local-client";
import { dataEqual } from "../refresh/merge";
import type {
  RecordChange,
  RecordWriteOptions,
} from "../storage/application-records";

export interface QueuedQuestion {
  id: string;
  revision: number;
  submitted: number;
  text: string;
  imageIds?: string[];
  files?: ChatFile[];
  references: ReadingReference[];
  readingContext: ReadingReference | null;
  delivery?: "steering" | "unconfirmed";
}

interface QueueState {
  items: QueuedQuestion[];
  paused: boolean;
  canSteer?: boolean;
  serviceChange?: ServicePlan & { turnId: string };
}
type QueueResponse = QueueState & { changes?: RecordChange[] };
const empty: QueueState = { items: [], paused: false };
type Action = "remove" | "send";

export function useSendQueue(
  conversationId: string | null,
  running: boolean,
  restore: (conversationId: string, turnIds?: string[]) => Promise<void>,
  adoptRecords: (changes: RecordChange[]) => void,
  onServiceChange: (plan: ServicePlan, resume: () => Promise<unknown>) => void,
) {
  const [readError, setReadError] = useState<{ id: string; message: string }>();
  const current = useRef({
    conversationId,
    version: 0,
    mutating: false,
    snapshot: empty,
  });
  if (current.current.conversationId !== conversationId)
    current.current = {
      conversationId,
      version: 0,
      mutating: false,
      snapshot: empty,
    };
  const [, render] = useState(0);
  const request = useCallback(
    async (
      path = "",
      method = "GET",
      body?: unknown,
    ): Promise<QueueResponse> => {
      const target = current.current;
      if (!target.conversationId) throw new Error("请先打开对话。");
      const mutation = method !== "GET";
      if (target.mutating) {
        if (!mutation) return target.snapshot;
        throw new Error("待发送消息正在更新，请稍后重试。");
      }
      const version = ++target.version;
      target.mutating = mutation;
      try {
        const result = (await (
          await localRequest(
            `/send-queue/${encodeURIComponent(target.conversationId)}${path}`,
            {
              method,
              ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            },
          )
        ).json()) as QueueResponse;
        if (current.current === target && target.version === version) {
          setReadError(undefined);
          const departed = target.snapshot.items.some(
            ({ id }) => !result.items.some((item) => item.id === id),
          );
          const snapshot = {
            items: result.items,
            paused: result.paused,
            canSteer: result.canSteer,
            serviceChange: result.serviceChange,
          };
          if (!dataEqual(target.snapshot, snapshot)) {
            target.snapshot = snapshot;
            render((epoch) => epoch + 1);
          }
          if (departed) void restore(target.conversationId);
        }
        const attemptsSend =
          path === "/resume" ||
          (body !== null &&
            typeof body === "object" &&
            "action" in body &&
            body.action === "send");
        if (current.current === target && attemptsSend && result.serviceChange)
          onServiceChange(result.serviceChange, () => {
            if (current.current !== target)
              return Promise.reject(
                new Error("对话已切换，请返回原对话后继续发送。"),
              );
            return request(path, method, body);
          });
        return result;
      } catch (failure) {
        if (
          !mutation &&
          current.current === target &&
          target.version === version
        ) {
          setReadError({
            id: target.conversationId,
            message:
              failure instanceof Error
                ? failure.message
                : "待发送消息未能读取。",
          });
          logError("Failed to read queued messages.", failure);
        }
        throw failure;
      } finally {
        if (mutation) target.mutating = false;
      }
    },
    [restore, onServiceChange],
  );
  const hasItems = current.current.snapshot.items.length > 0;
  useRefreshResource("sendQueue", async () => {
    if (current.current.conversationId) await request();
  });
  useEffect(() => {
    if (!conversationId) return;
    const refresh = () => void request().catch(() => undefined);
    refresh();
    if (!running && !hasItems) return;
    const timer = setInterval(refresh, 700);
    return () => clearInterval(timer);
  }, [conversationId, request, running, hasItems]);
  return {
    ...current.current.snapshot,
    error: readError?.id === conversationId ? readError.message : "",
    refresh: () => request(),
    async take(item: QueuedQuestion, expectedDraft: ConversationDraft) {
      const result = await request(`/${encodeURIComponent(item.id)}`, "PUT", {
        revision: item.revision,
        action: "take",
        expectedDraft,
      });
      if (result.changes) adoptRecords(result.changes);
      return result.changes ?? [];
    },
    async enqueue(
      turn: TurnInput,
      consumeDraft?: RecordWriteOptions["consumeDraft"],
    ) {
      const result = await request("", "POST", { turn, consumeDraft });
      if (!result.items.some(({ id }) => id === turn.id))
        void restore(turn.conversationId, [turn.id]);
      return result.changes ?? [];
    },
    edit: (item: QueuedQuestion, action: Action) =>
      request(`/${encodeURIComponent(item.id)}`, "PUT", {
        revision: item.revision,
        action,
      }),
    async steer(item: QueuedQuestion) {
      const result = await request(`/${encodeURIComponent(item.id)}`, "PUT", {
        revision: item.revision,
        action: "steer",
      });
      if (result.changes) adoptRecords(result.changes);
    },
    reorder: (expected: string[], ordered: string[]) =>
      request("/order", "PUT", { expected, ordered }),
    resume: () => request("/resume", "POST", {}),
  };
}

export type SendQueue = ReturnType<typeof useSendQueue>;

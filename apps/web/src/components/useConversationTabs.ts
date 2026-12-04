import { hasRetiredQuestion } from "../data/retire-question-library";
import { migrateResearchOwner } from "../data/migrate-app-records";
import { useCallback, useEffect, useRef, useState } from "react";
import { assertMetadata, conversationMetadata } from "@solvemate/contracts";
import type { Conversation, ConversationDraft } from "@solvemate/contracts";
import {
  emptyConversationDraft,
  isConversationDraft,
} from "../state/conversation-drafts";

export type ConversationScope =
  | "conversations"
  | "pdf"
  | "notes"
  | "research"
  | `robot:${string}`
  | `skill:${string}`;
export interface ConversationTabs {
  ids: string[];
  activeId: string | null;
}
type Workspaces = Partial<Record<ConversationScope, ConversationTabs>>;
export const emptyConversationTabs: ConversationTabs = {
  ids: [],
  activeId: null,
};
const storageKey = "solvemate:conversation-tabs:v1";
const pendingKey = "solvemate:pending-conversation-tabs:v1";
type PendingTab = { conversation: Conversation; draft: ConversationDraft };
type PendingTabs = Record<string, PendingTab>;

export function openConversationTab(
  tabs: ConversationTabs,
  id: string,
  activate = true,
): ConversationTabs {
  const present = tabs.ids.includes(id);
  const activeId = activate || !tabs.activeId ? id : tabs.activeId;
  if (present && tabs.activeId === activeId) return tabs;
  return { ids: present ? tabs.ids : [...tabs.ids, id], activeId };
}

export function closeConversationTab(
  tabs: ConversationTabs,
  id: string,
): ConversationTabs {
  const index = tabs.ids.indexOf(id);
  if (index < 0) return tabs;
  const ids = tabs.ids.filter((item) => item !== id);
  return {
    ids,
    activeId:
      tabs.activeId === id
        ? (ids[index] ?? ids[index - 1] ?? null)
        : tabs.activeId,
  };
}

export function availableConversationTabs(
  tabs: ConversationTabs,
  records: Conversation[],
  pending: PendingTabs,
) {
  const byId = new Map(records.map((item) => [item.id, item]));
  const items = tabs.ids.flatMap((id) => {
    const item = byId.get(id) ?? pending[id]?.conversation;
    return item && item.status !== "deleted" ? [item] : [];
  });
  const available = new Map(items.map((item) => [item.id, item]));
  if (!tabs.activeId) return { items, active: undefined };
  const selected = available.get(tabs.activeId);
  if (selected) return { items, active: selected };
  const index = tabs.ids.indexOf(tabs.activeId);
  const right = tabs.ids.slice(index + 1).find((id) => available.has(id));
  const left = tabs.ids.slice(0, index).findLast((id) => available.has(id));
  const active = available.get(right ?? left ?? "");
  return { items, active };
}

function loadPendingTabs(): PendingTabs {
  try {
    const value: unknown = JSON.parse(
      sessionStorage.getItem(pendingKey) ?? "{}",
    );
    if (!value || typeof value !== "object") return {};
    const tabs: PendingTabs = {};
    for (const [id, raw] of Object.entries(value)) {
      const tab = raw as PendingTab;
      if (
        !tab ||
        tab.conversation?.id !== id ||
        !isConversationDraft(tab.draft) ||
        hasRetiredQuestion(tab.conversation)
      )
        continue;
      try {
        tab.conversation = migrateResearchOwner(
          tab.conversation,
        ) as unknown as Conversation;
        assertMetadata(
          "ConversationMetadata",
          conversationMetadata(tab.conversation),
        );
        if (
          Array.isArray(tab.conversation.messages) &&
          Array.isArray(tab.conversation.turns)
        )
          tabs[id] = tab;
      } catch {
        // 损坏的临时页签不影响已保存对话。
      }
    }
    return tabs;
  } catch {
    return {};
  }
}

function loadTabs(checkpointId: string | null): Workspaces {
  try {
    const value: unknown = JSON.parse(
      sessionStorage.getItem(storageKey) ?? "null",
    );
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const entries: [string, ConversationTabs][] = [];
      for (const [key, raw] of Object.entries(value)) {
        if (key.startsWith("question:")) continue;
        if (!raw || typeof raw !== "object" || !Array.isArray(raw.ids))
          continue;
        const ids = [
          ...new Set<string>(
            raw.ids.filter(
              (id: unknown): id is string => typeof id === "string" && !!id,
            ),
          ),
        ];
        const activeId =
          typeof raw.activeId === "string" && ids.includes(raw.activeId)
            ? raw.activeId
            : (ids[0] ?? null);
        const scope =
          key.startsWith("robot:") ||
          (key.startsWith("skill:") && key.endsWith(":skill-authoring"))
            ? "robot:workspace"
            : key;
        const existing = entries.find(([name]) => name === scope);
        if (existing)
          existing[1].ids = [...new Set([...existing[1].ids, ...ids])];
        else entries.push([scope, { ids, activeId }]);
      }
      return Object.fromEntries(entries);
    }
  } catch {
    // 浏览器不提供会话存储时，页签仍可在当前页面操作。
  }
  return checkpointId
    ? {
        conversations: openConversationTab(emptyConversationTabs, checkpointId),
      }
    : {};
}

/** 每个窗口保存打开的编号与顺序。历史记录、草稿和生成任务仍由各自模块持有。 */
export function useConversationTabs(checkpointId: string | null) {
  const [state, setState] = useState<Workspaces>(() => loadTabs(checkpointId));
  const tabs = useRef(state);
  const [pending, setPending] = useState(loadPendingTabs);
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      /* 会话存储不可用时保留内存状态。 */
    }
  }, [state]);
  useEffect(() => {
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify(pending));
    } catch {
      // 会话存储不可用时，本窗口仍可发送或关闭并保存。
    }
  }, [pending]);

  const open = useCallback(
    (scope: ConversationScope, id: string, expected?: ConversationTabs) => {
      const current = tabs.current[scope] ?? emptyConversationTabs;
      const next = openConversationTab(
        current,
        id,
        !expected || expected === current,
      );
      if (next === current) return;
      tabs.current = { ...tabs.current, [scope]: next };
      setState(tabs.current);
    },
    [],
  );

  function close(
    scope: ConversationScope,
    id: string,
    visibleIds: string[],
    activeId: string | null,
  ) {
    const current = tabs.current[scope] ?? emptyConversationTabs;
    // 保存期间用户可能已切到另一个页签，关闭时使用窗口的最新选择。
    const visible =
      current === (state[scope] ?? emptyConversationTabs)
        ? { ids: visibleIds, activeId }
        : current;
    const next = closeConversationTab(visible, id);
    if (next !== visible) {
      tabs.current = { ...tabs.current, [scope]: next };
      setState(tabs.current);
    }
    return {
      activeId: next.activeId,
      closedActive: next !== visible && visible.activeId === id,
    };
  }

  function drop(id: string) {
    tabs.current = Object.fromEntries(
      Object.entries(tabs.current).flatMap(([scope, workspace]) =>
        workspace ? [[scope, closeConversationTab(workspace, id)]] : [],
      ),
    );
    setState(tabs.current);
  }

  function begin(scope: ConversationScope, conversation: Conversation) {
    setPending((previous) => ({
      ...previous,
      [conversation.id]: { conversation, draft: emptyConversationDraft },
    }));
    open(scope, conversation.id);
  }

  function edit(
    id: string,
    change:
      Partial<PendingTab> | ((tab: PendingTab) => Partial<PendingTab> | null),
  ) {
    setPending((previous) => {
      const tab = previous[id];
      if (!tab) return previous;
      const updated = typeof change === "function" ? change(tab) : change;
      return updated ? { ...previous, [id]: { ...tab, ...updated } } : previous;
    });
  }

  function finish(id: string) {
    setPending((previous) => {
      if (!previous[id]) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  return { state, pending, begin, edit, finish, open, close, drop };
}

import { useLayoutEffect, useSyncExternalStore } from "react";
import type { Conversation } from "@solvemate/contracts";
import type { ConversationTabs } from "../components/useConversationTabs";
import { windowAccess } from "./window-access";

interface Workspace {
  conversationTabs: Partial<Record<string, ConversationTabs>>;
  conversations?: Conversation[];
  openedNotes: { id: string }[];
  robotId?: string;
  pickerRobotId?: string;
  robotScope: string;
  skillId: string | null;
  writingSkills: { id: string }[];
}

// 使用页签集合而非当前焦点，关闭一个入口不会释放同窗口其他入口还在用的对象。
export function useWindowAccess(
  storeId: string,
  refresh: () => Promise<void>,
  workspace: Workspace,
) {
  useSyncExternalStore(windowAccess.subscribe, windowAccess.snapshot);
  useLayoutEffect(() => {
    if (storeId) return windowAccess.start(storeId, refresh);
  }, [storeId, refresh]);
  const {
    conversationTabs,
    conversations,
    openedNotes,
    robotId,
    pickerRobotId,
    robotScope,
    skillId,
    writingSkills,
  } = workspace;
  useLayoutEffect(() => {
    if (!storeId) return;
    const items: Parameters<typeof windowAccess.update>[0] = [];
    const tabs = new Set(
      ["conversations", "notes", "pdf", "research", robotScope].flatMap(
        (scope) => conversationTabs[scope]?.ids ?? [],
      ),
    );
    for (const { id, status } of conversations ?? [])
      if (status !== "deleted" && tabs.has(id))
        items.push({ kind: "conversations", id });
    for (const { id } of openedNotes) items.push({ kind: "notes", id });
    for (const id of [robotId, pickerRobotId])
      if (id) items.push({ kind: "robots", id });
    if (skillId) items.push({ kind: "skills", id: skillId });
    for (const { id } of writingSkills) items.push({ kind: "skills", id });
    windowAccess.update(items);
  }, [
    storeId,
    refresh,
    conversationTabs,
    conversations,
    openedNotes,
    robotId,
    pickerRobotId,
    robotScope,
    skillId,
    writingSkills,
  ]);
  return windowAccess;
}

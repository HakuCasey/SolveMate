import { useRef, useState } from "react";
import type { AppData, SkillDraft } from "@solvemate/contracts";
import { createSkillDraft, writeSkillDraft } from "./state";
import {
  canTrySkill,
  getSkillDraft,
  skillWorkspaceItems,
  type SkillText,
} from "./skill-dialogue";

export function useSkillWorkspace(
  data: AppData | null,
  update: (change: (previous: AppData) => AppData) => void,
  waitForWrites: () => Promise<void>,
) {
  const [requestedId, setId] = useState<string | null>(null);
  const [writing, setWriting] = useState<{ id: string }[]>([]);
  const pending = useRef<{
    id: string;
    draft: SkillDraft;
    timer: number;
  } | null>(null);
  const [local, setLocal] = useState<{ id: string; draft: SkillDraft } | null>(
    null,
  );
  const items = data
    ? skillWorkspaceItems(data).map((item) =>
        local?.id === item.id
          ? { ...item, title: local.draft.title.trim() || item.title }
          : item,
      )
    : [];
  const selected = items.find(({ id }) => id === requestedId) ?? items[0];
  const id = selected?.id ?? null;
  const draft =
    id && local?.id === id
      ? local.draft
      : data && id
        ? getSkillDraft(data, id)
        : undefined;
  const saved = selected?.skill;
  const dirty = !!(id && (local?.id === id || data?.skillDrafts?.[id]));
  const canEdit = !!draft && saved?.source !== "official";
  const canTry = !!draft && canTrySkill(draft);

  function flush() {
    const entry = pending.current;
    if (!entry) return;
    pending.current = null;
    window.clearTimeout(entry.timer);
    update((previous) =>
      getSkillDraft(previous, entry.id)
        ? writeSkillDraft(previous, entry.id, entry.draft)
        : previous,
    );
    // 切换技能时，失焦刚提交的草稿可能还没到达本机服务。
    setWriting((current) => [...current, entry]);
    void waitForWrites().then(() =>
      setWriting((current) => current.filter((item) => item !== entry)),
    );
    setLocal(null);
  }

  function select(id: string | null) {
    flush();
    setId(id);
  }

  function create(originalId?: string) {
    flush();
    const nextId = crypto.randomUUID();
    update((previous) => createSkillDraft(previous, nextId, originalId));
    select(nextId);
  }

  function edit(patch: Partial<SkillText>) {
    if (!id || !draft || !canEdit) return;
    const next = { id, draft: { ...draft, ...patch } };
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { ...next, timer: window.setTimeout(flush, 400) };
    setLocal(next);
  }

  return {
    items,
    id,
    draft,
    dirty,
    saved,
    canEdit,
    canTry,
    select,
    create,
    edit,
    flush,
    pendingInput: !!local,
    writing,
  };
}
export type SkillWorkspace = ReturnType<typeof useSkillWorkspace>;

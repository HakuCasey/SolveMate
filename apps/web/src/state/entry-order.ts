import { DataRequestError } from "../refresh/errors";

export type EntryMove = {
  id: string;
  targetId: string;
  edge: "before" | "after";
};

/** 按编号排列指定条目，其他条目保留原位置。 */
export function orderEntries<T extends { id: string }>(
  items: T[],
  ids: readonly string[],
): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered = ids.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
  const selected = new Set(ids);
  let index = 0;
  return items.map((item) => (selected.has(item.id) ? ordered[index++] : item));
}

export function moveEntries<T extends { id: string }>(
  items: T[],
  move: EntryMove,
  scope = items,
): T[] {
  const ids = scope.map(({ id }) => id);
  if (!ids.includes(move.id) || !ids.includes(move.targetId))
    throw new DataRequestError(
      "列表中的条目已变化，请按最新顺序重新拖动。",
      "revision_conflict",
      409,
    );
  if (move.id === move.targetId) return items;
  const ordered = ids.filter((id) => id !== move.id);
  const target = ordered.indexOf(move.targetId);
  ordered.splice(target + Number(move.edge === "after"), 0, move.id);
  return ids.every((id, index) => id === ordered[index])
    ? items
    : orderEntries(items, ordered);
}

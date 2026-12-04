import type { AppData, Conversation, TurnInput } from "@solvemate/contracts";
import { dataEqual } from "../refresh/merge";

type ObjectValue = Record<string, unknown>;
type Identified = { id: string };
export interface RecordEntry {
  position: number;
  value: unknown;
}
export interface RecordChange {
  kind: string;
  owner: string;
  id: string;
  before: RecordEntry | null;
  after: RecordEntry | null;
  placement?: "first";
}
export interface RecordWriteOptions {
  turn?: TurnInput;
  draftWriteId?: string;
  consumeDraft?: {
    key: string;
    text: string;
    referenceIds: string[];
    imageIds?: string[];
    fileIds?: string[];
    supersededWriteId?: string;
  };
}

const lists = {
  robots: ["robots"],
  subjects: ["subjects"],
  notebooks: ["noteLibrary", "notebooks"],
  notes: ["noteLibrary", "notes"],
  noteTags: ["noteLibrary", "customTags"],
  skills: ["questionResearch", "skills"],
  conversations: ["conversations"],
} as const;
const maps = {
  drafts: ["drafts"],
  skillDrafts: ["skillDrafts"],
  positions: ["readingProgress", "positions"],
  documents: ["readingProgress", "documents"],
} as const;
const paths: Record<string, readonly string[]> = { ...lists, ...maps };

function at(value: ObjectValue, path: readonly string[]): unknown {
  return path.length === 1
    ? value[path[0]]
    : (value[path[0]] as ObjectValue | undefined)?.[path[1]];
}

function set(value: ObjectValue, path: readonly string[], content: unknown) {
  if (path.length === 2) {
    value[path[0]] = { ...(value[path[0]] as ObjectValue), [path[1]]: content };
  } else if (content === undefined) delete value[path[0]];
  else value[path[0]] = content;
}

function header(conversation: Conversation) {
  return Object.fromEntries(
    Object.entries(conversation).filter(
      ([key]) => key !== "messages" && key !== "turns",
    ),
  );
}

function listChanges<T extends Identified>(
  kind: string,
  owner: string,
  before: T[] = [],
  after: T[] = [],
  map: (item: T) => unknown = (item) => item,
): RecordChange[] {
  if (before === after) return [];
  const previous = new Map(
    before.map((item, position) => [item.id, { item, position }]),
  );
  const next = new Map(
    after.map((item, position) => [item.id, { item, position }]),
  );
  const existing = before.filter(({ id }) => next.has(id)).map(({ id }) => id);
  const nextExisting = after
    .filter(({ id }) => previous.has(id))
    .map(({ id }) => id);
  const firstExisting = after.findIndex(({ id }) => previous.has(id));
  const lastExisting = after.findLastIndex(({ id }) => previous.has(id));
  const changes: RecordChange[] = [];
  for (const [id, left] of previous) {
    const right = next.get(id);
    if (left.item === right?.item) continue;
    const oldValue = map(left.item);
    const value = right ? map(right.item) : undefined;
    if (right && dataEqual(oldValue, value)) continue;
    changes.push({
      kind,
      owner,
      id,
      before: { position: left.position, value: oldValue },
      after: right ? { position: right.position, value } : null,
    });
  }
  // 前置条目倒序提交，每次插在首项前；尾部新增按原顺序追加。
  const insertions = after.filter(({ id }) => !previous.has(id));
  const first = insertions
    .filter(({ id }) => next.get(id)!.position < firstExisting)
    .reverse();
  const last = insertions.filter(
    ({ id }) => next.get(id)!.position >= firstExisting,
  );
  for (const item of [...first, ...last]) {
    const position = next.get(item.id)!.position;
    changes.push({
      kind,
      owner,
      id: item.id,
      before: null,
      after: { position, value: map(item) },
      ...(position < firstExisting ? { placement: "first" as const } : {}),
    });
  }
  if (
    !dataEqual(existing, nextExisting) ||
    last.some(({ id }) => next.get(id)!.position < lastExisting)
  ) {
    changes.push({
      kind: "order",
      owner,
      id: kind,
      before: { position: 0, value: existing },
      after: { position: 0, value: after.map(({ id }) => id) },
    });
  }
  return changes;
}

function objectChanges(kind: string, before: ObjectValue, after: ObjectValue) {
  if (before === after) return [];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(
    (id): RecordChange[] => {
      const left = before[id];
      const right = after[id];
      if (dataEqual(left, right)) return [];
      return [
        {
          kind,
          owner: "",
          id,
          before: left === undefined ? null : { position: 0, value: left },
          after: right === undefined ? null : { position: 0, value: right },
        },
      ];
    },
  );
}

function otherRecords(data: AppData): ObjectValue {
  const value: ObjectValue = { ...data };
  for (const [kind, path] of Object.entries(paths))
    if (at(value, path) !== undefined)
      set(value, path, Object.hasOwn(lists, kind) ? [] : {});
  return value;
}

export function recordChanges(before: AppData, after: AppData) {
  const changes = objectChanges(
    "root",
    otherRecords(before),
    otherRecords(after),
  );
  for (const [kind, path] of Object.entries(paths)) {
    const left = at(before as unknown as ObjectValue, path);
    const right = at(after as unknown as ObjectValue, path);
    if (left === right) continue;
    if (kind === "conversations") {
      changes.push(
        ...listChanges(
          kind,
          "",
          before.conversations,
          after.conversations,
          header,
        ),
      );
      const previous = new Map(
        before.conversations.map((item) => [item.id, item]),
      );
      for (const item of after.conversations) {
        const old = previous.get(item.id);
        previous.delete(item.id);
        if (old === item) continue;
        changes.push(
          ...listChanges("messages", item.id, old?.messages, item.messages),
          ...listChanges("turns", item.id, old?.turns, item.turns),
        );
      }
      for (const old of previous.values())
        changes.push(
          ...listChanges("messages", old.id, old.messages),
          ...listChanges("turns", old.id, old.turns),
        );
    } else if (Object.hasOwn(lists, kind)) {
      changes.push(
        ...listChanges(kind, "", left as Identified[], right as Identified[]),
      );
    } else {
      changes.push(
        ...objectChanges(
          kind,
          (left ?? {}) as ObjectValue,
          (right ?? {}) as ObjectValue,
        ),
      );
    }
  }
  return changes;
}

function applyList(
  items: Identified[],
  changes: RecordChange[],
  order?: RecordChange,
) {
  const values = new Map(
    items.map((value, position) => [value.id, { position, value }]),
  );
  for (const { id, after } of changes) {
    if (after)
      values.set(id, {
        position: values.get(id)?.position ?? after.position,
        value: after.value as Identified,
      });
    else values.delete(id);
  }
  if (order?.after) {
    const ids = order.after.value as string[];
    const positioned = ids.flatMap((id) => {
      const item = values.get(id);
      if (!item) return [];
      values.delete(id);
      return [item.value];
    });
    return [
      ...positioned,
      ...Array.from(values.values(), ({ value }) => value),
    ];
  }
  return [...values.values()]
    .sort((a, b) => a.position - b.position)
    .map(({ value }) => value);
}

/** 用已提交的条目更新工作区，保存较早的快照不能覆盖另一条请求提交的结果。 */
export function applyRecords(data: AppData, changes: RecordChange[]): AppData {
  if (!changes.length) return data;
  const current = data as unknown as ObjectValue;
  const next = { ...current };
  const groups = new Map<string, RecordChange[]>();
  for (const change of changes) {
    const items = groups.get(change.kind);
    if (items) items.push(change);
    else groups.set(change.kind, [change]);
  }
  for (const change of groups.get("root") ?? []) {
    set(next, [change.id], change.after?.value);
    // 根记录只描述集合的存在，内容由对应条目维护。
    for (const path of Object.values(paths)) {
      if (
        path[0] !== change.id ||
        !change.after ||
        at(next, path) === undefined
      )
        continue;
      const existing = at(current, path);
      if (existing !== undefined) set(next, path, existing);
    }
  }
  const orders = new Map(
    (groups.get("order") ?? []).map((entry) => [
      JSON.stringify([entry.id, entry.owner]),
      entry,
    ]),
  );
  const orderFor = (kind: string, owner = "") =>
    orders.get(JSON.stringify([kind, owner]));
  const conversationOrder = (groups.get("order") ?? []).some(({ id }) =>
    ["conversations", "messages", "turns"].includes(id),
  );
  for (const [kind, path] of Object.entries(paths)) {
    const delta = groups.get(kind);
    const order = orderFor(kind);
    if (kind === "conversations") {
      const messages = groups.get("messages") ?? [];
      const turns = groups.get("turns") ?? [];
      if (!delta && !conversationOrder && !messages.length && !turns.length)
        continue;
      const originals = new Map(
        data.conversations.map((item) => [item.id, item]),
      );
      const headers =
        delta || order
          ? applyList(data.conversations, delta ?? [], order)
          : data.conversations;
      set(
        next,
        path,
        headers.map((value) => {
          const original = originals.get(value.id);
          const changedMessages = messages.filter(
            (change) => change.owner === value.id,
          );
          const changedTurns = turns.filter(
            (change) => change.owner === value.id,
          );
          const messageOrder = orderFor("messages", value.id);
          const turnOrder = orderFor("turns", value.id);
          if (
            original === value &&
            !changedMessages.length &&
            !changedTurns.length &&
            !messageOrder &&
            !turnOrder
          )
            return original;
          return {
            ...value,
            messages:
              changedMessages.length || messageOrder
                ? applyList(
                    original?.messages ?? [],
                    changedMessages,
                    messageOrder,
                  )
                : (original?.messages ?? []),
            turns:
              changedTurns.length || turnOrder
                ? applyList(original?.turns ?? [], changedTurns, turnOrder)
                : (original?.turns ?? []),
          };
        }),
      );
    } else if ((delta || order) && Object.hasOwn(lists, kind)) {
      if (at(next, path) !== undefined)
        set(
          next,
          path,
          applyList(
            (at(current, path) ?? []) as Identified[],
            delta ?? [],
            order,
          ),
        );
    } else if (delta && at(next, path) !== undefined) {
      const values = { ...((at(current, path) ?? {}) as ObjectValue) };
      for (const { id, after } of delta) {
        if (after) values[id] = after.value;
        else delete values[id];
      }
      set(next, path, values);
    }
  }
  return next as unknown as AppData;
}

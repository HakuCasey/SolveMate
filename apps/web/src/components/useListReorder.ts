import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { EntryMove } from "../state/entry-order";

const rowSelector = "[data-reorder-id]";
const rowsIn = (group: HTMLElement) =>
  Array.from(group.querySelectorAll<HTMLElement>(`:scope > ${rowSelector}`));

type Drag = {
  id: string;
  group: HTMLElement;
  scroll: HTMLElement;
  pointerId: number;
  start: number;
  horizontal: boolean;
  x: number;
  y: number;
  moved: boolean;
};

function targetAt({ id, group, horizontal, x, y }: Drag): EntryMove | null {
  if (!group.contains(document.elementFromPoint(x, y))) return null;
  const position = horizontal ? x : y;
  const rows = rowsIn(group);
  const row =
    rows.find((item) => {
      const rect = item.getBoundingClientRect();
      return (horizontal ? rect.right : rect.bottom) >= position;
    }) ?? rows.at(-1);
  if (!row || row.dataset.reorderId === id) return null;
  const anchor = row.querySelector(":scope > [data-reorder-anchor]") ?? row;
  const rect = anchor.getBoundingClientRect();
  const midpoint = horizontal
    ? rect.left + rect.width / 2
    : rect.top + rect.height / 2;
  const edge = position < midpoint ? "before" : "after";
  const adjacent =
    edge === "before" ? row.previousElementSibling : row.nextElementSibling;
  if (adjacent?.getAttribute("data-reorder-id") === id) return null;
  return {
    id,
    targetId: row.dataset.reorderId!,
    edge,
  };
}

/** 拖动期间只显示位置，松开后提交一次。窄栏横排时沿水平方向移动。 */
export function useListReorder(
  onReorder: (scope: string, move: EntryMove) => Promise<void>,
) {
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ scope: string; message: string }>();
  const [preview, setPreview] = useState<{
    scope: string;
    id: string;
    horizontal: boolean;
    drop: EntryMove | null;
  }>();

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function clearDrag() {
    drag.current = null;
    cancelAnimationFrame(frame.current);
    setPreview(undefined);
  }

  function previewDrag() {
    const active = drag.current;
    if (!active?.group.isConnected) {
      clearDrag();
      return;
    }
    const { x, y, scroll, horizontal } = active;
    const rect = scroll.getBoundingClientRect();
    const zone = Math.min(32, (horizontal ? rect.width : rect.height) / 4);
    // 指针停在列表边缘时也能滚动到下一批条目。
    if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) {
      if (horizontal) {
        if (x < rect.left + zone) scroll.scrollLeft -= 8;
        if (x > rect.right - zone) scroll.scrollLeft += 8;
      } else {
        if (y < rect.top + zone) scroll.scrollTop -= 8;
        if (y > rect.bottom - zone) scroll.scrollTop += 8;
      }
    }
    const drop = targetAt(active);
    const scope = active.group.dataset.reorderScope ?? "";
    setPreview((current) =>
      current?.id === active.id &&
      current.scope === scope &&
      current.drop?.targetId === drop?.targetId &&
      current.drop?.edge === drop?.edge
        ? current
        : { scope, id: active.id, drop, horizontal },
    );
    frame.current = requestAnimationFrame(previewDrag);
  }

  async function save(group: HTMLElement, move: EntryMove) {
    if (pending.current) return;
    const scope = group.dataset.reorderScope ?? "";
    pending.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await onReorder(scope, move);
    } catch (failure) {
      setError({
        scope,
        message:
          failure instanceof Error ? failure.message : "顺序未保存，请重试。",
      });
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || pending.current) return;
    const handle = event.currentTarget;
    const row = handle.closest<HTMLElement>(rowSelector);
    const group = row?.parentElement;
    const scroll = group?.closest<HTMLElement>("[data-reorder-scroll]");
    if (!row || !group || !scroll) return;
    event.stopPropagation();
    const { pointerId, clientX: x, clientY: y } = event;
    const horizontal =
      group.hasAttribute("data-reorder-adaptive") &&
      getComputedStyle(group).display === "flex";
    drag.current = {
      id: row.dataset.reorderId!,
      group,
      scroll,
      pointerId,
      start: horizontal ? x : y,
      horizontal,
      x,
      y,
      moved: false,
    };
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(pointerId);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.x = event.clientX;
    active.y = event.clientY;
    const position = active.horizontal ? active.x : active.y;
    if (active.moved || Math.abs(position - active.start) < 4) return;
    active.moved = true;
    previewDrag();
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    clearDrag();
    const drop = active.moved
      ? targetAt({ ...active, x: event.clientX, y: event.clientY })
      : null;
    if (drop) void save(active.group, drop);
  }

  function cancel(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointerId === event.pointerId) clearDrag();
  }

  function keyboard(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && drag.current) {
      event.preventDefault();
      clearDrag();
      return;
    }
    if (
      !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)
    )
      return;
    event.preventDefault();
    const row = event.currentTarget.closest<HTMLElement>(rowSelector);
    const group = row?.parentElement;
    if (!row || !group) return;
    const rows = rowsIn(group);
    const up = event.key === "ArrowUp" || event.key === "ArrowLeft";
    const next = rows[rows.indexOf(row) + (up ? -1 : 1)];
    if (next)
      void save(group, {
        id: row.dataset.reorderId!,
        targetId: next.dataset.reorderId!,
        edge: up ? "before" : "after",
      });
  }

  return {
    error,
    rowProps: (id: string, scope = "") => ({
      "data-reorder-id": id,
      "data-dragging":
        preview?.scope === scope && preview.id === id ? true : undefined,
      "data-drop-edge":
        preview?.scope === scope && preview.drop?.targetId === id
          ? preview.drop.edge
          : undefined,
      "data-drop-horizontal":
        preview?.scope === scope &&
        preview.drop?.targetId === id &&
        preview.horizontal
          ? true
          : undefined,
    }),
    handleProps: {
      "aria-disabled": saving || undefined,
      "aria-keyshortcuts": "ArrowUp ArrowDown ArrowLeft ArrowRight",
      onPointerDown: start,
      onPointerMove: move,
      onPointerUp: finish,
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onKeyDown: keyboard,
    },
  };
}

export type ListReorder = ReturnType<typeof useListReorder>;

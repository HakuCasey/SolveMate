import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import type { EntryMove } from "../state/entry-order";
import styles from "./ReorderGrip.module.css";

const rowSelector = "[data-reorder-id]";
const rowsIn = (group: HTMLElement) =>
  Array.from(group.querySelectorAll<HTMLElement>(`:scope > ${rowSelector}`));
const anchorSelector =
  ":scope > [data-reorder-anchor], :scope > details > [data-reorder-anchor]";

type ListTransfer = {
  accepts: (scope: string, id: string, destinationId: string) => boolean;
  move: (scope: string, id: string, destinationId: string) => Promise<void>;
};
type TransferMove = { id: string; destinationId: string };

type Drag = {
  id: string;
  row: HTMLElement;
  handle: HTMLElement;
  group: HTMLElement;
  scroll: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  horizontal: boolean;
  x: number;
  y: number;
  overlay?: { element: HTMLElement; offsetX: number; offsetY: number };
};

function liftRow(drag: Drag): NonNullable<Drag["overlay"]> {
  const { row, startX, startY } = drag;
  const bounds = row.getBoundingClientRect();
  const anchor = row.querySelector(anchorSelector);
  const clone = row.cloneNode(true) as HTMLElement;
  const cloneAnchor = clone.querySelector(anchorSelector);
  // 展开的题目集只预览标题行，题目留在原列表的布局里。
  if (cloneAnchor?.parentElement instanceof HTMLDetailsElement) {
    cloneAnchor.parentElement.replaceChildren(cloneAnchor);
  }
  clone.removeAttribute("data-reorder-id");
  clone.removeAttribute("id");
  for (const child of clone.querySelectorAll("[id]"))
    child.removeAttribute("id");

  const element = document.createElement("div");
  element.className = styles.preview;
  element.dataset.reorderPreview = "";
  element.inert = true;
  element.setAttribute("aria-hidden", "true");
  element.style.width = `${bounds.width}px`;
  element.style.height = `${
    anchor?.getBoundingClientRect().height ?? bounds.height
  }px`;
  element.append(clone);
  document.body.append(element);
  return {
    element,
    offsetX: startX - bounds.left,
    offsetY: startY - bounds.top,
  };
}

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
  const anchor = row.querySelector(anchorSelector) ?? row;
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
  transfer?: ListTransfer,
) {
  const owner = useId();
  const transferRef = useRef(transfer);
  transferRef.current = transfer;
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  const pending = useRef(false);
  const suppressClick = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ scope: string; message: string }>();
  const [preview, setPreview] = useState<{
    scope: string;
    id: string;
    horizontal: boolean;
    drop: EntryMove | null;
    destination?: string;
  }>();

  function destinationAt(active: Drag) {
    const element = document
      .elementFromPoint(active.x, active.y)
      ?.closest<HTMLElement>("[data-move-owner]");
    if (element?.dataset.moveOwner !== owner) return;
    const id = element.dataset.moveDestination!;
    if (
      transferRef.current?.accepts(
        active.group.dataset.reorderScope ?? "",
        active.id,
        id,
      )
    )
      return { id };
  }

  const releaseDrag = useCallback(() => {
    const active = drag.current;
    drag.current = null;
    cancelAnimationFrame(frame.current);
    active?.overlay?.element.remove();
    if (active?.handle.hasPointerCapture(active.pointerId))
      active.handle.releasePointerCapture(active.pointerId);
  }, []);

  const clearDrag = useCallback(() => {
    releaseDrag();
    setPreview(undefined);
  }, [releaseDrag]);

  useEffect(() => {
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      clearDrag();
    }
    // 先于弹窗处理 Escape，只结束正在进行的拖动。
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", clearDrag);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", clearDrag);
      releaseDrag();
    };
  }, [clearDrag, releaseDrag]);

  function previewDrag() {
    const active = drag.current;
    if (
      !active?.overlay ||
      active.row.parentElement !== active.group ||
      !active.group.isConnected
    ) {
      clearDrag();
      return;
    }
    const { x, y, overlay } = active;
    const destination = destinationAt(active);
    // 分类之间的空隙也属于可滚动区域，滚动不依赖某一条是否接受移动。
    const destinationList = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-move-list]");
    const scroll =
      destinationList?.dataset.moveList === owner
        ? destinationList
        : active.scroll;
    const horizontal =
      scroll === active.scroll
        ? active.horizontal
        : scroll.hasAttribute("data-reorder-adaptive") &&
          getComputedStyle(scroll).display === "flex";
    overlay.element.style.transform = `translate3d(${x - overlay.offsetX}px, ${y - overlay.offsetY}px, 0)`;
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
    const drop = destination ? null : targetAt(active);
    const scope = active.group.dataset.reorderScope ?? "";
    setPreview((current) =>
      current?.id === active.id &&
      current.scope === scope &&
      current.destination === destination?.id &&
      current.drop?.targetId === drop?.targetId &&
      current.drop?.edge === drop?.edge
        ? current
        : {
            scope,
            id: active.id,
            drop,
            horizontal: active.horizontal,
            destination: destination?.id,
          },
    );
    frame.current = requestAnimationFrame(previewDrag);
  }

  async function save(group: HTMLElement, move: EntryMove | TransferMove) {
    if (pending.current) return;
    const scope = group.dataset.reorderScope ?? "";
    pending.current = true;
    setSaving(true);
    setError(undefined);
    try {
      if ("destinationId" in move)
        await transferRef.current?.move(scope, move.id, move.destinationId);
      else await onReorder(scope, move);
    } catch (failure) {
      setError({
        scope,
        message:
          failure instanceof Error ? failure.message : "移动未保存，请重试。",
      });
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function start(event: PointerEvent<HTMLElement>) {
    suppressClick.current = false;
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      pending.current ||
      drag.current
    )
      return;
    const row = event.currentTarget.closest<HTMLElement>(rowSelector);
    const target = event.target instanceof Element ? event.target : null;
    const control = target?.closest<HTMLElement>(
      "button, a, input, textarea, select, [contenteditable=true]",
    );
    // 条目的主按钮可以拖动；菜单、引用等独立操作保持原来的点击行为。
    if (
      !event.currentTarget.hasAttribute("data-reorder-handle") &&
      control &&
      !control.hasAttribute("data-reorder-anchor")
    )
      return;
    const handle = control ?? event.currentTarget;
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
      row,
      handle,
      group,
      scroll,
      pointerId,
      startX: x,
      startY: y,
      horizontal,
      x,
      y,
    };
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(pointerId);
  }

  function move(event: PointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.x = event.clientX;
    active.y = event.clientY;
    const distance = Math.hypot(
      active.x - active.startX,
      active.y - active.startY,
    );
    if (active.overlay || distance < 4) return;
    event.preventDefault();
    suppressClick.current = true;
    active.overlay = liftRow(active);
    previewDrag();
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.x = event.clientX;
    active.y = event.clientY;
    const destination =
      active.overlay && active.row.parentElement === active.group
        ? destinationAt(active)
        : undefined;
    const drop =
      active.overlay && active.row.parentElement === active.group
        ? targetAt({ ...active, x: event.clientX, y: event.clientY })
        : null;
    clearDrag();
    if (destination)
      void save(active.group, { id: active.id, destinationId: destination.id });
    else if (drop) void save(active.group, drop);
  }

  function cancel(event: PointerEvent<HTMLElement>) {
    if (drag.current?.pointerId === event.pointerId) clearDrag();
  }

  function keyboard(event: KeyboardEvent<HTMLElement>) {
    if (
      drag.current ||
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
    destinationListProps: { "data-move-list": owner },
    destinationProps: (id: string) => ({
      "data-move-owner": owner,
      "data-move-destination": id,
      "data-move-active": preview?.destination === id ? true : undefined,
    }),
    rowProps: (id: string, scope = "", draggable = false) => ({
      ...(draggable
        ? {
            "data-row-draggable": true,
            onPointerDown: start,
            onPointerMove: move,
            onPointerUp: finish,
            onPointerCancel: cancel,
            onLostPointerCapture: cancel,
            onClickCapture: (event: MouseEvent<HTMLElement>) => {
              if (!suppressClick.current) return;
              suppressClick.current = false;
              event.preventDefault();
              event.stopPropagation();
            },
            onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
              if (
                event.target instanceof HTMLElement &&
                event.target.hasAttribute("data-reorder-anchor")
              )
                keyboard(event);
            },
          }
        : {}),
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
      title: transfer
        ? "拖动调整顺序，或移到左侧分类；方向键调整顺序"
        : "拖动调整顺序，也可用方向键",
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

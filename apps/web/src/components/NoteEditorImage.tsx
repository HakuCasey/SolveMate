import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ResizeHandle, resizeLengthClampStatic } from "@platejs/resizable";
import { GripVertical } from "lucide-react";
import { ElementApi, type TElement } from "platejs";
import {
  PlateElement,
  useEditorReadOnly,
  useEditorRef,
  useFocused,
  useSelected,
  type PlateElementProps,
} from "platejs/react";
import { NoteImage } from "./NoteImage";
import { restoreNoteFocus } from "./note-editor-focus";
import { moveNoteImage, type NoteImageDrop } from "./note-editor-images";
import { noteImagePresentation, noteImageWithWidth } from "./note-images";
import styles from "./NoteReader.module.css";

function imageDropDirection(
  event: PointerEvent<HTMLElement>,
  target: HTMLElement,
): NoteImageDrop {
  const box = target.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  if (x > 0.25 && x < 0.75) {
    if (y < 0.25) return "above";
    if (y > 0.75) return "below";
  }
  return x < 0.5 ? "left" : "right";
}

export function NoteEditorImage(props: PlateElementProps) {
  const editor = useEditorRef();
  const readOnly = useEditorReadOnly();
  const focused = useFocused();
  const selected = useSelected();
  const frame = useRef<HTMLSpanElement>(null);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    preview?: HTMLElement;
  } | null>(null);
  useEffect(
    () => () => drag.current?.preview?.removeAttribute("data-drop"),
    [],
  );
  const [dragWidth, setDragWidth] = useState<number>();
  const { url, caption, title } = props.element as TElement & {
    url: string;
    caption?: { text: string }[];
    title?: string;
  };
  const alt = caption?.map(({ text }) => text).join("");
  const width = dragWidth ?? noteImagePresentation(url).width;
  const image = (
    <NoteImage source={url} alt={alt} title={title} width={width} />
  );

  function clampWidth(value: number) {
    const max = frame.current?.closest("p")?.clientWidth || value;
    return Math.round(
      resizeLengthClampStatic(value, { min: Math.min(32, max), max }),
    );
  }

  function saveWidth(value: number) {
    editor.tf.setNodes(
      { url: noteImageWithWidth(url, value) },
      { at: props.element },
    );
  }

  function targetAt(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (
      !active ||
      active.id !== event.pointerId ||
      Math.hypot(event.clientX - active.x, event.clientY - active.y) < 4
    )
      return;
    const target = event.currentTarget.ownerDocument
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-note-image-frame]");
    if (
      !target ||
      target === frame.current ||
      !editor.api.toDOMNode(editor)?.contains(target)
    )
      return;
    return target;
  }

  function stopDrag(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const target = commit ? targetAt(event) : undefined;
    active.preview?.removeAttribute("data-drop");
    drag.current = null;
    const container = target?.closest("[data-note-image]");
    const node = container && editor.api.toSlateNode(container);
    if (target && ElementApi.isElement(node)) {
      moveNoteImage(
        editor,
        props.element,
        node,
        imageDropDirection(event, target),
      );
      requestAnimationFrame(() => restoreNoteFocus(editor));
    }
  }

  return (
    <PlateElement
      {...props}
      as="span"
      attributes={{ ...props.attributes, "data-note-image": "" }}
    >
      {readOnly ? (
        <span contentEditable={false}>{image}</span>
      ) : (
        <span
          ref={frame}
          contentEditable={false}
          className={styles.imageFrame}
          style={{ width }}
          data-selected={focused && selected}
          data-note-image-frame=""
        >
          <button
            type="button"
            className={styles.editImage}
            aria-label={alt ? `选中图片：${alt}` : "选中图片"}
            aria-pressed={focused && selected}
            onMouseDown={(event) => {
              if (event.button === 0) event.preventDefault();
            }}
            onClick={(event) => {
              event.stopPropagation();
              const path = editor.api.findPath(props.element);
              if (path) editor.tf.focus({ at: path });
            }}
          >
            {image}
          </button>
          <button
            type="button"
            className={styles.moveImage}
            aria-label="拖动图片"
            title="拖动图片"
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              event.preventDefault();
              event.stopPropagation();
              drag.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const active = drag.current;
              if (!active || active.id !== event.pointerId) return;
              const target = targetAt(event);
              if (active.preview !== target)
                active.preview?.removeAttribute("data-drop");
              active.preview = target;
              if (target)
                target.dataset.drop = imageDropDirection(event, target);
            }}
            onPointerUp={(event) => stopDrag(event, true)}
            onPointerCancel={(event) => stopDrag(event, false)}
            onLostPointerCapture={(event) => stopDrag(event, false)}
          >
            <GripVertical aria-hidden="true" />
          </button>
          <ResizeHandle
            asChild
            options={{
              direction: "right",
              onMouseDown: (event) => event.preventDefault(),
              onResize: ({ initialSize, delta, finished }) => {
                const next = clampWidth(initialSize + delta);
                if (finished) {
                  if (next !== initialSize) saveWidth(next);
                  setDragWidth(undefined);
                } else setDragWidth(next);
              },
            }}
          >
            <button
              type="button"
              aria-label="调整图片大小"
              aria-keyshortcuts="ArrowLeft ArrowRight"
              title="拖动调整图片大小"
              className={styles.resizeImage}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                  return;
                const current = frame.current?.offsetWidth;
                if (!current) return;
                event.preventDefault();
                event.stopPropagation();
                const next = clampWidth(
                  current + (event.key === "ArrowRight" ? 16 : -16),
                );
                if (next !== current) saveWidth(next);
              }}
            />
          </ResizeHandle>
        </span>
      )}
      {props.children}
    </PlateElement>
  );
}

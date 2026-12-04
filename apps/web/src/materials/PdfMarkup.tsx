import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { Highlighter, MessageSquare, Underline } from "lucide-react";
import { usePage, usePageList } from "@embedpdf/react/runtime";
import { useSelection } from "@embedpdf/react/selection";
import { useUnsavedForm } from "../refresh/drafts";
import { DataRequestError } from "../refresh/errors";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { materialApi } from "./api";
import { logError } from "../logger";
import {
  annotationColors,
  annotationLabel,
  type AnnotationContent,
  type AnnotationList,
  type AnnotationTarget,
  type PdfAnnotation,
} from "./pdf-annotations";
import styles from "./PdfMarkup.module.css";

type Draft = {
  id: string;
  revision: number;
  storeId: string;
  content: AnnotationContent;
};

export function usePdfMarkup({ materialId, contentVersion }: AnnotationTarget) {
  const [saved, setSaved] = useState<AnnotationList>();
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<PdfAnnotation | null>();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const reads = useRef<AbortController | null>(null);
  const target = { materialId, contentVersion };
  useUnsavedForm(
    `pdf-annotation:${materialId}:${contentVersion}`,
    !!draft || saving,
  );

  const reload = useCallback(async () => {
    reads.current?.abort();
    const read = new AbortController();
    reads.current = read;
    try {
      const result = await materialApi.annotations(
        { materialId, contentVersion },
        read.signal,
      );
      if (!read.signal.aborted) {
        setSaved(result);
        setLoadError("");
        return result;
      }
    } catch (failure) {
      if (!read.signal.aborted) {
        setLoadError(
          failure instanceof Error ? failure.message : "标注未能读取。",
        );
        logError("Failed to read PDF annotations.", failure);
        throw failure;
      }
    }
  }, [materialId, contentVersion]);

  useRefreshResource("annotations", async () => {
    if (!pending.current) await reload();
  });
  useEffect(() => {
    void reload().catch(() => undefined);
    return () => reads.current?.abort();
  }, [reload]);

  function close() {
    if (pending.current) return;
    setDraft(undefined);
    setConflict(undefined);
    setError("");
  }

  async function commit(next: Draft, remove = false) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    reads.current?.abort();
    const content = remove ? null : next.content;
    try {
      const storeId = next.storeId || (await reload())?.storeId;
      if (!storeId) throw new Error("未能读取标注，请重试。");
      const record = await materialApi.writeAnnotation(
        target,
        next.id,
        storeId,
        next.revision,
        content,
      );
      setSaved((previous) => {
        if (!previous || previous.storeId !== storeId) return previous;
        return {
          ...previous,
          items: [
            ...previous.items.filter((item) => item.id !== next.id),
            ...(record ? [record] : []),
          ],
        };
      });
      setDraft(undefined);
      setConflict(undefined);
    } catch (failure) {
      setDraft(next);
      setError(
        failure instanceof Error ? failure.message : "保存标注失败，请重试。",
      );
      if (
        failure instanceof DataRequestError &&
        failure.code === "revision_conflict"
      ) {
        const current = await reload().catch(() => undefined);
        if (current?.storeId === next.storeId)
          setConflict(
            current.items.find((item) => item.id === next.id) ?? null,
          );
      }
      if (
        failure instanceof DataRequestError &&
        failure.code === "store_changed"
      )
        void reload().catch(() => undefined);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function start(content: AnnotationContent) {
    if (pending.current || draft) return;
    const next = {
      id: crypto.randomUUID(),
      revision: 0,
      storeId: saved?.storeId ?? "",
      content,
    };
    setError("");
    setConflict(undefined);
    if (content.kind === "comment") setDraft(next);
    else void commit(next);
  }

  function edit(record: PdfAnnotation) {
    if (pending.current || !saved) return;
    const { id, revision, ...content } = record;
    setError("");
    setConflict(undefined);
    setDraft({ id, revision, storeId: saved.storeId, content });
  }

  const editor = draft && (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          className={styles.dialog}
          aria-describedby={undefined}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (saving) event.preventDefault();
          }}
        >
          <Dialog.Title>
            {draft.content.kind === "comment"
              ? "批注"
              : annotationLabel(draft.content)}
          </Dialog.Title>
          {draft.content.kind === "comment" && (
            <textarea
              aria-label="批注正文"
              rows={5}
              maxLength={10000}
              value={draft.content.text}
              disabled={saving}
              autoFocus
              onChange={(event) => {
                const content = draft.content;
                if (content.kind === "comment")
                  setDraft({
                    ...draft,
                    content: { ...content, text: event.target.value },
                  });
              }}
            />
          )}
          {draft.content.kind === "highlight" && (
            <div className={styles.colors} role="group" aria-label="高亮颜色">
              {Object.entries(annotationColors).map(([color, option]) => (
                <button
                  type="button"
                  key={color}
                  aria-label={option.label}
                  title={option.label}
                  aria-pressed={
                    draft.content.kind === "highlight" &&
                    draft.content.color === color
                  }
                  disabled={saving}
                  onClick={() => {
                    if (draft.content.kind === "highlight")
                      setDraft({
                        ...draft,
                        content: {
                          ...draft.content,
                          color: color as keyof typeof annotationColors,
                        },
                      });
                  }}
                >
                  <Highlighter
                    aria-hidden="true"
                    style={{ color: option.color }}
                  />
                </button>
              ))}
            </div>
          )}
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          {conflict && (
            <div className={styles.conflict}>
              <p>
                {conflict.kind === "comment"
                  ? `最新批注：${conflict.text}`
                  : `最新标注：${annotationLabel(conflict)}`}
              </p>
              <button
                type="button"
                onClick={() => {
                  setDraft({ ...draft, revision: conflict.revision });
                  setConflict(undefined);
                  setError("");
                }}
              >
                保留我的修改
              </button>
            </div>
          )}
          {conflict === null && <p>这条标注已删除。可以复制上面的内容。</p>}
          <div className={styles.actions}>
            {draft.revision > 0 && (
              <button
                type="button"
                className={styles.delete}
                disabled={saving || conflict !== undefined}
                onClick={() => void commit(draft, true)}
              >
                删除
              </button>
            )}
            <button type="button" disabled={saving} onClick={close}>
              取消
            </button>
            <button
              type="button"
              className={styles.primary}
              disabled={
                saving ||
                conflict !== undefined ||
                (draft.content.kind === "comment" && !draft.content.text.trim())
              }
              onClick={() => void commit(draft)}
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );

  return {
    items: saved?.items ?? [],
    start,
    edit,
    editor,
    loadError,
    reload,
    saving,
  };
}

export function PdfMarkupActions({
  onAdd,
  disabled,
}: {
  onAdd: (content: AnnotationContent) => void;
  disabled: boolean;
}) {
  const selection = useSelection();
  const pages = usePageList();
  function add(
    kind: AnnotationContent["kind"],
    color?: keyof typeof annotationColors,
  ) {
    const positions = selection
      .listSelectedPages()
      .map((page) => ({
        pageNumber:
          pages.findIndex(
            (item) => item.ref.objectNumber === page.objectNumber,
          ) + 1,
        quads: selection.listSegments(page).map((segment) => segment.quad),
      }))
      .sort((left, right) => left.pageNumber - right.pageNumber);
    if (
      !positions.length ||
      positions.some(
        (position) => !position.pageNumber || !position.quads.length,
      )
    )
      return;
    if (kind === "highlight" && color) onAdd({ kind, color, pages: positions });
    if (kind === "underline") onAdd({ kind, pages: positions });
    if (kind === "comment") onAdd({ kind, text: "", pages: positions });
    selection.clear();
  }
  return (
    <div className={styles.selectionTools} role="group" aria-label="PDF 标注">
      {Object.entries(annotationColors).map(([color, option]) => (
        <button
          key={color}
          type="button"
          disabled={disabled}
          aria-label={option.label}
          title={option.label}
          onClick={() =>
            add("highlight", color as keyof typeof annotationColors)
          }
        >
          <Highlighter aria-hidden="true" style={{ color: option.color }} />
        </button>
      ))}
      <button
        type="button"
        disabled={disabled}
        aria-label="添加下划线"
        title="添加下划线"
        onClick={() => add("underline")}
      >
        <Underline aria-hidden="true" />
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-label="添加批注"
        title="添加批注"
        onClick={() => add("comment")}
      >
        <MessageSquare aria-hidden="true" />
      </button>
    </div>
  );
}

export function PdfMarkupLayer({
  marks,
  onEdit,
}: {
  marks: PdfAnnotation[];
  onEdit: (record: PdfAnnotation) => void;
}) {
  const { pageIndex, transform } = usePage();
  const selection = useSelection();
  const pressed = useRef<{ id: string; x: number; y: number } | null>(null);
  return (
    <svg
      className={styles.layer}
      style={{ width: transform.contentWidth, height: transform.contentHeight }}
      aria-label="本页标注"
    >
      {marks.map((mark) => {
        const page = mark.pages.find(
          (item) => item.pageNumber === pageIndex + 1,
        );
        if (!page) return null;
        const label =
          mark.kind === "comment"
            ? `编辑批注：${mark.text}`
            : `编辑${annotationLabel(mark)}`;
        return (
          <g
            key={mark.id}
            role="button"
            tabIndex={0}
            aria-label={label}
            className={styles.mark}
            onPointerDown={(event) => {
              pressed.current = {
                id: mark.id,
                x: event.clientX,
                y: event.clientY,
              };
            }}
            onClick={(event) => {
              const start = pressed.current;
              pressed.current = null;
              if (
                event.detail &&
                (!start ||
                  start.id !== mark.id ||
                  Math.hypot(
                    event.clientX - start.x,
                    event.clientY - start.y,
                  ) >= 4)
              )
                return;
              selection.clear();
              onEdit(mark);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onEdit(mark);
              }
            }}
          >
            {page.quads.map((quad, index) => {
              const [tl, tr, br, bl] = [
                quad.upperLeft,
                quad.upperRight,
                quad.lowerRight,
                quad.lowerLeft,
              ].map((point) => transform.toPixels(point));
              const points = [tl, tr, br, bl]
                .map(({ x, y }) => `${x},${y}`)
                .join(" ");
              return mark.kind === "highlight" ? (
                <polygon
                  key={index}
                  points={points}
                  fill={annotationColors[mark.color].color}
                  fillOpacity={0.34}
                />
              ) : (
                <g key={index}>
                  <polygon points={points} fill="transparent" />
                  <line
                    x1={bl.x}
                    y1={bl.y}
                    x2={br.x}
                    y2={br.y}
                    stroke={mark.kind === "comment" ? "#6757c5" : "#444a61"}
                    strokeWidth={1.5}
                    strokeDasharray={
                      mark.kind === "comment" ? "3 2" : undefined
                    }
                  />
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

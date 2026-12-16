import {
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { SquarePen } from "lucide-react";
import {
  truncateNoteTitle,
  type Note,
  type NotePaper,
} from "@solvemate/contracts";
import { useReadingSelection } from "../reading/useReadingSelection";
import { noteReference } from "../reading/reference";
import { Markdown } from "./Markdown";
import { NoteDisplay } from "./NoteDisplay";
import { ReaderFooter } from "./ReaderFooter";
import { NoteFormatBar } from "./NoteFormatBar";
import type {
  NoteBodyFocus,
  NoteFormatCommand,
  NoteImageTarget,
} from "./NoteBodyEditor";
import { uploadNoteImages } from "./note-images";
import type { NoteMode } from "./note-format";
import type { NoteDraft, NoteDraftChange } from "./useNoteDraft";
import styles from "./NoteReader.module.css";

const NoteBodyEditor = lazy(() => import("./NoteBodyEditor"));

export function NoteReader({
  id,
  note,
  header,
  tags,
  referenceLinks,
  onEdit,
  readOnlyReason,
  positions,
  draft,
  paper,
  onPaper,
  onMode,
  onDraftChange,
  onCancel,
  onSave,
  onChooseNotebook,
}: {
  id: string;
  note?: Note;
  header: (actions?: ReactNode) => ReactNode;
  tags: string[];
  referenceLinks: ReactNode;
  onEdit: () => void;
  readOnlyReason: string;
  positions: Map<string, number>;
  draft?: NoteDraft;
  paper: NotePaper;
  onPaper: (paper: NotePaper) => void;
  onMode: (mode: NoteMode) => void;
  onDraftChange: (change: NoteDraftChange) => void;
  onCancel: () => void;
  onSave: () => void;
  onChooseNotebook?: () => void;
}) {
  const readOnly = !!readOnlyReason;
  const body = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const command = useRef<NoteFormatCommand | null>(null);
  const focusBody = useRef<NoteBodyFocus | null>(null);
  const imageTarget = useRef<NoteImageTarget | null>(null);
  const dropCaret = useRef<HTMLSpanElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInsertion = useRef<
    ReturnType<NoteImageTarget>["insert"] | undefined
  >(undefined);
  const imageUpload = useRef<AbortController | null>(null);
  const [insertingImage, setInsertingImage] = useState(false);
  const [imageError, setImageError] = useState("");
  const titleInput = useRef<HTMLInputElement>(null);
  const editing = !!draft;
  const creating = draft?.kind === "new";
  useLayoutEffect(() => {
    if (editing) return () => imageUpload.current?.abort();
  }, [editing]);
  useLayoutEffect(() => {
    if (creating) titleInput.current?.focus();
  }, [id, creating]);
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = positions.get(id) ?? 0;
  }, [id, positions]);
  const { overlay, ...selection } = useReadingSelection(
    body,
    id,
    !!note && !draft,
    ({ text }) => noteReference(note!, text),
    false,
  );

  async function insertImages(
    files: File[],
    insert = imageTarget.current?.().insert,
  ) {
    if (
      readOnly ||
      !files.length ||
      !draft ||
      draft.saving ||
      imageUpload.current ||
      !insert
    )
      return;

    const upload = new AbortController();
    imageUpload.current = upload;
    setImageError("");
    setInsertingImage(true);
    try {
      const images = await uploadNoteImages(files, upload.signal);
      if (!upload.signal.aborted) insert(images);
    } catch (failure) {
      if (!upload.signal.aborted) {
        setImageError(
          failure instanceof Error ? failure.message : "图片未能插入，请重试。",
        );
      }
    } finally {
      imageUpload.current = null;
      setInsertingImage(false);
    }
  }

  return (
    <section
      className={styles.note}
      aria-label="笔记阅读区"
      data-study-area="note"
    >
      {header(
        <div className={styles.editActions}>
          {draft ? (
            <>
              <button type="button" disabled={draft.saving} onClick={onCancel}>
                取消
              </button>
              <button
                type="button"
                className={styles.save}
                disabled={readOnly || draft.saving || insertingImage}
                onClick={onSave}
              >
                {draft.saving ? "保存中…" : "保存"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={styles.edit}
              disabled={readOnly}
              onClick={() => {
                setImageError("");
                onEdit();
              }}
            >
              <SquarePen aria-hidden="true" />
              编辑笔记
            </button>
          )}
        </div>,
      )}
      {readOnlyReason && (
        <p className={styles.editNotice} role="status">
          {readOnlyReason}
        </p>
      )}
      {draft && (
        <>
          <NoteFormatBar
            apply={(format) => command.current?.(format)}
            insertImage={() => {
              fileInsertion.current = imageTarget.current?.().insert;
              if (fileInsertion.current) imageInput.current?.click();
            }}
            disabled={readOnly || draft.saving || insertingImage}
          />
          <input
            ref={imageInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              const insert = fileInsertion.current;
              fileInsertion.current = undefined;
              void insertImages(files, insert);
            }}
          />
          {(insertingImage || imageError) && (
            <div
              role={imageError ? "alert" : "status"}
              className={styles.editNotice}
            >
              {imageError || "正在插入图片…"}
            </div>
          )}
        </>
      )}
      {draft?.error && (
        <div
          role={draft.error.startsWith("已切换") ? "status" : "alert"}
          className={styles.editNotice}
        >
          {draft.error}
          {onChooseNotebook && (
            <button type="button" onClick={onChooseNotebook}>
              更换笔记本
            </button>
          )}
        </div>
      )}
      <div
        className={styles.noteViewport}
        ref={viewport}
        onScroll={(event) => positions.set(id, event.currentTarget.scrollTop)}
      >
        <article
          className={styles.notePaper}
          data-paper={paper}
          data-editing={editing || undefined}
          aria-label="笔记正文"
          onMouseDown={(event) => {
            if (
              editing &&
              !draft.saving &&
              !insertingImage &&
              event.button === 0 &&
              event.target === event.currentTarget &&
              focusBody.current
            ) {
              event.preventDefault();
              focusBody.current(event);
            }
          }}
        >
          <header className={styles.noteHeading}>
            {draft ? (
              <input
                ref={titleInput}
                className={styles.titleInput}
                aria-label="笔记标题"
                placeholder="标题"
                value={draft.title}
                readOnly={readOnly || draft.saving}
                onChange={(event) =>
                  onDraftChange({
                    title: truncateNoteTitle(event.target.value),
                  })
                }
              />
            ) : (
              <h1>{note?.title}</h1>
            )}
          </header>
          {tags.length > 0 && (
            <div className={styles.noteTags}>
              {tags.map((tag, index) => (
                <span key={index}>{tag}</span>
              ))}
            </div>
          )}
          {!!note?.sourceLabels?.length && (
            <p className={styles.sourceLabels}>
              来源：{note.sourceLabels.join(" · ")}
            </p>
          )}
          <div
            className={styles.noteBody}
            ref={body}
            {...(draft
              ? {
                  onPasteCapture: (event: React.ClipboardEvent) => {
                    const images = Array.from(event.clipboardData.files).filter(
                      (file) => file.type.startsWith("image/"),
                    );
                    if (!images.length) return;
                    event.preventDefault();
                    event.stopPropagation();
                    void insertImages(images);
                  },
                  onDragOverCapture: (event: React.DragEvent) => {
                    if (!event.dataTransfer.types.includes("Files")) return;
                    event.preventDefault();
                    const marker = dropCaret.current;
                    if (!marker) return;
                    const caret =
                      !insertingImage && !draft.saving
                        ? imageTarget.current?.(event.nativeEvent).caret
                        : undefined;
                    marker.hidden = !caret || caret.bottom <= caret.top;
                    if (!caret) return;
                    const bounds = event.currentTarget.getBoundingClientRect();
                    marker.style.left = `${caret.left - bounds.left}px`;
                    marker.style.top = `${caret.top - bounds.top}px`;
                    marker.style.height = `${caret.bottom - caret.top}px`;
                  },
                  onDragLeaveCapture: (event: React.DragEvent) => {
                    if (
                      dropCaret.current &&
                      !(
                        event.relatedTarget instanceof Node &&
                        event.currentTarget.contains(event.relatedTarget)
                      )
                    ) {
                      dropCaret.current.hidden = true;
                    }
                  },
                  onDropCapture: (event: React.DragEvent) => {
                    if (dropCaret.current) dropCaret.current.hidden = true;
                    const files = Array.from(event.dataTransfer.files);
                    if (!files.length) return;
                    event.preventDefault();
                    event.stopPropagation();
                    void insertImages(
                      files,
                      imageTarget.current?.(event.nativeEvent).insert,
                    );
                  },
                }
              : selection)}
          >
            {draft && (
              <span
                ref={dropCaret}
                className={styles.dropCaret}
                aria-hidden="true"
                hidden
              />
            )}
            {draft ? (
              <Suspense fallback={<p role="status">正在打开编辑器…</p>}>
                <NoteBodyEditor
                  key={id}
                  mode={draft.mode}
                  value={draft.content}
                  command={command}
                  focusBody={focusBody}
                  imageTarget={imageTarget}
                  insertingImage={insertingImage}
                  disabled={readOnly || draft.saving}
                  onChange={(content) => onDraftChange({ content })}
                  onUnsupported={() =>
                    onDraftChange({
                      mode: "markdown",
                      error: "已切换到 Markdown 源码以保留原有格式。",
                    })
                  }
                />
              </Suspense>
            ) : (
              <Markdown noteImages>{note?.content ?? ""}</Markdown>
            )}
          </div>
        </article>
      </div>
      <ReaderFooter
        start={
          <NoteDisplay
            paper={paper}
            mode={draft?.mode ?? "visual"}
            onPaper={onPaper}
            onMode={onMode}
            disabled={readOnly || !!draft?.saving || insertingImage}
          />
        }
        end={referenceLinks}
      />
      {overlay}
    </section>
  );
}

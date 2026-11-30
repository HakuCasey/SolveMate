import { lazy, Suspense, useLayoutEffect, useRef, type ReactNode } from "react";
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
import type { NoteFormatCommand } from "./NoteBodyEditor";
import type { NoteMode } from "./note-format";
import {
  canSaveNoteDraft,
  type NoteDraft,
  type NoteDraftChange,
} from "./useNoteDraft";
import styles from "./NoteReader.module.css";

const NoteBodyEditor = lazy(() => import("./NoteBodyEditor"));

export function NoteReader({
  id,
  note,
  header,
  tags,
  referenceLinks,
  onEdit,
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
  const body = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const command = useRef<NoteFormatCommand | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const creating = draft?.kind === "new";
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
                disabled={draft.saving || !canSaveNoteDraft(draft)}
                onClick={onSave}
              >
                {draft.saving ? "保存中…" : "保存"}
              </button>
            </>
          ) : (
            <button type="button" className={styles.edit} onClick={onEdit}>
              <SquarePen aria-hidden="true" />
              编辑笔记
            </button>
          )}
        </div>,
      )}
      {draft && (
        <NoteFormatBar
          apply={(format) => command.current?.(format)}
          disabled={draft.saving}
        />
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
          aria-label="笔记正文"
        >
          <header className={styles.noteHeading}>
            {draft ? (
              <input
                ref={titleInput}
                className={styles.titleInput}
                aria-label="笔记标题"
                placeholder="标题"
                value={draft.title}
                readOnly={draft.saving}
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
          <div
            className={styles.noteBody}
            ref={body}
            {...(draft ? {} : selection)}
          >
            {draft ? (
              <Suspense fallback={<p role="status">正在打开编辑器…</p>}>
                <NoteBodyEditor
                  key={id}
                  mode={draft.mode}
                  value={draft.content}
                  command={command}
                  disabled={draft.saving}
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
              <Markdown>{note?.content ?? ""}</Markdown>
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
            disabled={!!draft?.saving}
          />
        }
        end={referenceLinks}
      />
      {overlay}
    </section>
  );
}

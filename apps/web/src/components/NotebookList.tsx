import { lazy, Suspense, useState } from "react";
import {
  CheckSquare,
  Square,
  ListChecks,
  Merge,
  Download,
  FilePlus,
  FileText,
  FileUp,
  FolderInput,
  Pencil,
  Tag,
  Trash2,
  createLucideIcon,
} from "lucide-react";
import { ContextMenu } from "radix-ui";
import type { LearningRelations } from "../reading/relations";
import type {
  LearningLocation,
  MessageSource,
  NoteLibrary,
  Notebook,
} from "@solvemate/contracts";
import type { SubjectDirectory } from "../state/subjects";
import {
  notePreview,
  noteTags,
  customNoteTagIds,
  unclassifiedNotebookId,
  type NoteImportEntry,
  type NoteAction,
  type NoteDestination,
} from "../state/notes";
import { NoteCreationDialog } from "./NoteCreationDialog";
import {
  NoteManagementDialog,
  type NoteManagementTarget,
} from "./NoteManagementDialog";
import styles from "./NotebookList.module.css";
import picker from "./PickerList.module.css";
import management from "./NoteManagement.module.css";
import { NoteSources } from "./NoteSources";
import listRow from "./ListRow.module.css";
import { useListReorder } from "./useListReorder";
import { ReorderError, ReorderGrip } from "./ReorderGrip";
import { useSaveFeedback } from "./SaveFeedback";

const NoteImportDialog = lazy(() =>
  import("./NoteImportDialog").then(({ NoteImportDialog }) => ({
    default: NoteImportDialog,
  })),
);
const NotebookExportDialog = lazy(() =>
  import("./NotebookExportDialog").then((module) => ({
    default: module.NotebookExportDialog,
  })),
);
const NotebookPlus = createLucideIcon("NotebookPlus", [
  [
    "rect",
    { x: "4", y: "2", width: "16", height: "20", rx: "2", key: "cover" },
  ],
  ["path", { d: "M2 6h4M2 10h4M2 14h4M2 18h4", key: "rings" }],
  ["path", { d: "M8.5 12h7M12 8.5v7", key: "plus" }],
]);

export function NotebookList({
  library,
  relations,
  directory,
  activeNoteId,
  selectedNotebookId,
  onNotebookChange,
  onSelect,
  onCreateNotebook,
  onCreateNote,
  onAction,
  onImport,
  unsavedNoteId,
  onLocation,
  onMessage,
  inDialog = false,
}: {
  library: NoteLibrary;
  relations: LearningRelations;
  directory: SubjectDirectory;
  activeNoteId: string | null;
  selectedNotebookId: string | null;
  onNotebookChange: (id: string) => void;
  onSelect: (id: string) => void;
  onCreateNotebook: (title: string) => Promise<string>;
  onCreateNote: (destination: NoteDestination) => void;
  onAction: (action: NoteAction) => Promise<void>;
  onImport: (notebookId: string, notes: NoteImportEntry[]) => Promise<void>;
  unsavedNoteId?: string;
  onLocation: (source: LearningLocation) => void;
  onMessage: (source: MessageSource) => void;
  inDialog?: boolean;
}) {
  const { notebooks, notes } = library;
  const activeNotebook =
    notebooks.find((book) => book.id === selectedNotebookId) ?? notebooks[0];
  const showFeedback = useSaveFeedback();
  const reorder = useListReorder(
    (notebookId, move) => {
      if (
        !notebookId &&
        activeNotebook &&
        selectedNotebookId !== activeNotebook.id
      )
        onNotebookChange(activeNotebook.id);
      return onAction(
        notebookId
          ? { kind: "reorderNote", notebookId, ...move }
          : { kind: "reorderNotebook", ...move },
      );
    },
    {
      accepts: (scope, id, destinationId) =>
        notebooks.some((book) => book.id === destinationId) &&
        notes.some(
          (note) =>
            note.id === id &&
            note.notebookId === scope &&
            note.notebookId !== destinationId,
        ),
      move: async (scope, id, destinationId) => {
        const note = notes.find(
          (item) => item.id === id && item.notebookId === scope,
        );
        const destination = notebooks.find((book) => book.id === destinationId);
        if (!note || !destination)
          throw new Error("笔记或目标笔记本已变化，请重新拖动。");
        await onAction({
          kind: "moveNote",
          id,
          revision: note.revision,
          destination: { kind: "existing", notebookId: destinationId },
        });
        showFeedback(`已移至「${destination.title}」`);
      },
    },
  );
  const [selection, setSelection] = useState<{
    notebookId: string;
    notes: { id: string; revision: number }[];
  } | null>(null);
  const [exportTarget, setExportTarget] = useState<{
    notebookId: string;
    format: "pdf" | "markdown";
    noteId?: string;
  } | null>(null);
  const [importNotebookId, setImportNotebookId] = useState<string>();
  const exportBook = notebooks.find(
    ({ id }) => id === exportTarget?.notebookId,
  );
  const exportNotes =
    exportBook &&
    notes.filter((note) =>
      exportTarget?.noteId
        ? note.id === exportTarget.noteId
        : note.notebookId === exportBook.id,
    );
  const [target, setTarget] = useState<NoteManagementTarget | null>(null);
  const [creation, setCreation] = useState<
    { kind: "notebook" } | { kind: "note"; notebookId: string }
  >();
  const tags = new Map(
    noteTags(library, directory).map((tag) => [tag.id, tag.title]),
  );
  function renderNotebook(notebook: Notebook) {
    const active = notebook.id === activeNotebook?.id;
    return (
      <ContextMenu.Root key={notebook.id}>
        <div
          className={listRow.row}
          data-active={active}
          {...reorder.rowProps(notebook.id)}
          {...reorder.destinationProps(notebook.id)}
        >
          {notebooks.length > 1 && (
            <ReorderGrip name={notebook.title} reorder={reorder} />
          )}
          <ContextMenu.Trigger asChild>
            <button
              className={listRow.control}
              aria-label={notebook.title}
              aria-pressed={active}
              onClick={() => {
                onNotebookChange(notebook.id);
                setSelection(null);
              }}
            >
              <strong className={styles.notebookTitle} title={notebook.title}>
                {notebook.title}
              </strong>
              <span className={listRow.meta}>
                {notes.filter((note) => note.notebookId === notebook.id).length}
              </span>
            </button>
          </ContextMenu.Trigger>
        </div>
        <ContextMenu.Portal>
          <ContextMenu.Content
            className={management.menu}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <ContextMenu.Item
              className={management.menuItem}
              onSelect={() =>
                setExportTarget({ notebookId: notebook.id, format: "pdf" })
              }
            >
              <Download aria-hidden="true" />
              导出 PDF
            </ContextMenu.Item>
            <ContextMenu.Item
              className={management.menuItem}
              onSelect={() =>
                setExportTarget({ notebookId: notebook.id, format: "markdown" })
              }
            >
              <Download aria-hidden="true" />
              导出 Markdown
            </ContextMenu.Item>
            <ContextMenu.Item
              className={management.menuItem}
              disabled={notebook.id === unclassifiedNotebookId}
              onSelect={() =>
                setTarget({ kind: "renameNotebook", item: notebook })
              }
            >
              <Pencil aria-hidden="true" />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Item
              className={`${management.menuItem} ${management.dangerText}`}
              disabled={notebook.id === unclassifiedNotebookId}
              onSelect={() =>
                setTarget({ kind: "deleteNotebook", item: notebook })
              }
            >
              <Trash2 aria-hidden="true" />
              删除
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    );
  }
  function renderEntries(notebook: Notebook) {
    const items = notes.filter((note) => note.notebookId === notebook.id);
    const selecting = selection?.notebookId === notebook.id;
    return (
      <div
        role="group"
        aria-label={`${notebook.title}条目`}
        className={inDialog ? picker.pane : undefined}
      >
        {!selecting && (
          <header
            className={inDialog ? picker.contentToolbar : styles.entryActions}
            aria-label="笔记列表操作"
          >
            <div className={picker.actions}>
              {items.length > 1 && (
                <button
                  type="button"
                  className={picker.action}
                  onClick={() =>
                    setSelection({ notebookId: notebook.id, notes: [] })
                  }
                  aria-label={`多选${notebook.title}中的笔记`}
                >
                  <ListChecks aria-hidden="true" />
                  <span>多选</span>
                </button>
              )}
              <button
                type="button"
                className={picker.action}
                aria-label="新建笔记"
                onClick={() =>
                  setCreation({ kind: "note", notebookId: notebook.id })
                }
              >
                <FilePlus aria-hidden="true" />
                <span>新建</span>
              </button>
              <button
                type="button"
                className={picker.action}
                aria-label="导入笔记"
                onClick={() => setImportNotebookId(notebook.id)}
              >
                <FileUp aria-hidden="true" />
                <span>导入</span>
              </button>
            </div>
          </header>
        )}
        {selecting && (
          <div className={styles.selectionBar}>
            <span>已选 {selection.notes.length} 篇</span>
            <button
              disabled={selection.notes.length < 2}
              onClick={() =>
                setTarget({
                  kind: "mergeNotes",
                  item: notebook,
                  notes: [...selection.notes].sort(
                    (a, b) =>
                      items.findIndex((note) => note.id === a.id) -
                      items.findIndex((note) => note.id === b.id),
                  ),
                })
              }
            >
              <Merge aria-hidden="true" />
              合并
            </button>
            <button onClick={() => setSelection(null)}>取消</button>
          </div>
        )}
        <div
          className={inDialog ? picker.scrollList : undefined}
          data-reorder-scroll={inDialog || undefined}
          data-reorder-scope={notebook.id}
        >
          <ReorderError reorder={reorder} scope={notebook.id} />
          {items.map((note) => {
            const tagIds = customNoteTagIds(note);
            return (
              <ContextMenu.Root key={note.id}>
                <ContextMenu.Trigger asChild disabled={selecting}>
                  <div
                    className={listRow.row}
                    {...reorder.rowProps(note.id, notebook.id, !selecting)}
                    data-active={
                      selecting
                        ? selection.notes.some((item) => item.id === note.id)
                        : note.id === activeNoteId
                    }
                  >
                    <button
                      data-reorder-anchor
                      className={listRow.control}
                      aria-label={note.title}
                      role={selecting ? "checkbox" : undefined}
                      aria-checked={
                        selecting
                          ? selection.notes.some((item) => item.id === note.id)
                          : undefined
                      }
                      aria-pressed={
                        selecting ? undefined : note.id === activeNoteId
                      }
                      onClick={() => {
                        if (!selecting) {
                          onSelect(note.id);
                          return;
                        }
                        setSelection(
                          (previous) =>
                            previous && {
                              ...previous,
                              notes: previous.notes.some(
                                (item) => item.id === note.id,
                              )
                                ? previous.notes.filter(
                                    (item) => item.id !== note.id,
                                  )
                                : [
                                    ...previous.notes,
                                    {
                                      id: note.id,
                                      revision: note.revision,
                                    },
                                  ],
                            },
                        );
                      }}
                    >
                      {selecting ? (
                        selection.notes.some((item) => item.id === note.id) ? (
                          <CheckSquare aria-hidden="true" />
                        ) : (
                          <Square aria-hidden="true" />
                        )
                      ) : (
                        <FileText aria-hidden="true" />
                      )}
                      <span className={listRow.copy}>
                        <strong className={listRow.title} title={note.title}>
                          {note.title}
                        </strong>
                        <span className={styles.details}>
                          {tagIds.length > 0 && (
                            <span
                              className={styles.tags}
                              title={tagIds
                                .map((id) => tags.get(id) ?? "标签不可用")
                                .join("、")}
                            >
                              {tagIds.slice(0, 2).map((id) => (
                                <span className={styles.tag} key={id}>
                                  {tags.get(id) ?? "标签不可用"}
                                </span>
                              ))}
                              {tagIds.length > 2 && (
                                <span className={styles.tag}>
                                  +{tagIds.length - 2}
                                </span>
                              )}
                            </span>
                          )}
                          <span
                            className={styles.preview}
                            title={notePreview(note.content)}
                          >
                            {notePreview(note.content) || "暂无正文"}
                          </span>
                        </span>
                      </span>
                    </button>
                    {!selecting && (
                      <NoteSources
                        note={note}
                        relations={relations}
                        onLocation={onLocation}
                        onMessage={onMessage}
                      />
                    )}
                  </div>
                </ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Content
                    className={management.menu}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                  >
                    <ContextMenu.Item
                      className={management.menuItem}
                      onSelect={() =>
                        setTarget({ kind: "renameNote", item: note })
                      }
                    >
                      <Pencil aria-hidden="true" />
                      重命名
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={management.menuItem}
                      onSelect={() =>
                        setExportTarget({
                          notebookId: notebook.id,
                          format: "markdown",
                          noteId: note.id,
                        })
                      }
                    >
                      <Download aria-hidden="true" />
                      导出 Markdown
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={management.menuItem}
                      onSelect={() =>
                        setTarget({ kind: "moveNote", item: note })
                      }
                    >
                      <FolderInput aria-hidden="true" />
                      更换笔记本
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={management.menuItem}
                      onSelect={() => setTarget({ kind: "tags", item: note })}
                    >
                      <Tag aria-hidden="true" />
                      添加标签
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={`${management.menuItem} ${management.dangerText}`}
                      onSelect={() =>
                        setTarget({ kind: "deleteNote", item: note })
                      }
                    >
                      <Trash2 aria-hidden="true" />
                      删除
                    </ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            );
          })}
          {!items.length && (
            <p className={styles.empty}>这个笔记本还没有笔记。</p>
          )}
        </div>
      </div>
    );
  }
  return (
    <section
      className={inDialog ? picker.columns : styles.library}
      aria-label="笔记列表"
    >
      <nav
        className={inDialog ? `${picker.pane} ${picker.rail}` : styles.list}
        aria-label="笔记本"
        data-reorder-scroll={!inDialog || undefined}
        {...(!inDialog ? reorder.destinationListProps : {})}
      >
        <div className={inDialog ? picker.toolbar : styles.bookActions}>
          <span className={inDialog ? picker.railHeading : undefined}>
            笔记本
          </span>
          <button
            type="button"
            className={inDialog ? picker.iconAction : undefined}
            aria-label="新建笔记本"
            title="新建笔记本"
            onClick={() => setCreation({ kind: "notebook" })}
          >
            <NotebookPlus aria-hidden="true" />
          </button>
        </div>
        <div
          className={inDialog ? picker.scrollList : undefined}
          data-reorder-scroll={inDialog || undefined}
          {...(inDialog ? reorder.destinationListProps : {})}
        >
          <ReorderError reorder={reorder} />
          {notebooks.map(renderNotebook)}
        </div>
      </nav>
      <div
        className={inDialog ? picker.pane : styles.list}
        data-reorder-scroll={!inDialog || undefined}
      >
        {activeNotebook && renderEntries(activeNotebook)}
      </div>
      {creation?.kind === "notebook" && (
        <NoteCreationDialog
          kind="notebook"
          library={library}
          onClose={() => setCreation(undefined)}
          onConfirm={async (name) => {
            onNotebookChange(await onCreateNotebook(name));
            setSelection(null);
          }}
        />
      )}
      {creation?.kind === "note" && (
        <NoteCreationDialog
          kind="note"
          library={library}
          initial={{ kind: "existing", notebookId: creation.notebookId }}
          onClose={() => setCreation(undefined)}
          onConfirm={onCreateNote}
        />
      )}
      {importNotebookId && (
        <Suspense fallback={<p role="status">正在准备导入…</p>}>
          <NoteImportDialog
            notebooks={notebooks}
            initialNotebookId={importNotebookId}
            onImport={onImport}
            onClose={() => setImportNotebookId(undefined)}
          />
        </Suspense>
      )}
      {exportBook &&
        exportTarget &&
        exportNotes &&
        (!exportTarget.noteId || exportNotes.length === 1) && (
          <Suspense fallback={<p role="status">正在准备导出…</p>}>
            <NotebookExportDialog
              notebook={exportBook}
              notes={exportNotes}
              format={exportTarget.format}
              singleNote={!!exportTarget.noteId}
              unsavedNoteId={unsavedNoteId}
              tags={Object.fromEntries(tags)}
              originLabel={(origin) => relations.describeOrigin(origin).label}
              onClose={() => setExportTarget(null)}
            />
          </Suspense>
        )}
      {target && (
        <NoteManagementDialog
          target={target}
          library={library}
          directory={directory}
          onClose={() => setTarget(null)}
          onAction={async (action) => {
            await onAction(action);
            if (action.kind === "moveNote") onSelect(action.id);
            if (action.kind === "mergeNotes") {
              onSelect(action.notes[0].id);
              setSelection(null);
            }
          }}
        />
      )}
    </section>
  );
}

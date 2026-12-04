import { useState, type DragEvent } from "react";
import { ContextMenu } from "radix-ui";
import {
  BookOpen,
  FileText,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import type { Subject, Material, MaterialLocation } from "@solvemate/contracts";
import {
  MaterialActions,
  type MaterialNavigation,
} from "../materials/MaterialActions";
import menu from "../materials/MaterialActions.module.css";
import {
  processingPresentation,
  ProcessingStatusLine,
} from "../materials/MaterialProcessingDialog";
import { MaterialUploadDialog } from "../materials/MaterialUploadDialog";
import type { SubjectAction } from "./SubjectDialog";
import {
  subjectOrderScope,
  unclassifiedSubjectOrderId,
  type SubjectDirectory,
} from "../state/subjects";
import type { PersonalMaterials } from "../materials/useMaterials";
import {
  materialCourse,
  materialsInCourse,
  type LibraryScope,
} from "../reading/library";
import { useSaveFeedback } from "./SaveFeedback";
import { dataRefresh } from "../refresh/coordinator";
import listRow from "./ListRow.module.css";
import styles from "./SubjectContentList.module.css";
import picker from "./PickerList.module.css";
import { useListReorder } from "./useListReorder";
import { ReorderError, ReorderGrip } from "./ReorderGrip";
import type { ListOrders } from "../storage/useListOrders";

const uploadHint = "拖入 PDF、PPTX 或图片，或点击「上传资料」。";

function carriesFiles(event: DragEvent) {
  return event.dataTransfer.types.includes("Files");
}

export function SubjectContentList({
  scope,
  directory,
  onCreateSubject,
  onUploaded,
  onUploadedMaterials,
  library,
  materialSelection,
  materialNavigation,
  onOpenMaterial,
  orders,
  subjectPicker,
  inDialog = false,
}: {
  scope: LibraryScope;
  directory: SubjectDirectory;
  onCreateSubject: (title: string) => Promise<Subject>;
  onUploaded: (courseId: string | null) => void;
  onUploadedMaterials?: (materials: Material[]) => void;
  library: PersonalMaterials;
  materialSelection: MaterialLocation | null;
  materialNavigation: MaterialNavigation;
  onOpenMaterial: (location: MaterialLocation) => void;
  orders: ListOrders;
  inDialog?: boolean;
  subjectPicker?: {
    onChange: (subjectId: string | null) => void;
    onSubjectAction?: (action: SubjectAction) => void;
  };
}) {
  const [pendingFiles, setPendingFiles] = useState<File[] | null>(null);
  const [startingProcessing, setStartingProcessing] = useState("");
  const [fileDropScope, setFileDropScope] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const showFeedback = useSaveFeedback();
  const activeSubjects = directory.active;
  const subjectEntries = orders.arranged(subjectOrderScope, [
    ...activeSubjects.map((item) => ({ id: item.id, item })),
    { id: unclassifiedSubjectOrderId, item: null },
  ]);
  const scoped = materialsInCourse(library.items, scope.courseId, directory);
  const materialScope = JSON.stringify([
    "materials",
    scope.courseId,
    scope.kind,
  ]);
  const materials = scoped.filter((item) => item.kind === scope.kind);
  const entries = orders.arranged(materialScope, materials);
  const files = entries;
  const reorder = useListReorder(
    (list, move) => {
      if (list === subjectOrderScope)
        return orders.move(list, subjectEntries, move);
      if (list === materialScope) return orders.move(list, materials, move);
      return orders.move(list, materials, move);
    },
    subjectPicker
      ? {
          accepts: (list, id, destinationId) =>
            list === materialScope &&
            subjectEntries.some((entry) => entry.id === destinationId) &&
            materials.some(
              (item) =>
                item.id === id &&
                (materialCourse(item, directory) ??
                  unclassifiedSubjectOrderId) !== destinationId,
            ),
          move: async (list, id, destinationId) => {
            const item =
              list === materialScope
                ? materials.find((entry) => entry.id === id)
                : undefined;
            const destination = subjectEntries.find(
              (entry) => entry.id === destinationId,
            );
            if (!item || !destination)
              throw new Error("资料或目标学科已变化，请重新拖动。");
            await library.assignCourse(item, destination.item?.id ?? null);
            showFeedback(`已移至「${destination.item?.title ?? "未分类"}」`);
          },
        }
      : undefined,
  );
  function openUpload(values: File[] = []) {
    setNotice("");
    setPendingFiles(values);
  }
  function rejectFileDrop(event: DragEvent) {
    if (!carriesFiles(event)) return;
    // 在侧栏或工具栏松手时阻止浏览器直接打开文件。
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
    setFileDropScope(null);
  }
  function enterFileDrop(event: DragEvent) {
    if (library.busy || !carriesFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setFileDropScope(materialScope);
  }
  function leaveFileDrop(event: DragEvent) {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setFileDropScope(null);
  }
  function dropFiles(event: DragEvent) {
    if (!carriesFiles(event) || library.busy) return;
    event.preventDefault();
    event.stopPropagation();
    setFileDropScope(null);
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length) openUpload(dropped);
  }
  async function refreshList() {
    if (refreshing) return;
    setRefreshing(true);
    setNotice("");
    try {
      if (
        !(await dataRefresh.refresh(["records", "content", "listOrders"], true))
      ) {
        setNotice("无法刷新资料列表，请重试。");
        return;
      }
      const result = await library.refresh();
      // 部分记录无法读取或缓存失败时，由列表显示具体说明，不提示全部成功。
      if (result && !result.warning) showFeedback("资料列表已刷新");
    } finally {
      setRefreshing(false);
    }
  }
  function openFile(item: Material) {
    if (item.availability?.processing && !item.availability.processing.ready)
      return;
    onOpenMaterial(
      materialSelection?.materialId === item.id &&
        materialSelection.contentVersion === item.currentVersion
        ? materialSelection
        : {
            materialId: item.id,
            contentVersion: item.currentVersion,
            pageNumber: 1,
          },
    );
  }
  async function openProcessing(item: Material) {
    const status = item.availability?.processing;
    const action = status && processingPresentation(status).action;
    if (!action) return;
    setNotice("");
    setStartingProcessing(item.id);
    try {
      await library.controlProcessing(item, action);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "操作失败，请重试。");
    } finally {
      setStartingProcessing("");
    }
  }
  const createSubject = subjectPicker?.onSubjectAction && (
    <button
      type="button"
      className={inDialog ? picker.iconAction : styles.createSubject}
      aria-label="新增学科"
      title="新增学科"
      onClick={() => subjectPicker.onSubjectAction?.({ kind: "create" })}
    >
      <Plus aria-hidden="true" />
      {!inDialog && <span>新增学科</span>}
    </button>
  );
  return (
    <section
      className={`${styles.library} ${inDialog ? picker.columns : subjectPicker ? styles.pickerLibrary : styles.plainLibrary}`}
      aria-label="学习资料列表"
      onDragOver={rejectFileDrop}
      onDrop={rejectFileDrop}
    >
      {subjectPicker && (
        <nav
          className={
            inDialog ? `${picker.pane} ${picker.rail}` : styles.subjectRail
          }
          aria-label="学科"
        >
          {inDialog ? (
            <header className={picker.toolbar}>
              <span className={picker.railHeading}>学科</span>
              {createSubject}
            </header>
          ) : (
            <ReorderError reorder={reorder} scope={subjectOrderScope} />
          )}
          <div
            className={inDialog ? picker.scrollList : styles.subjectRailItems}
            data-reorder-scroll
            data-reorder-scope={subjectOrderScope}
            data-reorder-adaptive
            {...reorder.destinationListProps}
          >
            {inDialog && (
              <ReorderError reorder={reorder} scope={subjectOrderScope} />
            )}
            {subjectEntries.map(({ id, item }) =>
              item ? (
                <ContextMenu.Root key={item.id}>
                  <div
                    className={`${listRow.row} ${styles.subjectRow}`}
                    data-active={item.id === scope.courseId}
                    {...reorder.rowProps(item.id, subjectOrderScope)}
                    {...reorder.destinationProps(item.id)}
                  >
                    {subjectEntries.length > 1 && (
                      <ReorderGrip name={item.title} reorder={reorder} />
                    )}
                    <ContextMenu.Trigger
                      asChild
                      disabled={!subjectPicker.onSubjectAction}
                    >
                      <button
                        className={styles.subjectSelect}
                        aria-current={
                          item.id === scope.courseId ? "true" : undefined
                        }
                        onClick={() => subjectPicker.onChange(item.id)}
                        title={item.title}
                      >
                        {item.title}
                      </button>
                    </ContextMenu.Trigger>
                  </div>
                  {subjectPicker.onSubjectAction && (
                    <ContextMenu.Portal>
                      <ContextMenu.Content
                        className={menu.menu}
                        collisionPadding={12}
                      >
                        <ContextMenu.Item
                          className={menu.menuItem}
                          onSelect={() =>
                            subjectPicker.onSubjectAction?.({
                              kind: "rename",
                              subject: item,
                            })
                          }
                        >
                          <Pencil />
                          重命名
                        </ContextMenu.Item>
                        <ContextMenu.Item
                          className={`${menu.menuItem} ${menu.dangerText}`}
                          onSelect={() =>
                            subjectPicker.onSubjectAction?.({
                              kind: "delete",
                              subject: item,
                            })
                          }
                        >
                          <Trash2 />
                          删除
                        </ContextMenu.Item>
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  )}
                </ContextMenu.Root>
              ) : (
                <div
                  key={id}
                  className={`${listRow.row} ${styles.subjectRow}`}
                  data-active={scope.courseId === null}
                  {...reorder.rowProps(id, subjectOrderScope)}
                  {...reorder.destinationProps(id)}
                >
                  {subjectEntries.length > 1 && (
                    <ReorderGrip name="未分类" reorder={reorder} />
                  )}
                  <button
                    className={styles.subjectSelect}
                    aria-current={scope.courseId === null ? "true" : undefined}
                    onClick={() => subjectPicker.onChange(null)}
                  >
                    未分类
                  </button>
                </div>
              ),
            )}
          </div>
          {!inDialog && createSubject}
        </nav>
      )}
      <div className={styles.listPane}>
        <header
          className={`${picker.contentToolbar} ${inDialog ? "" : styles.pageToolbar}`}
          aria-label="资料列表操作"
        >
          <div className={picker.actions}>
            <button
              type="button"
              className={picker.action}
              aria-label="上传资料"
              title="上传资料"
              disabled={!!library.busy}
              onClick={() => openUpload()}
            >
              <Upload aria-hidden="true" />
              <span>上传资料</span>
            </button>
            <button
              type="button"
              className={`${picker.iconAction} ${picker.muted}`}
              aria-label={
                refreshing ? "正在刷新学习资料列表" : "刷新学习资料列表"
              }
              title={refreshing ? "正在刷新…" : "刷新资料列表"}
              aria-busy={refreshing}
              disabled={refreshing || !!library.busy}
              onClick={() => void refreshList()}
            >
              <RefreshCw
                className={refreshing ? styles.refreshing : undefined}
                aria-hidden="true"
              />
            </button>
          </div>
        </header>
        {(library.error || library.busy) && (
          <p
            className={styles.notice}
            role={library.error ? "alert" : "status"}
          >
            {library.busy || library.error}
          </p>
        )}
        {notice && (
          <p className={styles.notice} role="status">
            {notice}
          </p>
        )}
        <ReorderError reorder={reorder} scope={materialScope} />
        <div
          className={`${inDialog ? picker.scrollList : styles.items} ${styles.dropArea}`}
          data-reorder-scroll
          data-reorder-scope={materialScope}
          data-dragging-files={
            (!library.busy && fileDropScope === materialScope) || undefined
          }
          onDragEnter={enterFileDrop}
          onDragOver={enterFileDrop}
          onDragLeave={leaveFileDrop}
          onDrop={dropFiles}
        >
          {!files.length && (
            <div
              className={`${styles.empty} ${styles.materialEmpty}`}
              data-list-empty
            >
              <BookOpen aria-hidden="true" />
              <h2>暂无学习资料</h2>
              <p>{uploadHint}</p>
            </div>
          )}
          {files.map((item) => {
            const ocr = item.availability?.processing;
            const processing = ocr ? processingPresentation(ocr) : undefined;
            return (
              <MaterialActions
                key={item.id}
                item={item}
                directory={directory}
                navigation={materialNavigation}
                library={library}
              >
                <div
                  className={listRow.row}
                  {...reorder.rowProps(item.id, materialScope, true)}
                >
                  <button
                    data-reorder-anchor
                    className={styles.fileOpen}
                    aria-disabled={ocr && !ocr.ready ? true : undefined}
                    onClick={() => openFile(item)}
                  >
                    <FileText aria-hidden="true" />
                    <span className={listRow.copy}>
                      <strong className={listRow.title} title={item.title}>
                        {item.title}
                      </strong>
                      {ocr && processing?.listAction ? (
                        <>
                          <small className={listRow.meta}>
                            <ProcessingStatusLine status={ocr} />
                          </small>
                          {ocr.error && (
                            <small className={styles.error}>{ocr.error}</small>
                          )}
                          {processing.active &&
                            !ocr.redoPage &&
                            ocr.total > 0 && (
                              <progress
                                className={styles.ocrProgress}
                                max={ocr.total}
                                value={ocr.completed.length}
                                aria-label={`${item.title} 解析进度`}
                              />
                            )}
                        </>
                      ) : (
                        <small className={listRow.meta}>
                          {item.version.mediaType === "application/pdf"
                            ? "PDF"
                            : "PPTX"}{" "}
                          ·{" "}
                          {item.version.status === "ready"
                            ? `${item.version.pageCount} 页`
                            : item.version.status === "processing"
                              ? "正在处理"
                              : "处理失败"}
                        </small>
                      )}
                      {!ocr && item.version.error && (
                        <span className={styles.error}>
                          {item.version.error}
                        </span>
                      )}
                    </span>
                  </button>
                  {processing?.listAction ? (
                    <button
                      className={styles.fileAction}
                      type="button"
                      aria-label={`${processing.listAction}：${item.title}`}
                      disabled={!!startingProcessing || !processing.action}
                      onClick={() => void openProcessing(item)}
                    >
                      {processing.listAction}
                    </button>
                  ) : (
                    item.version.status === "failed" && (
                      <button
                        className={styles.fileAction}
                        type="button"
                        onClick={() => void library.retry(item.id)}
                      >
                        重试
                      </button>
                    )
                  )}
                </div>
              </MaterialActions>
            );
          })}
          {files.length > 0 && (
            <p className={styles.uploadHint}>{uploadHint}</p>
          )}
        </div>
      </div>
      {pendingFiles && (
        <MaterialUploadDialog
          initialFiles={pendingFiles}
          initialSubjectId={scope.courseId}
          directory={directory}
          library={library}
          onClose={() => setPendingFiles(null)}
          onCreateSubject={onCreateSubject}
          onComplete={(courseId, uploaded, open) => {
            onUploaded(courseId);
            if (onUploadedMaterials && uploaded.length)
              onUploadedMaterials(uploaded);
            else if (open && uploaded[0]) {
              onOpenMaterial({
                materialId: uploaded[0].id,
                contentVersion: uploaded[0].currentVersion,
                pageNumber: 1,
              });
            }
          }}
        />
      )}
    </section>
  );
}

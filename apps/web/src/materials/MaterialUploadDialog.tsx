import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { ArrowLeft, ChevronRight, FileText, Upload, X } from "lucide-react";
import type { Material, Subject } from "@solvemate/contracts";
import { FileLabel } from "../components/FileLabel";
import { SettingsSelect } from "../components/SettingsSelect";
import type { SubjectDirectory } from "../state/subjects";
import type { PersonalMaterials } from "./useMaterials";
import { updateUpload, type UploadEntry } from "./upload-progress";
import {
  imageBatchError,
  isImageUpload,
  materialUploadAccept,
  uploadFileError,
} from "./upload";
import { useListReorder } from "../components/useListReorder";
import { ReorderGrip } from "../components/ReorderGrip";
import { moveEntries } from "../state/entry-order";
import { useUnsavedForm } from "../refresh/drafts";
import {
  latestProcessingMaterial,
  MaterialProcessingContent,
  processingPresentation,
  ProcessingStatusLine,
} from "./MaterialProcessingDialog";
import styles from "./MaterialUploadDialog.module.css";

const unclassified = "__unclassified__";
const newSubject = "__new__";
const steps = ["选择资料", "学科与类型", "上传与处理"];

function fileKey(file: File) {
  return JSON.stringify([file.name, file.size, file.lastModified]);
}

function ImagePreview({ file }: { file: File }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={image} className={styles.thumbnail} alt="" />;
}

export function MaterialUploadDialog({
  initialFiles,
  initialSubjectId,
  directory,
  library,
  onClose,
  onCreateSubject,
  onComplete,
}: {
  initialFiles: File[];
  initialSubjectId: string | null;
  directory: SubjectDirectory;
  library: PersonalMaterials;
  onClose: () => void;
  onCreateSubject: (title: string) => Promise<Subject>;
  onComplete: (
    subjectId: string | null,
    materials: Material[],
    open?: boolean,
  ) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [files, setFiles] = useState(initialFiles);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [step, setStep] = useState(0);
  const [subjectId, setSubjectId] = useState(initialSubjectId ?? unclassified);
  const [subjectName, setSubjectName] = useState("");
  const [imageTitle, setImageTitle] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [entries, setEntries] = useState<UploadEntry[]>([]);
  const [imageCount, setImageCount] = useState(0);
  const [imageRecord, setImageRecord] = useState<Material>();
  const [imageReused, setImageReused] = useState(false);
  const [controlling, setControlling] = useState(false);
  const [processingError, setProcessingError] = useState("");
  const images = files.length > 0 && files.every(isImageUpload);
  const imageName =
    imageTitle ??
    (files[0]?.name.replace(/\.[^.]+$/, "").slice(0, 200) || "图片资料");
  const batchError = imageBatchError(files);
  const invalid = !!batchError || files.some((file) => uploadFileError(file));
  const courseId = subjectId === unclassified ? null : subjectId;
  const saved = [
    ...new Map(
      (imageRecord
        ? [imageRecord]
        : entries.flatMap(({ record }) => (record ? [record] : []))
      ).map((record) => [record.id, latestProcessingMaterial(record, library)]),
    ).values(),
  ];
  const failures = entries.filter((entry) => entry.phase === "failed");
  const pendingFiles =
    files.length > 0 &&
    (step !== 2 ||
      (images
        ? !imageRecord
        : entries.length !== files.length ||
          entries.some(({ phase }) => phase !== "uploaded")));
  useUnsavedForm("material-upload", saving || pendingFiles);
  const active = entries.find((entry) => entry.phase === "uploading");
  const uploadPercent = active
    ? Math.floor((active.loaded / Math.max(active.total, 1)) * 100)
    : 0;
  const focused =
    !saving && saved.length === 1 && !failures.length && !error
      ? saved[0]
      : undefined;
  const reorder = useListReorder(async (_, move) => {
    setFiles((previous) =>
      moveEntries(
        previous.map((file) => ({ id: fileKey(file), file })),
        move,
      ).map(({ file }) => file),
    );
  });
  useEffect(() => () => controller.current?.abort(), []);

  function addFiles(values: File[]) {
    setFiles((previous) => [
      ...new Map(
        [...previous, ...values].map((file) => [fileKey(file), file]),
      ).values(),
    ]);
    setError("");
  }

  function finish(records: Material[] = []) {
    onComplete(courseId, records, records.length > 0);
    onClose();
  }

  async function control(item: Material, action: "stop" | "resume" | "retry") {
    setControlling(true);
    setProcessingError("");
    try {
      await library.controlProcessing(item, action);
    } catch (failure) {
      setProcessingError(
        failure instanceof Error ? failure.message : "操作失败，请重试。",
      );
    } finally {
      setControlling(false);
    }
  }

  async function submit() {
    if (saving || !files.length || invalid || (images && !imageName.trim()))
      return;
    const signal = new AbortController();
    controller.current = signal;
    setSaving(true);
    setError("");
    setProcessingError("");
    setImageCount(0);
    setImageRecord(undefined);
    setImageReused(false);
    setEntries([]);
    setStep(2);
    try {
      let destination = courseId;
      if (subjectId === newSubject) {
        const created = await onCreateSubject(subjectName);
        setSubjectId(created.id);
        destination = created.id;
      }
      signal.signal.throwIfAborted();
      if (images) {
        const result = await library.importImages(
          files,
          imageName.trim(),
          destination,
          signal.signal,
          setImageCount,
        );
        setImageRecord(result.record);
        setImageReused(result.reused);
      } else {
        setEntries(
          files.map((file) => ({
            file,
            loaded: 0,
            total: file.size,
            phase: "queued",
          })),
        );
        await library.importFiles(
          files,
          destination,
          (event) => setEntries((previous) => updateUpload(previous, event)),
          signal.signal,
        );
      }
    } catch (failure) {
      if (signal.signal.aborted) setError("上传已取消。");
      else
        setError(
          failure instanceof Error ? failure.message : "资料未能上传，请重试。",
        );
    } finally {
      controller.current = null;
      setSaving(false);
    }
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          if (step === 2 && saved.length) finish();
          else onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          className={`${styles.dialog} ${styles.uploadDialog}`}
          aria-describedby={undefined}
          onDragOver={(event) => {
            event.stopPropagation();
            event.preventDefault();
            if (step === 0 && event.dataTransfer.types.includes("Files")) {
              event.dataTransfer.dropEffect = "copy";
              setDraggingFiles(true);
            }
          }}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              setDraggingFiles(false);
          }}
          onDrop={(event) => {
            event.stopPropagation();
            event.preventDefault();
            setDraggingFiles(false);
            if (step === 0 && event.dataTransfer.files.length)
              addFiles(Array.from(event.dataTransfer.files));
          }}
        >
          <div className={styles.heading}>
            <div className={styles.headingGroup}>
              <Dialog.Title>上传资料</Dialog.Title>
              {step !== 0 && !!files.length && (
                <span className={styles.summary}>
                  {images
                    ? `${files.length} 张图片 · 合成 1 份 PDF`
                    : `${files.length} 份资料`}
                </span>
              )}
            </div>
            <Dialog.Close
              className={styles.close}
              disabled={saving}
              aria-label="关闭上传窗口"
            >
              <X aria-hidden="true" />
            </Dialog.Close>
          </div>

          <nav className={styles.steps} aria-label="上传步骤">
            <ol>
              {steps.map((name, index) => (
                <li
                  key={name}
                  aria-current={index === step ? "step" : undefined}
                >
                  {index > 0 && (
                    <ChevronRight
                      className={styles.stepDivider}
                      aria-hidden="true"
                    />
                  )}
                  <span>{name}</span>
                </li>
              ))}
            </ol>
          </nav>

          {step === 0 && (
            <>
              <div className={styles.body}>
                <button
                  type="button"
                  className={
                    files.length
                      ? `${styles.picker} ${styles.pickerCompact}`
                      : styles.picker
                  }
                  data-dragging-files={draggingFiles || undefined}
                  onClick={() => input.current?.click()}
                >
                  <Upload aria-hidden="true" />
                  {files.length ? "添加文件或拖入这里" : "选择文件或拖入这里"}
                  {!files.length && (
                    <small>PDF、PPTX 或 JPEG、PNG、WebP 图片</small>
                  )}
                </button>
                <input
                  ref={input}
                  hidden
                  type="file"
                  multiple
                  accept={materialUploadAccept}
                  onChange={(event) => {
                    addFiles(Array.from(event.target.files ?? []));
                    event.target.value = "";
                  }}
                />
                {!!files.length && (
                  <ul
                    className={`${styles.files} ${styles.selectedFiles}`}
                    aria-label="待上传文件"
                    data-reorder-scroll
                  >
                    {files.map((file, index) => (
                      <li
                        key={fileKey(file)}
                        className={styles.fileRow}
                        {...(images && reorder.rowProps(fileKey(file)))}
                      >
                        {images ? (
                          <>
                            <ReorderGrip name={file.name} reorder={reorder} />
                            <ImagePreview file={file} />
                          </>
                        ) : (
                          <FileText aria-hidden="true" />
                        )}
                        <div>
                          <FileLabel value={file.name} />
                          {images && <small>第 {index + 1} 页</small>}
                          {uploadFileError(file) && (
                            <span className={styles.error}>
                              {uploadFileError(file)}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={`移除文件：${file.name}`}
                          onClick={() =>
                            setFiles((previous) =>
                              previous.filter((_, i) => i !== index),
                            )
                          }
                        >
                          <X aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {batchError && (
                  <p className={styles.error} role="alert">
                    {batchError}
                  </p>
                )}
              </div>
              <footer className={styles.actions}>
                <Dialog.Close>取消</Dialog.Close>
                <button
                  className={styles.primary}
                  type="button"
                  disabled={!files.length || invalid}
                  onClick={() => setStep(1)}
                >
                  下一步
                </button>
              </footer>
            </>
          )}

          {step === 1 && (
            <>
              <div className={styles.body}>
                <div className={styles.options}>
                  {images && (
                    <label className={styles.field}>
                      <span>资料名称</span>
                      <input
                        value={imageName}
                        maxLength={200}
                        onChange={(event) => setImageTitle(event.target.value)}
                      />
                    </label>
                  )}
                  <SettingsSelect
                    className={styles.field}
                    label="所属学科"
                    value={subjectId}
                    onValueChange={setSubjectId}
                    options={[
                      { value: unclassified, name: "未分类" },
                      ...directory.active.map((item) => ({
                        value: item.id,
                        name: item.title,
                      })),
                      { value: newSubject, name: "＋ 新建学科" },
                    ]}
                  />
                  {subjectId === newSubject && (
                    <label className={styles.field}>
                      <span>新学科名称</span>
                      <input
                        value={subjectName}
                        maxLength={80}
                        onChange={(event) => setSubjectName(event.target.value)}
                      />
                    </label>
                  )}
                </div>
              </div>
              <footer className={styles.actions}>
                <button type="button" onClick={() => setStep(0)}>
                  <ArrowLeft aria-hidden="true" />
                  上一步
                </button>
                <button
                  className={styles.primary}
                  type="button"
                  disabled={
                    (images && !imageName.trim()) ||
                    (subjectId === newSubject && !subjectName.trim())
                  }
                  onClick={() => void submit()}
                >
                  开始上传
                </button>
              </footer>
            </>
          )}

          {step === 2 &&
            (imageReused || entries.some((entry) => entry.reused)) && (
              <div className={styles.body} role="status">
                {imageReused && imageRecord && (
                  <p>
                    图片与已有资料「{imageRecord.title}」相同，已使用该资料。
                  </p>
                )}
                {entries
                  .filter((entry) => entry.reused)
                  .map((entry) => (
                    <p key={fileKey(entry.file)}>
                      「{entry.file.name}」与已有资料「{entry.record?.title}
                      」相同，已使用该资料。
                    </p>
                  ))}
              </div>
            )}
          {step === 2 && focused && (
            <MaterialProcessingContent
              key={focused.id}
              item={focused}
              library={library}
              onClose={() => finish()}
              onOpen={(item) => finish([item])}
            />
          )}

          {step === 2 && !focused && (
            <>
              <section
                className={`${styles.body} ${styles.progressSection}`}
                aria-label="上传与处理进度"
              >
                {saving && (
                  <p className={styles.progressHeading} role="status">
                    {images
                      ? `正在上传 · ${imageCount} / ${files.length} 张`
                      : `正在上传 · ${uploadPercent}%`}
                  </p>
                )}
                {saving && (
                  <progress
                    max={images ? files.length : 100}
                    value={images ? imageCount : uploadPercent}
                    aria-label="上传进度"
                  />
                )}
                {!images && saved.length > 0 && (
                  <ul className={styles.files}>
                    {saved.map((item) => {
                      const status = item.availability?.processing;
                      const presentation =
                        status && processingPresentation(status);
                      const action = presentation?.action;
                      return (
                        <li key={item.id} className={styles.fileRow}>
                          <FileText aria-hidden="true" />
                          <div>
                            <FileLabel value={item.title} />
                            {status && <ProcessingStatusLine status={status} />}
                            {status?.error && <small>{status.error}</small>}
                          </div>
                          {!!presentation?.listAction && (
                            <button
                              type="button"
                              disabled={saving || controlling || !action}
                              aria-label={`${presentation.listAction}：${item.title}`}
                              onClick={() =>
                                action && void control(item, action)
                              }
                            >
                              {presentation.listAction}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {processingError && (
                  <p role="alert" className={styles.error}>
                    {processingError}
                  </p>
                )}
                {error && (
                  <p role="alert" className={styles.error}>
                    {error}
                  </p>
                )}
                {!!failures.length && (
                  <ul>
                    {failures.map((entry) => (
                      <li key={fileKey(entry.file)} className={styles.error}>
                        {entry.file.name} · {entry.error}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <footer className={styles.actions}>
                {saving ? (
                  <button
                    type="button"
                    onClick={() => controller.current?.abort()}
                  >
                    取消上传
                  </button>
                ) : (
                  <>
                    {(error || failures.length > 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (failures.length)
                            setFiles(failures.map((entry) => entry.file));
                          setStep(0);
                        }}
                      >
                        返回文件列表
                      </button>
                    )}
                    <button type="button" onClick={() => finish()}>
                      {saved.some((item) =>
                        ["running", "stopping"].includes(
                          item.availability?.processing?.phase ?? "",
                        ),
                      )
                        ? "后台解析"
                        : "关闭"}
                    </button>
                    {saved.some(
                      (item) =>
                        item.availability?.readerAvailable &&
                        item.version.status === "ready",
                    ) && (
                      <button
                        className={styles.primary}
                        type="button"
                        onClick={() =>
                          finish(
                            saved.filter(
                              (item) =>
                                item.availability?.readerAvailable &&
                                item.version.status === "ready",
                            ),
                          )
                        }
                      >
                        打开资料
                      </button>
                    )}
                  </>
                )}
              </footer>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import { FileLabel } from "./FileLabel";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import {
  Check,
  ChevronRight,
  FileDown,
  Folder,
  LoaderCircle,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  defaultExportDirectory,
  exportFilename,
  filenameError,
  saveExport,
  type DirectoryPicker,
  type ExportExtension,
  type ExportReceipt,
} from "../exports/files";
import paneHeader from "./PaneHeader.module.css";
import styles from "./ExportDialog.module.css";

type ExportDialogProps = {
  title: string;
  name: string;
  icon?: LucideIcon;
  extension: ExportExtension;
  description?: string;
  onClose: () => void;
} & (
  | { generate: (signal: AbortSignal) => Promise<Blob>; perform?: never }
  | {
      generate?: never;
      perform: (
        filename: string,
        directory: FileSystemDirectoryHandle | null,
        signal: AbortSignal,
      ) => Promise<ExportReceipt>;
    }
);

/** 各类导出共用文件名、目录与反馈，大文件可由业务直接流式保存。 */
export function ExportDialog({
  title,
  name,
  icon: Icon = FileDown,
  extension,
  description,
  generate,
  perform,
  onClose,
}: ExportDialogProps) {
  const [filename, setFilename] = useState(() =>
    exportFilename(name, extension).slice(0, -(extension.length + 1)),
  );
  const [directory, setDirectory] = useState<FileSystemDirectoryHandle | null>(
    null,
  );
  const [defaultDirectory, setDefaultDirectory] = useState("下载");
  const [phase, setPhase] = useState<
    "idle" | "generating" | "exporting" | "success"
  >("idle");
  const [choosing, setChoosing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<ExportReceipt | null>(null);
  const operation = useRef<AbortController | null>(null),
    pending = useRef(false);
  const closed = useRef(onClose);
  closed.current = onClose;
  const running = phase === "generating" || phase === "exporting";
  const busy = running || choosing;
  const canCancel = phase === "generating";
  const picker = (
    window as unknown as { showDirectoryPicker?: DirectoryPicker }
  ).showDirectoryPicker;
  const fullName = `${filename.trim()}.${extension}`,
    invalid = !filename.trim() ? "请填写文件名。" : filenameError(fullName);
  useEffect(() => {
    const controller = new AbortController();
    void defaultExportDirectory(controller.signal)
      .then(setDefaultDirectory)
      .catch(() => undefined);
    return () => {
      controller.abort();
      operation.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      250,
    );
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (phase !== "success") return;
    const timer = window.setTimeout(() => closed.current(), 3000);
    return () => clearTimeout(timer);
  }, [phase]);
  async function chooseDirectory() {
    if (!picker || busy) return;
    setChoosing(true);
    setError("");
    try {
      setDirectory(
        await picker.call(window, {
          id: "solvemate-export",
          startIn: "downloads",
          mode: "readwrite",
        }),
      );
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === "AbortError"))
        setError("无法使用所选目录，请重新选择保存位置。");
    } finally {
      setChoosing(false);
    }
  }
  async function confirm() {
    if (pending.current || invalid) return;
    pending.current = true;
    setElapsed(0);
    setError("");
    setPhase(perform ? "exporting" : "generating");
    const controller = new AbortController();
    operation.current = controller;
    try {
      let result: ExportReceipt;
      if (perform) {
        result = await perform(fullName, directory, controller.signal);
      } else {
        const blob = await generate!(controller.signal);
        controller.signal.throwIfAborted();
        setPhase("exporting");
        result = await saveExport(blob, fullName, directory, controller.signal);
      }
      controller.signal.throwIfAborted();
      setReceipt(result);
      setPhase("success");
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          failure instanceof DOMException &&
            ["NotAllowedError", "SecurityError"].includes(failure.name)
            ? "无法写入所选位置，请重新选择，或恢复到下载目录。"
            : failure instanceof Error
              ? failure.message
              : "导出失败，请重试。",
        );
        setPhase("idle");
      }
    } finally {
      pending.current = false;
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          className={styles.dialog}
          aria-busy={busy}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <header className={styles.heading}>
            <Icon className={paneHeader.titleIcon} aria-hidden="true" />
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description>{description || name}</Dialog.Description>
            </div>
            <button
              className={styles.close}
              aria-label="关闭导出窗口"
              disabled={busy}
              onClick={onClose}
            >
              <X />
            </button>
          </header>
          <div className={styles.fields}>
            <label htmlFor="export-filename">文件名</label>
            <div className={styles.filename}>
              <input
                id="export-filename"
                value={filename}
                maxLength={150}
                autoComplete="off"
                spellCheck={false}
                disabled={busy || phase === "success"}
                onChange={(event) => {
                  setFilename(event.target.value);
                  setError("");
                }}
              />
              <span>.{extension}</span>
            </div>
            <label htmlFor="export-location">保存位置</label>
            <div className={styles.location}>
              <Folder aria-hidden="true" />
              <FileLabel
                id="export-location"
                value={directory?.name || defaultDirectory}
              />
              <button
                aria-label="选择保存位置"
                title={
                  picker
                    ? "选择保存位置"
                    : "当前浏览器不支持选择其他目录，可保存到下载目录。"
                }
                disabled={busy || phase === "success" || !picker}
                onClick={() => void chooseDirectory()}
              >
                更改
                <ChevronRight />
              </button>
            </div>
            {directory && phase !== "success" && (
              <button
                className={styles.reset}
                disabled={busy}
                onClick={() => {
                  setDirectory(null);
                  setError("");
                }}
              >
                恢复到下载目录
              </button>
            )}
            {!picker && (
              <p className={styles.hint}>
                当前浏览器可导出到下载目录；选择其他目录需使用 Chrome 或 Edge。
              </p>
            )}
          </div>
          <div className={styles.feedback} aria-live="polite">
            {phase === "success" ? (
              <div className={styles.success} role="status">
                <Check />
                <div>
                  <strong>导出成功</strong>
                  {receipt && <FileLabel value={receipt.filename} />}
                  <small>3 秒后自动关闭</small>
                </div>
              </div>
            ) : error || invalid ? (
              <p className={styles.error} role="alert">
                {error || invalid}
              </p>
            ) : null}
          </div>
          <footer className={styles.actions}>
            <button
              disabled={busy && !canCancel}
              onClick={() => {
                if (canCancel) operation.current?.abort();
                onClose();
              }}
            >
              {phase === "success" ? "关闭" : "取消"}
            </button>
            <button
              className={styles.primary}
              disabled={busy || !!invalid || phase === "success"}
              onClick={() => void confirm()}
            >
              {running ? (
                <>
                  <LoaderCircle className={styles.spinning} />
                  导出中… {elapsed}s
                </>
              ) : phase === "success" ? (
                <>
                  <Check />
                  已导出
                </>
              ) : (
                "确认"
              )}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

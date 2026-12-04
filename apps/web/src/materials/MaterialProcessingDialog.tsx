import { useState } from "react";
import { Dialog } from "radix-ui";
import {
  CircleAlert,
  CircleCheck,
  CirclePause,
  LoaderCircle,
  ScanText,
  X,
} from "lucide-react";
import type { MaterialProcessing, Material } from "@solvemate/contracts";
import { FileLabel } from "../components/FileLabel";
import type { PersonalMaterials } from "./useMaterials";
import styles from "./MaterialUploadDialog.module.css";

export function processingPresentation(status: MaterialProcessing) {
  const active = status.phase === "running" || status.phase === "stopping";
  const failed = Object.keys(status.failures).length > 0 || !!status.error;
  const stage = { slides: "转换", images: "合成", pdf: "解析", ocr: "解析" }[
    status.stage
  ];
  const preparation = status.stage !== "ocr";
  const count = status.total
    ? ` · ${status.completed.length} / ${status.total} 页`
    : "";
  const successCount = count ? `${count}成功` : "";
  let label = "全部解析成功" + count;
  if (status.phase === "stopping") label = `正在停止${stage}` + count;
  else if (status.phase === "running") {
    label =
      (status.redoPage
        ? `正在识别第 ${status.redoPage} 页文字`
        : status.stage === "slides"
          ? "正在转换成 PDF"
          : status.stage === "images"
            ? "正在合成 PDF"
            : status.total
              ? "正在解析图表文字"
              : "正在检查 PDF") + (status.redoPage ? "" : count);
  } else if (status.phase === "stopped")
    label = `${stage}已停止` + successCount;
  else if (failed)
    label =
      (status.completed.length ? "解析结束，部分失败" : `${stage}失败`) +
      successCount;
  else if (preparation) label = `${stage}完成`;
  const action =
    status.phase === "running"
      ? ("stop" as const)
      : status.phase === "stopped"
        ? ("resume" as const)
        : status.phase === "finished" && failed
          ? ("retry" as const)
          : undefined;
  return {
    active,
    failed,
    label,
    stage,
    icon: active
      ? LoaderCircle
      : status.phase === "stopped"
        ? CirclePause
        : failed
          ? CircleAlert
          : CircleCheck,
    action,
    listAction:
      status.phase === "stopping"
        ? "正在停止…"
        : action
          ? `${{ stop: "停止", resume: "继续", retry: "重试" }[action]}${stage}`
          : "",
  };
}

type ProcessingProps = {
  item: Material;
  library: PersonalMaterials;
  onClose: () => void;
  onOpen: (item: Material) => void;
};

export function latestProcessingMaterial(
  item: Material,
  library: PersonalMaterials,
) {
  return (
    library.items.find(
      (record) =>
        record.id === item.id && record.currentVersion === item.currentVersion,
    ) ?? item
  );
}

export function ProcessingStatusLine({
  status,
}: {
  status: MaterialProcessing;
}) {
  const ui = processingPresentation(status);
  const Icon = ui.icon;
  return (
    <span className={styles.statusLine}>
      <Icon
        aria-hidden="true"
        className={
          ui.active
            ? styles.spinner
            : ui.failed
              ? styles.failedIcon
              : status.phase === "finished"
                ? styles.successIcon
                : undefined
        }
      />
      {ui.label}
    </span>
  );
}

/** 上传窗口和资料列表共用同一份状态、文案和操作。 */
export function MaterialProcessingContent({
  item,
  library,
  onClose,
  onOpen,
}: ProcessingProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const record = latestProcessingMaterial(item, library);
  const status = record.availability?.processing;
  if (!status) {
    const ready =
      record.version.status === "ready" &&
      record.availability?.readerAvailable !== false;
    return (
      <>
        <div className={styles.body}>
          <p className={styles.ocrName}>
            <FileLabel value={record.title} />
          </p>
          <p role="status">
            {record.version.error || (ready ? "资料可以打开" : "正在读取资料…")}
          </p>
        </div>
        <footer className={styles.actions}>
          {ready ? (
            <button className={styles.primary} onClick={() => onOpen(record)}>
              打开资料
            </button>
          ) : (
            <button onClick={onClose}>关闭</button>
          )}
        </footer>
      </>
    );
  }
  const ui = processingPresentation(status);
  async function control(action: "stop" | "resume" | "retry") {
    setBusy(true);
    setFailure("");
    try {
      await library.controlProcessing(record, action);
    } catch (problem) {
      setFailure(
        problem instanceof Error ? problem.message : "操作失败，请重试。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <section
        className={`${styles.body} ${styles.progressSection}`}
        aria-label="解析进度"
      >
        <p className={styles.ocrName}>
          <FileLabel value={record.title} />
        </p>
        <p className={styles.progressHeading} role="status">
          <ProcessingStatusLine status={status} />
        </p>
        {status.total > 0 && (
          <progress
            max={status.total}
            value={status.completed.length}
            aria-label="已解析页数"
          />
        )}
        {(failure || status.error || library.error) && (
          <p role="alert" className={styles.error}>
            {failure || status.error || library.error}
          </p>
        )}
        {!ui.active && Object.keys(status.failures).length > 0 && (
          <details className={styles.failureDetails}>
            <summary>失败页</summary>
            <ul>
              {Object.entries(status.failures).map(([page, reason]) => (
                <li key={page}>
                  第 {page} 页 · {reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      <footer className={styles.actions}>
        {ui.active ? (
          <>
            <button
              type="button"
              disabled={busy || status.phase === "stopping"}
              onClick={() => void control("stop")}
            >
              停止{ui.stage}
            </button>
            {status.phase === "running" && (
              <button
                className={styles.primary}
                type="button"
                onClick={onClose}
              >
                后台解析
              </button>
            )}
          </>
        ) : (
          <>
            {ui.listAction && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void control(status.phase === "stopped" ? "resume" : "retry")
                }
              >
                {ui.listAction}
              </button>
            )}
            {status.ready && (
              <button
                type="button"
                className={styles.primary}
                onClick={() => onOpen(record)}
              >
                打开资料
              </button>
            )}
          </>
        )}
      </footer>
    </>
  );
}

export function MaterialProcessingDialog(props: ProcessingProps) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.dialog} aria-describedby={undefined}>
          <div className={styles.heading}>
            <Dialog.Title>
              <ScanText aria-hidden="true" /> 解析资料
            </Dialog.Title>
            <Dialog.Close className={styles.close} aria-label="关闭解析进度">
              <X aria-hidden="true" />
            </Dialog.Close>
          </div>
          <MaterialProcessingContent {...props} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import { SidebarToggle } from "../components/SidebarLayout";
import { ResourceUnavailable } from "../refresh/ResourceUnavailable";
import { dataRefresh } from "../refresh/coordinator";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, FileText, ScanText, Search } from "lucide-react";
import type { MaterialLocation, LearningLocation } from "@solvemate/contracts";
import type { PersonalMaterials } from "./useMaterials";
import { makeMaterialReference } from "./reference";
import type { ReadingPositionState, ReadingScroll } from "../reading/state";
import { pdfPageLabel, type SelectedText } from "../reading/text-selection";
import { PdfPage } from "./PdfPage";
import { PdfControls } from "./PdfControls";
import { materialApi } from "./api";
import { readingDocumentKey } from "../reading/state";
import { useMaterialVersion } from "./useMaterialVersion";
import {
  MaterialProcessingDialog,
  processingPresentation,
} from "./MaterialProcessingDialog";
import styles from "./MaterialReader.module.css";

export function MaterialReader({
  library,
  location,
  onChange,
  onBack,
  onPageScroll,
  continuous,
  onContinuousChange,
  position,
  zoom,
  onZoomChange,
  referenceLinks,
  renderHeader,
  tabbed = false,
  resolvedVersion,
}: {
  referenceLinks?: ReactNode;
  renderHeader?: (actions?: ReactNode) => ReactNode;
  tabbed?: boolean;
  resolvedVersion?: ReturnType<typeof useMaterialVersion>;
  library: PersonalMaterials;
  location: MaterialLocation | null;
  onBack: () => void;
  onChange: (location: MaterialLocation) => void;
  onPageScroll: (location: LearningLocation, scroll: ReadingScroll) => void;
  continuous: boolean;
  onContinuousChange: (continuous: boolean) => void;
  position: ReadingPositionState;
  zoom: number;
  onZoomChange: (zoom: number) => void;
}) {
  const materialId = location?.materialId ?? "";
  const contentVersion = location?.contentVersion ?? "";
  const documentKey = location ? readingDocumentKey(location) : "";
  const [findDocument, setFindDocument] = useState("");
  const [findText, setFindText] = useState({ key: "", query: "" });
  const findOpen = !!documentKey && findDocument === documentKey;
  function setFind(open: boolean) {
    setFindDocument(open ? documentKey : "");
    setFindText({ key: documentKey, query: "" });
  }
  const fallbackVersion = useMaterialVersion(
    library.items,
    resolvedVersion ? null : location,
  );
  const { material: selected, error: versionError } =
    resolvedVersion ?? fallbackVersion;
  const ready =
    selected?.version.status === "ready" &&
    selected.availability?.readerAvailable !== false;
  const pageCount = selected?.version.pageCount ?? 1;
  const [progressKey, setProgressKey] = useState("");
  const [redoError, setRedoError] = useState<{
    key: string;
    message: string;
  }>();
  const [startingRedo, setStartingRedo] = useState(false);
  const [stopKey, setStopKey] = useState("");
  const ocr = selected?.availability?.processing;
  const readerRevision = selected?.version.readerAssetId;
  const [requestedPage, setRequestedPage] = useState<{
    key: string;
    page: number;
    revision: string | null | undefined;
  }>();
  const request =
    requestedPage?.key === documentKey ? requestedPage : undefined;
  const startingPage = startingRedo ? request?.page : undefined;
  const activeRedoPage = ocr?.redoPage ?? startingPage;
  const stoppingRedo = stopKey === documentKey || ocr?.phase === "stopping";
  const redoResult =
    request && ocr?.redoResult?.page === request.page && !activeRedoPage
      ? ocr.redoResult
      : undefined;
  const recognitionError =
    (redoError?.key === documentKey ? redoError.message : undefined) ||
    redoResult?.error;
  const recognitionResult =
    request && !activeRedoPage && !recognitionError
      ? redoResult?.outcome === "stopped"
        ? `已停止识别第 ${request.page} 页文字`
        : redoResult?.outcome === "finished"
          ? request.revision !== readerRevision
            ? `第 ${request.page} 页文字已更新`
            : `第 ${request.page} 页没有检测到需要补充的文字。`
          : undefined
      : undefined;
  useEffect(() => {
    if (!recognitionResult) return;
    const timer = window.setTimeout(() => {
      setRequestedPage((previous) =>
        previous === request ? undefined : previous,
      );
    }, 3200);
    return () => window.clearTimeout(timer);
  }, [recognitionResult, request]);
  async function redoPage(pageNumber: number) {
    if (!selected || startingRedo) return;
    setStartingRedo(true);
    setRedoError(undefined);
    setRequestedPage({
      key: documentKey,
      page: pageNumber,
      revision: readerRevision,
    });
    try {
      await library.controlProcessing(selected, "redo", pageNumber);
    } catch (error) {
      setRedoError({
        key: documentKey,
        message: error instanceof Error ? error.message : "未能重新识别此页。",
      });
    } finally {
      setStartingRedo(false);
    }
  }
  async function stopRecognition() {
    if (!selected || stoppingRedo) return;
    setStopKey(documentKey);
    setRedoError(undefined);
    try {
      await library.controlProcessing(selected, "stop");
    } catch (error) {
      setRedoError({
        key: documentKey,
        message: error instanceof Error ? error.message : "未能停止识别。",
      });
    } finally {
      setStopKey((key) => (key === documentKey ? "" : key));
    }
  }
  const loadPdf = useCallback(
    (retry: boolean) =>
      materialApi.reader({ materialId, contentVersion }, retry, readerRevision),
    [materialId, contentVersion, readerRevision],
  );
  function quote(selection: SelectedText) {
    if (!selected || !location)
      throw new Error("资料不可用，请重新打开后再选择内容。");
    const page = selection.pageNumber ?? location.pageNumber!;
    const reference = makeMaterialReference(
      selected,
      { ...location, pageNumber: page },
      selection.text,
    );
    reference.title = `${selected.title} · ${pdfPageLabel(page, selection.endPageNumber)}`;
    return reference;
  }

  const findButton = ready && location && (
    <button
      className={styles.searchTrigger}
      type="button"
      aria-label="在资料中查找"
      title="在资料中查找"
      aria-pressed={findOpen}
      onClick={() => setFind(!findOpen)}
    >
      <Search aria-hidden="true" />
    </button>
  );

  return (
    <section
      className={styles.reader}
      aria-label="学习资料阅读栏"
      data-study-area="reading"
    >
      {renderHeader?.(findButton) ?? (
        <header className={styles.toolbar}>
          <SidebarToggle />
          <button
            className={styles.back}
            type="button"
            aria-label="返回学习资料列表"
            title="返回学习资料列表"
            onClick={onBack}
          >
            <ArrowLeft aria-hidden="true" />
            <span>学习资料</span>
          </button>
          <span className={styles.documentTitle} title={selected?.title}>
            {selected?.title ?? "资料不可用"}
          </span>
          {findButton}
        </header>
      )}
      {!selected ? (
        <ResourceUnavailable
          message={
            versionError ||
            library.error ||
            "资料不在当前列表中，请重新读取或返回列表。"
          }
          onBack={onBack}
        />
      ) : !ready ? (
        <div className={styles.empty}>
          <FileText aria-hidden="true" />
          <h2>{selected.title}</h2>
          <p role={selected.version.status === "failed" ? "alert" : "status"}>
            {ocr
              ? processingPresentation(ocr).label
              : selected.availability?.error ||
                selected.version.error ||
                (selected.version.mediaType === "application/pdf"
                  ? "原件已保存，正在读取 PDF…"
                  : "原件已保存，正在转换课件…")}
          </p>
          {selected.availability?.error && (
            <button
              onClick={() => void dataRefresh.refresh(undefined, false, true)}
            >
              重新读取
            </button>
          )}
          {ocr && (
            <>
              <button type="button" onClick={() => setProgressKey(documentKey)}>
                查看解析进度
              </button>
            </>
          )}
          {!ocr &&
            (selected.version.status === "failed" ||
              (selected.availability?.readerAvailable === false &&
                selected.availability?.originalAvailable)) && (
              <button onClick={() => void library.retry(selected.id)}>
                重试处理
              </button>
            )}
        </div>
      ) : (
        location && (
          <>
            {selected.availability?.error && (
              <p role="alert">{selected.availability.error}</p>
            )}
            <PdfPage
              documentKey={documentKey}
              historyNotice={
                selected.deletedAt != null
                  ? "该资料已从资料库删除，当前显示历史内容。"
                  : selected.currentVersion !== contentVersion
                    ? "正在阅读历史版本"
                    : undefined
              }
              readerRevision={readerRevision ?? undefined}
              annotationTarget={{ materialId, contentVersion }}
              onRedoPage={
                selected.source === "personal" &&
                selected.deletedAt == null &&
                selected.currentVersion === selected.version.contentVersion
                  ? redoPage
                  : undefined
              }
              redoBusy={
                startingRedo ||
                ocr?.phase === "running" ||
                ocr?.phase === "stopping"
              }
              findOpen={findOpen}
              onFindChange={setFind}
              findQuery={findText.key === documentKey ? findText.query : ""}
              onFindQuery={(query) => setFindText({ key: documentKey, query })}
              pageNumber={location.pageNumber!}
              load={loadPdf}
              zoom={zoom}
              onZoomChange={onZoomChange}
              onSelection={quote}
              position={position}
              continuous={continuous}
              onPageChange={(pageNumber) =>
                onChange({ ...location, pageNumber })
              }
              onPageScroll={(pageNumber, scroll) =>
                onPageScroll({ ...location, pageNumber }, scroll)
              }
            />
            {(activeRedoPage || recognitionResult || recognitionError) && (
              <div className={styles.ocrStatus}>
                {activeRedoPage && (
                  <>
                    <div className={styles.ocrStatusRow}>
                      <span role="status">
                        <ScanText aria-hidden="true" /> 正在识别第{" "}
                        {activeRedoPage} 页文字
                      </span>
                      <button
                        type="button"
                        disabled={!!startingPage || stoppingRedo}
                        onClick={() => void stopRecognition()}
                      >
                        {stoppingRedo ? "正在停止…" : "停止识别"}
                      </button>
                    </div>
                    <div
                      className={styles.ocrTrack}
                      role="progressbar"
                      aria-label={`第 ${activeRedoPage} 页文字识别进度`}
                    />
                  </>
                )}
                {recognitionResult && (
                  <span role="status">{recognitionResult}</span>
                )}
                {recognitionError && (
                  <div className={styles.ocrStatusRow}>
                    <span role="alert">{recognitionError}</span>
                    {request && !activeRedoPage && (
                      <button
                        type="button"
                        onClick={() => void redoPage(request.page)}
                      >
                        重试
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            <PdfControls
              compact={tabbed}
              referenceLinks={referenceLinks}
              pageNumber={location.pageNumber!}
              pageCount={pageCount}
              continuous={continuous}
              onContinuousChange={onContinuousChange}
              onPageChange={(pageNumber) =>
                onChange({ ...location, pageNumber })
              }
              zoom={zoom}
              onZoomChange={onZoomChange}
            />
          </>
        )
      )}
      {selected && ocr && progressKey === documentKey && (
        <MaterialProcessingDialog
          item={selected}
          library={library}
          onClose={() => setProgressKey("")}
          onOpen={() => setProgressKey("")}
        />
      )}
    </section>
  );
}

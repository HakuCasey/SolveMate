import { SidebarToggle } from "../components/SidebarLayout";
import { QuestionReader } from "./QuestionReader";
import { ResourceUnavailable } from "../refresh/ResourceUnavailable";
import { dataRefresh } from "../refresh/coordinator";
import {
  useCallback,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";
import { ArrowLeft, FileText, Search } from "lucide-react";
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
  onPositionChange,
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
  onPositionChange: Dispatch<SetStateAction<ReadingPositionState>>;
  zoom: number;
  onZoomChange: (zoom: number) => void;
}) {
  const materialId = location?.materialId ?? "";
  const contentVersion = location?.contentVersion ?? "";
  const documentKey = location ? readingDocumentKey(location) : "";
  const [findDocument, setFindDocument] = useState("");
  const findOpen = !!documentKey && findDocument === documentKey;
  const loadPdf = useCallback(
    (retry: boolean) =>
      materialApi.reader({ materialId, contentVersion }, retry),
    [materialId, contentVersion],
  );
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
  function quote(selection: SelectedText) {
    if (!selected || !location)
      throw new Error("资料不可用，请重新打开后再选择内容。");
    const page = selection.pageNumber ?? location.pageNumber!;
    const reference = makeMaterialReference(
      selected,
      { ...location, pageNumber: page },
      selection.text,
      "selection",
    );
    reference.title = `${selected.title} · ${pdfPageLabel(page, selection.endPageNumber)}`;
    return reference;
  }

  if (selected?.kind === "questions" && location)
    return (
      <QuestionReader
        material={selected}
        location={location}
        onChange={onChange}
        onBack={onBack}
        position={position}
        onPositionChange={onPositionChange}
        header={renderHeader?.()}
        referenceLinks={referenceLinks}
      />
    );

  const findButton = ready && location && (
    <button
      className={styles.searchTrigger}
      type="button"
      aria-label="在资料中查找"
      title="在资料中查找"
      aria-pressed={findOpen}
      onClick={() => setFindDocument(findOpen ? "" : documentKey)}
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
            {selected.availability?.error ||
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
          {(selected.version.status === "failed" ||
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
            {selected.deletedAt != null && (
              <p role="status">该资料已从资料库删除，当前显示历史内容。</p>
            )}
            {selected.currentVersion !== contentVersion && (
              <p role="status">正在阅读历史版本</p>
            )}
            {selected.availability?.error && (
              <p role="alert">{selected.availability.error}</p>
            )}
            <PdfPage
              documentKey={documentKey}
              annotationTarget={{ materialId, contentVersion }}
              findOpen={findOpen}
              onFindChange={(open) => setFindDocument(open ? documentKey : "")}
              pageNumber={location.pageNumber!}
              load={loadPdf}
              zoom={zoom}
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
    </section>
  );
}

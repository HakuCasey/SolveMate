import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { localEngine } from "@embedpdf/engine";
import { actionsPlugin } from "@embedpdf/react/actions";
import { interactionPlugin } from "@embedpdf/react/interaction";
import { LinkLayer, linkPlugin } from "@embedpdf/react/link";
import { SearchLayer, searchPlugin } from "@embedpdf/react/search";
import {
  RenderLayer,
  renderPlugin,
  usePictureState,
} from "@embedpdf/react/render";
import { DocumentGate, usePageList, Viewer } from "@embedpdf/react/runtime";
import {
  SelectionClipboard,
  SelectionHandles,
  SelectionLayer,
  SelectionMenu,
  selectionPlugin,
  useSelection,
  useSelectionEvent,
} from "@embedpdf/react/selection";
import {
  Scrollbar,
  Stage,
  stagePlugin,
  useScrollMetrics,
  useStage,
  useStageEvent,
} from "@embedpdf/react/stage";
import type { ReadingReference } from "@solvemate/contracts";
import type { SelectedText } from "../reading/text-selection";
import type { ReadingPositionState, ReadingScroll } from "../reading/state";
import { SelectionActionButtons } from "../reading/SelectionActionButtons";
import {
  useSelectionActions,
  type SelectionAction,
} from "../reading/SelectionActions";
import { WheelPaging } from "./wheel-paging";
import { PdfFind } from "./PdfFind";
import { PdfMarkupActions, PdfMarkupLayer, usePdfMarkup } from "./PdfMarkup";
import type { AnnotationTarget, PdfAnnotation } from "./pdf-annotations";
import { logError } from "../logger";
import styles from "./MaterialReader.module.css";
import actionStyles from "../reading/SelectionAction.module.css";

interface Props {
  documentKey: string;
  annotationTarget: AnnotationTarget;
  findOpen: boolean;
  onFindChange: (open: boolean) => void;
  pageNumber: number;
  load: (retry: boolean) => Promise<{ blob: Blob; warning: string }>;
  zoom: number;
  continuous: boolean;
  onPageChange: (pageNumber: number) => void;
  onPageScroll: (pageNumber: number, scroll: ReadingScroll) => void;
  onSelection: (selection: SelectedText) => ReadingReference;
  position: ReadingPositionState;
}

const engine = localEngine();
const plugins = [
  interactionPlugin({ defaultTool: "pointer" }),
  actionsPlugin(),
  stagePlugin({
    padding: 0,
    gap: { px: 12 },
    scrollBehavior: "instant",
    fitAlign: { x: "center", y: "start" },
    arrivalAlign: { x: "center", y: "start" },
    // 缩放比例仍由阅读栏的显示菜单统一管理。
    zoomGestures: false,
    responsive: [],
  }),
  renderPlugin(),
  selectionPlugin(),
  searchPlugin(),
  linkPlugin(),
];

/** 应用持有版本、页码和滚动位置，阅读器只负责当前资料的显示与选段。 */
export function PdfPage(props: Props) {
  return <PdfDocument key={props.documentKey} {...props} />;
}

function PdfDocument(props: Props) {
  const [attempt, setAttempt] = useState(0);
  return (
    <PdfDocumentAttempt
      key={attempt}
      {...props}
      retry={attempt > 0}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}

function PdfDocumentAttempt({
  retry,
  onRetry,
  ...props
}: Props & { retry: boolean; onRetry: () => void }) {
  const [warning, setWarning] = useState("");
  const [error, setError] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const [initialDocuments] = useState(() => [
    {
      source: async () => {
        try {
          const result = await props.load(retry);
          setWarning(result.warning);
          return {
            kind: "bytes" as const,
            bytes: new Uint8Array(await result.blob.arrayBuffer()),
          };
        } catch (failure) {
          setError(
            failure instanceof Error ? failure.message : "无法读取资料。",
          );
          throw failure;
        }
      },
    },
  ]);

  const opening = (
    <div className={styles.pdfStatus} role="status">
      正在打开 PDF…
    </div>
  );
  function failed(message: string) {
    return (
      <div className={styles.pdfStatus} role="alert">
        {error || message}
        <button type="button" onClick={onRetry}>
          重试显示
        </button>
      </div>
    );
  }
  return (
    <>
      {warning && (
        <p className={styles.warning} role="status">
          {warning}
        </p>
      )}
      <div
        ref={viewport}
        className={styles.pdfHost}
        aria-label={`资料第 ${props.pageNumber} 页`}
      >
        <Viewer
          engine={engine}
          plugins={plugins}
          initialDocuments={initialDocuments}
          fallback={opening}
          renderError={(failure) => {
            logError("Failed to initialize the PDF reader.", failure);
            return failed("PDF 阅读器启动失败。");
          }}
        >
          <DocumentGate
            fallback={opening}
            locked={() => failed("此 PDF 需要密码，请导入解锁后的文件。")}
            error={(document) => {
              logError("Failed to open the PDF.", document.error);
              return failed("PDF 无法打开。");
            }}
          >
            <PdfStage {...props} viewport={viewport} onRetry={onRetry} />
          </DocumentGate>
        </Viewer>
      </div>
    </>
  );
}

function PdfStage({
  viewport,
  onRetry,
  ...props
}: Props & {
  viewport: RefObject<HTMLDivElement | null>;
  onRetry: () => void;
}) {
  const stage = useStage();
  const markup = usePdfMarkup(props.annotationTarget);
  const selection = useSelection();
  const scrollMetrics = useScrollMetrics();
  const metrics = useRef(scrollMetrics);
  const latest = useRef(props);
  const applied = useRef({ page: 0, width: 0, zoom: 0, continuous: false });
  const frame = useRef(0);
  const pendingBottom = useRef(false);
  const restoring = useRef(false);

  function restoreView() {
    const { pageNumber, continuous, zoom, position } = latest.current;
    const { width } = stage.getViewportSize();
    if (width <= 0) return;
    const previous = applied.current;
    if (
      previous.page === pageNumber &&
      previous.width === width &&
      previous.zoom === zoom &&
      previous.continuous === continuous
    )
      return;

    cancelAnimationFrame(frame.current);
    restoring.current = true;
    applied.current = { page: pageNumber, width, zoom, continuous };
    stage.updateSettings({ flow: continuous ? "continuous" : "paged" });
    stage.goToPage(pageNumber - 1);
    stage.zoomTo({ pageWidth: width * zoom });
    stage.goToPage(pageNumber - 1);
    stage.scrollTo({ left: position.scroll.left * zoom });
    if (pendingBottom.current) {
      stage.scrollTo({ top: Number.MAX_SAFE_INTEGER });
      pendingBottom.current = false;
    } else if (position.scroll.top > 0) {
      stage.scrollBy({ top: position.scroll.top * zoom });
    }
    restoring.current = false;
  }

  useLayoutEffect(() => {
    latest.current = props;
    metrics.current = scrollMetrics;
    restoreView();
  });
  useStageEvent((api) => api.onViewportChanged, restoreView);
  useStageEvent(
    (api) => api.onCameraChanged,
    () => {
      if (restoring.current || !applied.current.width) return;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const { zoom, continuous, onPageChange, onPageScroll } = latest.current;
        // 连续阅读以视口顶部的可见页为准。余量仍按应用原有的缩放倍率保存。
        const box = continuous
          ? stage.listVisiblePages().find((page) => page.visibleRect.height > 0)
          : stage.getPageBox(stage.getCurrentPageIndex());
        if (!box) return;
        const page = box.pageIndex + 1;
        const left = metrics.current.scrollLeft;
        const top = Math.max(0, -box.screenY);
        applied.current.page = page;
        onPageScroll(page, { left: left / zoom, top: top / zoom });
        if (latest.current.pageNumber !== page) onPageChange(page);
      });
    },
  );

  const touch = useRef<{
    y: number;
    at: number;
    top: boolean;
    bottom: boolean;
  } | null>(null);
  const turnPage = useCallback(
    (page: number, previousBottom: boolean) => {
      if (page < 1 || page > stage.getPageCount()) return;
      pendingBottom.current = previousBottom;
      const state = latest.current;
      state.onPageScroll(page, {
        left: metrics.current.scrollLeft / state.zoom,
        top: 0,
      });
      state.onPageChange(page);
    },
    [stage],
  );

  useEffect(() => {
    const node = viewport.current!;
    const wheel = new WheelPaging();
    function onWheel(event: WheelEvent) {
      if (latest.current.continuous) return;
      const page = stage.getCurrentPageIndex() + 1;
      const result = wheel.handle(
        event,
        metrics.current,
        page,
        stage.getPageCount(),
      );
      if (result.consume) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (result.page !== page) turnPage(result.page, result.page < page);
    }
    node.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      cancelAnimationFrame(frame.current);
      node.removeEventListener("wheel", onWheel, true);
    };
  }, [stage, viewport, turnPage]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      props.onFindChange(true);
      return;
    }
    if (event.key === "Escape") {
      selection.clear();
      return;
    }
    if (
      event.target !== event.currentTarget &&
      (event.target as Element).closest("button, a, input, textarea")
    )
      return;
    const downward = event.key === "ArrowDown" || event.key === "PageDown";
    const upward = event.key === "ArrowUp" || event.key === "PageUp";
    if (!downward && !upward) return;
    event.preventDefault();
    const { scrollTop, clientHeight, scrollHeight } = metrics.current;
    const atEdge = downward
      ? scrollTop + clientHeight >= scrollHeight - 2
      : scrollTop <= 2;
    if (!props.continuous && atEdge) {
      if (!event.repeat)
        turnPage(stage.getCurrentPageIndex() + (downward ? 2 : 0), upward);
    } else {
      const step = event.key.startsWith("Page") ? clientHeight * 0.9 : 40;
      stage.scrollBy({ top: downward ? step : -step });
    }
  }

  return (
    <div
      className={styles.pdfViewport}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (
          !(event.target as Element).closest(
            "button, a, input, textarea, label",
          )
        )
          event.currentTarget.focus({ preventScroll: true });
      }}
      onTouchStart={(event) => {
        const finger = event.touches.length === 1 ? event.touches[0] : null;
        const { scrollTop, clientHeight, scrollHeight } = metrics.current;
        touch.current =
          !props.continuous && finger && !selection.hasSelection()
            ? {
                y: finger.clientY,
                at: performance.now(),
                top: scrollTop <= 2,
                bottom: scrollTop + clientHeight >= scrollHeight - 2,
              }
            : null;
      }}
      onTouchCancel={() => {
        touch.current = null;
      }}
      onTouchEnd={(event) => {
        const start = touch.current;
        const finger = event.changedTouches[0];
        touch.current = null;
        if (
          !start ||
          !finger ||
          selection.hasSelection() ||
          performance.now() - start.at > 600
        )
          return;
        const delta = start.y - finger.clientY;
        const page = stage.getCurrentPageIndex() + 1;
        if (delta > 50 && start.bottom) turnPage(page + 1, false);
        if (delta < -50 && start.top) turnPage(page - 1, true);
      }}
      tabIndex={0}
    >
      <SelectionClipboard target={viewport} />
      {props.findOpen && (
        <PdfFind
          onClose={() => {
            props.onFindChange(false);
            viewport.current
              ?.querySelector<HTMLElement>(`.${styles.pdfViewport}`)
              ?.focus();
          }}
        />
      )}
      <Stage
        className={styles.pdfStage}
        overlay={
          <>
            <Scrollbar axis="y" />
            <Scrollbar axis="x" />
            <SelectionHandles />
            <SelectionMenu>
              <PdfSelectionActions
                makeReference={props.onSelection}
                markup={
                  <PdfMarkupActions
                    onAdd={markup.start}
                    disabled={markup.saving}
                  />
                }
              />
            </SelectionMenu>
          </>
        }
      >
        {({ pageIndex }) => (
          <PdfPaper
            pageNumber={pageIndex + 1}
            onRetry={onRetry}
            marks={markup.items}
            onEditMark={markup.edit}
          />
        )}
      </Stage>
      {markup.loadError && (
        <p className={styles.pdfMarkupNotice} role="status">
          {markup.loadError}{" "}
          <button type="button" onClick={() => void markup.reload()}>
            重试标注
          </button>
        </p>
      )}
      {markup.editor}
    </div>
  );
}

function PdfPaper({
  pageNumber,
  onRetry,
  marks,
  onEditMark,
}: {
  pageNumber: number;
  onRetry: () => void;
  marks: PdfAnnotation[];
  onEditMark: (mark: PdfAnnotation) => void;
}) {
  const { status, slow } = usePictureState();
  return (
    <div className={styles.pdfPaper} data-pdf-page={pageNumber}>
      <RenderLayer />
      {marks.length > 0 && <PdfMarkupLayer marks={marks} onEdit={onEditMark} />}
      <SearchLayer />
      <SelectionLayer />
      <LinkLayer />
      {status === "loading" && slow && (
        <div className={styles.pdfStatus} role="status">
          正在显示第 {pageNumber} 页…
        </div>
      )}
      {status === "error" && (
        <div className={styles.pdfStatus} role="alert">
          此页显示失败。
          <button type="button" onClick={onRetry}>
            重试显示
          </button>
        </div>
      )}
    </div>
  );
}

function PdfSelectionActions({
  makeReference,
  markup,
}: {
  makeReference: Props["onSelection"];
  markup: React.ReactNode;
}) {
  const selection = useSelection();
  const actions = useSelectionActions();
  const pages = usePageList();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useSelectionEvent(
    (api) => api.onCommitted,
    () => setError(""),
  );

  async function add(action: SelectionAction) {
    const range = selection.getRange();
    if (!range || request.current) return;
    const selected = selection.listSelectedPages();
    const pageNumber =
      pages.findIndex(
        (page) => page.ref.objectNumber === selected[0]?.objectNumber,
      ) + 1;
    const endPageNumber =
      pages.findIndex(
        (page) => page.ref.objectNumber === selected.at(-1)?.objectNumber,
      ) + 1;
    const current = new AbortController();
    request.current = current;
    setPending(true);
    setError("");
    try {
      const text = await selection.readText({ signal: current.signal });
      if (current.signal.aborted || selection.getRange() !== range) return;
      if (!text.trim() || !pageNumber)
        throw new Error("未读到选中的文字，请重新选择。");
      const reference = makeReference({ text, pageNumber, endPageNumber });
      (action === "chat" ? actions.onChat : actions.onNote)(reference);
      selection.clear();
    } catch (failure) {
      if (!current.signal.aborted)
        setError(
          failure instanceof Error ? failure.message : "添加失败，请重试。",
        );
    } finally {
      request.current = null;
      if (!current.signal.aborted) setPending(false);
    }
  }

  return (
    <div className={`${actionStyles.action} ${actionStyles.anchored}`}>
      <SelectionActionButtons
        onAdd={(action) => void add(action)}
        disabled={pending}
        error={error}
      />
      {markup}
    </div>
  );
}

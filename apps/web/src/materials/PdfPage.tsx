import { primaryVisiblePage } from "./visible-page";
import { ContextMenu } from "radix-ui";
import { History, ScanText } from "lucide-react";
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
import { pdfWheelZoom } from "../reading/zoom";
import { PdfFind } from "./PdfFind";
import { PdfMarkupActions, PdfMarkupLayer, usePdfMarkup } from "./PdfMarkup";
import { PdfTranslationPopover } from "./PdfTranslationPopover";
import {
  maxTranslationLength,
  SelectionTranslation,
} from "./selection-translation";
import type { AnnotationTarget, PdfAnnotation } from "./pdf-annotations";
import { logError } from "../logger";
import styles from "./MaterialReader.module.css";
import menu from "./MaterialActions.module.css";
import actionStyles from "../reading/SelectionAction.module.css";

interface Props {
  documentKey: string;
  annotationTarget: AnnotationTarget;
  readerRevision?: string;
  historyNotice?: string;
  onRedoPage?: (page: number) => void;
  redoBusy?: boolean;
  findOpen: boolean;
  findQuery: string;
  onFindQuery: (query: string) => void;
  onFindChange: (open: boolean) => void;
  pageNumber: number;
  load: (retry: boolean) => Promise<{ blob: Blob; warning: string }>;
  zoom: number;
  onZoomChange: (zoom: number) => void;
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
    // 菜单与滚轮共用应用保存的缩放比例，关闭阅读器自己的第二套手势状态。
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
  return (
    <PdfDocument
      key={`${props.documentKey}/${props.readerRevision ?? ""}`}
      {...props}
    />
  );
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
  const actions = useSelectionActions();
  const stageViewport = useRef<HTMLDivElement>(null);
  const [translation, setTranslation] = useState<{
    reference: ReadingReference;
    bounds: DOMRect;
    boundary: HTMLElement;
    session: SelectionTranslation;
  } | null>(null);
  const scrollMetrics = useScrollMetrics();
  const metrics = useRef(scrollMetrics);
  const latest = useRef(props);
  const applied = useRef({ page: 0, width: 0, zoom: 0, continuous: false });
  const frame = useRef(0);
  const pendingBottom = useRef(false);
  const restoring = useRef(false);
  const zoomFrame = useRef(0);
  const wheelZoom = useRef<{
    zoom: number;
    around: { x: number; y: number };
  } | null>(null);

  function openTranslation(reference: ReadingReference) {
    const anchor = selection.getAnchor();
    const boundary = stageViewport.current;
    const rect = anchor && stage.pageRectToViewport(anchor.page, anchor.bounds);
    if (!boundary || !rect) throw new Error("选段位置已变化，请重新选择。");
    if (reference.content.trim().length > maxTranslationLength)
      throw new Error("选段超过 4000 个字符，请缩短后再翻译。");
    const viewportBounds = boundary.getBoundingClientRect();
    const bounds = new DOMRect(
      viewportBounds.left + rect.x,
      viewportBounds.top + rect.y,
      rect.width,
      rect.height,
    );
    const session = new SelectionTranslation(reference.content);
    setTranslation({ reference, bounds, boundary, session });
    void session.submit(false);
  }

  function closeTranslation() {
    if (!translation) return;
    translation.session.close();
    setTranslation(null);
    selection.clear();
  }

  useEffect(() => () => translation?.session.close(), [translation]);

  function reportScroll(endOnly = false) {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const { zoom, continuous, onPageChange, onPageScroll } = latest.current;
      const { scrollLeft, scrollTop, scrollHeight, clientHeight } =
        metrics.current;
      // 短的末页可能永远到不了视口顶部，滚到底时以最后一页为准。
      const atDocumentEnd =
        continuous &&
        scrollTop > 0 &&
        scrollTop + clientHeight >= scrollHeight - 1;
      if (endOnly && !atDocumentEnd) return;
      const box = atDocumentEnd
        ? stage.getPageBox(stage.getPageCount() - 1)
        : continuous
          ? primaryVisiblePage(stage.listVisiblePages())
          : stage.getPageBox(stage.getCurrentPageIndex());
      if (!box) return;
      const page = box.pageIndex + 1;
      applied.current.page = page;
      onPageScroll(page, {
        left: scrollLeft / zoom,
        top: Math.max(0, -box.screenY) / zoom,
      });
      if (latest.current.pageNumber !== page) onPageChange(page);
    });
  }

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
    if (
      previous.page === pageNumber &&
      previous.width === width &&
      previous.continuous === continuous
    ) {
      // 缩放沿用当前相机位置；不能再跳页、恢复旧偏移，否则鼠标锚点会被覆盖。
      // pageWidth 属于适应宽度设置，不应用 around；相对缩放才会固定视口锚点。
      stage.zoomBy(
        zoom / previous.zoom,
        wheelZoom.current ? { around: wheelZoom.current.around } : undefined,
      );
      wheelZoom.current = null;
      restoring.current = false;
      reportScroll();
      return;
    }
    wheelZoom.current = null;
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
    // 恢复旧版保存的页内偏移也可能直接落在文档末尾。
    if (continuous && position.scroll.top > 0) reportScroll(true);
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
      closeTranslation();
      if (restoring.current || !applied.current.width) return;
      reportScroll();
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
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        const current = wheelZoom.current?.zoom ?? latest.current.zoom;
        const zoom = pdfWheelZoom(
          current,
          event,
          stage.getViewportSize().height,
        );
        if (zoom === current) return;
        const bounds = stageViewport.current!.getBoundingClientRect();
        wheelZoom.current = {
          zoom,
          around: {
            x: event.clientX - bounds.left,
            y: event.clientY - bounds.top,
          },
        };
        cancelAnimationFrame(zoomFrame.current);
        zoomFrame.current = requestAnimationFrame(() => {
          if (wheelZoom.current)
            latest.current.onZoomChange(wheelZoom.current.zoom);
        });
        return;
      }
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
      cancelAnimationFrame(zoomFrame.current);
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

  const reader = (
    <div
      ref={stageViewport}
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
      {(props.findOpen || props.historyNotice) && (
        <div className={styles.pdfTopOverlay}>
          {props.findOpen && (
            <PdfFind
              query={props.findQuery}
              onQuery={props.onFindQuery}
              onClose={() => {
                props.onFindChange(false);
                stageViewport.current?.focus();
              }}
            />
          )}
          {props.historyNotice && (
            <p className={styles.pdfHistoryNotice} role="status">
              <History aria-hidden="true" />
              <span>{props.historyNotice}</span>
            </p>
          )}
        </div>
      )}
      <Stage
        className={styles.pdfStage}
        overlay={
          <>
            <Scrollbar axis="y" />
            <Scrollbar axis="x" />
            {!translation && (
              <>
                <SelectionHandles />
                <SelectionMenu>
                  <PdfSelectionActions
                    makeReference={props.onSelection}
                    onTranslate={openTranslation}
                    markup={
                      <PdfMarkupActions
                        onAdd={markup.start}
                        disabled={markup.saving}
                      />
                    }
                  />
                </SelectionMenu>
              </>
            )}
          </>
        }
      >
        {({ pageIndex }) => (
          <PdfPaper
            pageNumber={pageIndex + 1}
            onRetry={onRetry}
            marks={markup.items}
            onEditMark={markup.edit}
            onRedoPage={props.onRedoPage}
            redoBusy={props.redoBusy}
          />
        )}
      </Stage>
      {markup.loadError && (
        <p className={styles.pdfMarkupNotice} role="status">
          {markup.loadError}{" "}
          <button
            type="button"
            onClick={() => void markup.reload().catch(() => undefined)}
          >
            重试标注
          </button>
        </p>
      )}
      {markup.editor}
    </div>
  );

  return (
    <>
      {reader}
      {translation && (
        <PdfTranslationPopover
          bounds={translation.bounds}
          boundary={translation.boundary}
          session={translation.session}
          onClose={closeTranslation}
          onNote={(content) => {
            actions.onNote(translation.reference, content);
            closeTranslation();
          }}
        />
      )}
    </>
  );
}

function PdfPaper({
  pageNumber,
  onRetry,
  marks,
  onEditMark,
  onRedoPage,
  redoBusy,
}: {
  pageNumber: number;
  onRetry: () => void;
  marks: PdfAnnotation[];
  onEditMark: (mark: PdfAnnotation) => void;
  onRedoPage?: Props["onRedoPage"];
  redoBusy?: boolean;
}) {
  const { status, slow } = usePictureState();
  const paper = (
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
  if (!onRedoPage) return paper;
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{paper}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className={menu.menu}
          // 菜单通过 Portal 渲染，按下时不让 PDF 选段处理器重新聚焦页内。
          onPointerDown={(event) => event.stopPropagation()}
        >
          <ContextMenu.Item
            className={menu.menuItem}
            disabled={redoBusy}
            onSelect={() => onRedoPage(pageNumber)}
          >
            <ScanText aria-hidden="true" /> 识别本页文字
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

function PdfSelectionActions({
  makeReference,
  onTranslate,
  markup,
}: {
  makeReference: Props["onSelection"];
  onTranslate: (reference: ReadingReference) => void;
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

  async function add(action: SelectionAction | "translate") {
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
      if (action === "translate") onTranslate(reference);
      else {
        (action === "chat" ? actions.onChat : actions.onNote)(reference);
        selection.clear();
      }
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
    <div
      className={`${actionStyles.action} ${actionStyles.anchored}`}
      data-ui-overlay=""
    >
      <SelectionActionButtons
        onAdd={(action) => void add(action)}
        onTranslate={() => void add("translate")}
        disabled={pending}
        error={error}
      />
      {markup}
    </div>
  );
}

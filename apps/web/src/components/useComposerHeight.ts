import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";

const initialSize = { min: 52, max: 52, content: 52 };

export function useComposerHeight(
  value: string,
  fontSize: number,
  visible: boolean,
  textarea: RefObject<HTMLTextAreaElement | null>,
) {
  const body = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(initialSize);
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  const drag = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    previousHeight: number | null;
  } | null>(null);

  const measure = useCallback(() => {
    const pane = body.current;
    const composer = form.current;
    const input = textarea.current;
    if (!pane || !composer || !input || !pane.clientHeight) return;

    const paneStyle = getComputedStyle(pane);
    const available =
      pane.clientHeight -
      parseFloat(paneStyle.paddingTop) -
      parseFloat(paneStyle.paddingBottom);
    const min = Math.ceil(parseFloat(getComputedStyle(input).minHeight));
    const controlsHeight = composer.offsetHeight - input.offsetHeight;
    const max = Math.max(
      min,
      Math.floor(Math.min(available, window.innerHeight) / 2 - controlsHeight),
    );

    // 先按最小高度测量，删除文字或变宽时也能自动缩回。
    const height = input.style.height;
    const scrollTop = input.scrollTop;
    input.style.height = "0px";
    const content = input.scrollHeight;
    input.style.height = height;
    input.scrollTop = scrollTop;
    setSize((previous) =>
      previous.min === min &&
      previous.max === max &&
      previous.content === content
        ? previous
        : { min, max, content },
    );
  }, [textarea]);

  useLayoutEffect(() => {
    if (visible) measure();
  }, [value, fontSize, visible, measure]);

  useEffect(() => {
    const pane = body.current;
    const toolbar = actions.current;
    if (!visible || !pane || !toolbar) return;
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(toolbar);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [visible, measure]);

  function clamp(height: number) {
    return Math.max(size.min, Math.min(size.max, height));
  }

  const height = clamp(manualHeight ?? size.content);

  function cancelDrag(pointerId: number) {
    const current = drag.current;
    if (current?.pointerId !== pointerId) return;
    drag.current = null;
    setManualHeight(current.previousHeight);
  }

  const separator = {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      drag.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: height,
        previousHeight: manualHeight,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (current?.pointerId !== event.pointerId) return;
      setManualHeight(
        clamp(current.startHeight + current.startY - event.clientY),
      );
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      if (drag.current?.pointerId === event.pointerId) drag.current = null;
    },
    onPointerCancel(event: PointerEvent<HTMLDivElement>) {
      cancelDrag(event.pointerId);
    },
    onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
      cancelDrag(event.pointerId);
    },
    onDoubleClick() {
      setManualHeight(null);
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (event.key === "Escape") {
        const current = drag.current;
        if (
          current &&
          event.currentTarget.hasPointerCapture(current.pointerId)
        ) {
          cancelDrag(current.pointerId);
          event.currentTarget.releasePointerCapture(current.pointerId);
        }
        return;
      }
      const next = {
        ArrowUp: height + 16,
        ArrowDown: height - 16,
        Home: size.min,
        End: size.max,
        Enter: null,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      setManualHeight(next === null ? null : clamp(next));
    },
  };

  return {
    body,
    form,
    actions,
    height,
    min: size.min,
    max: size.max,
    separator,
  };
}

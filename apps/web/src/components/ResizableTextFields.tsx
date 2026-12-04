import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from "react";
import { RotateCcw } from "lucide-react";
import {
  adjustedTextFieldSize,
  minimumTextFieldHeight,
  textFieldHeights,
  type TextFieldSizes,
} from "./useTextFieldSizes";
import styles from "./ResizableTextField.module.css";

interface TextField {
  id: string;
  label: string;
  actions?: ReactNode;
  input: ComponentPropsWithRef<"textarea">;
}

export function ResetTextFieldHeights({ layout }: { layout: TextFieldSizes }) {
  if (!layout.modified) return null;
  return (
    <button
      type="button"
      className={styles.reset}
      title="恢复默认高度"
      onClick={layout.reset}
    >
      <RotateCcw aria-hidden="true" />
      <span>恢复默认高度</span>
    </button>
  );
}

export function ResizableTextFields({
  fields,
  layout,
}: {
  fields: TextField[];
  layout: TextFieldSizes;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState({ height: 0, chrome: 0 });
  const [preview, setPreview] = useState<{ id: string; height: number }>();
  const drag = useRef<{
    pointerId: number;
    id: string;
    y: number;
    initial: number;
    height: number;
  }>(null);
  const count = fields.length;

  useLayoutEffect(() => {
    const element = group.current;
    if (!element) return;
    const controls = element.querySelectorAll<HTMLElement>(
      "[data-field-chrome]",
    );
    function measure() {
      if (!element) return;
      const gap = Number.parseFloat(getComputedStyle(element).rowGap) || 0;
      const chrome = Array.from(controls).reduce(
        (total, control) => total + control.offsetHeight,
        (count - 1) * gap,
      );
      const height = element.clientHeight;
      setMetrics((previous) =>
        previous.height === height && previous.chrome === chrome
          ? previous
          : { height, chrome },
      );
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    controls.forEach((control) => observer.observe(control));
    measure();
    return () => observer.disconnect();
  }, [count]);

  const minimum = minimumTextFieldHeight;
  const sizes = preview
    ? adjustedTextFieldSize(layout.sizes, preview.id, preview.height)
    : layout.sizes;
  const { heights, maximum } = textFieldHeights(
    fields.map(({ id }) => id),
    metrics.height - metrics.chrome,
    sizes,
  );
  const clamp = (height: number) =>
    Math.max(minimum, Math.min(maximum, height));

  function finish(pointerId: number, commit: boolean) {
    const current = drag.current;
    if (current?.pointerId !== pointerId) return;
    drag.current = null;
    setPreview(undefined);
    if (commit && current.initial !== clamp(current.height))
      layout.adjust(current.id, clamp(current.height));
  }

  return (
    <div
      ref={group}
      className={styles.group}
      style={{ minHeight: count * minimum + metrics.chrome }}
    >
      {fields.map(({ id, label, actions, input }, index) => {
        const height = heights[index];
        const locked = maximum === minimum;
        return (
          <div className={styles.field} key={id}>
            <div className={styles.heading} data-field-chrome>
              <label htmlFor={id}>{label}</label>
              {actions}
            </div>
            <textarea
              {...input}
              id={id}
              className={styles.input}
              style={{ height }}
            />
            <div
              className={styles.handle}
              role="separator"
              aria-label={`调整${label}高度`}
              aria-orientation="horizontal"
              aria-controls={id}
              aria-valuemin={minimum}
              aria-valuemax={maximum}
              aria-valuenow={height}
              aria-disabled={locked || undefined}
              tabIndex={locked ? -1 : 0}
              data-field-chrome
              data-dragging={preview?.id === id || undefined}
              title={locked ? undefined : "上下拖动调整高度，双击恢复默认高度"}
              onPointerDown={(event) => {
                if (
                  locked ||
                  drag.current ||
                  !event.isPrimary ||
                  event.button !== 0
                )
                  return;
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = {
                  pointerId: event.pointerId,
                  id,
                  y: event.clientY,
                  initial: height,
                  height,
                };
              }}
              onPointerMove={(event) => {
                const current = drag.current;
                if (current?.pointerId !== event.pointerId) return;
                const height = clamp(
                  current.initial + event.clientY - current.y,
                );
                if (height === current.height) return;
                current.height = height;
                setPreview(
                  height === current.initial ? undefined : { id, height },
                );
              }}
              onPointerUp={(event) => finish(event.pointerId, true)}
              onPointerCancel={(event) => finish(event.pointerId, false)}
              onLostPointerCapture={(event) => finish(event.pointerId, false)}
              onDoubleClick={() => layout.adjust(id)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && drag.current?.id === id) {
                  const { pointerId } = drag.current;
                  finish(pointerId, false);
                  if (event.currentTarget.hasPointerCapture(pointerId))
                    event.currentTarget.releasePointerCapture(pointerId);
                  return;
                }
                if (drag.current) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  layout.adjust(id);
                  return;
                }
                if (locked) return;
                const next = {
                  ArrowUp: height - 16,
                  ArrowDown: height + 16,
                  Home: minimum,
                  End: maximum,
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                if (clamp(next) !== height) layout.adjust(id, clamp(next));
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, X } from "lucide-react";
import { Popover } from "radix-ui";
import { PopoverPanel } from "./PopoverPanel";
import styles from "./ContentTabs.module.css";

export function useTabStrip(activeKey: string | null) {
  const viewport = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [overflow, setOverflow] = useState(false);

  function reveal() {
    const strip = viewport.current;
    const selected = strip?.querySelector('[data-active="true"]');
    if (!strip || !selected) return;
    const visible = strip.getBoundingClientRect();
    const tab = selected.getBoundingClientRect();
    if (tab.right > visible.right)
      strip.scrollLeft += tab.right - visible.right;
    else if (tab.left < visible.left)
      strip.scrollLeft -= visible.left - tab.left;
  }

  useLayoutEffect(() => {
    const strip = viewport.current;
    const track = row.current;
    if (!strip || !track) return;
    const measure = () => {
      // 比较不带箭头时的宽度，避免箭头自己一直占着可容纳页签的空间。
      const gap = strip.parentElement
        ? parseFloat(getComputedStyle(strip.parentElement).columnGap) || 0
        : 0;
      const occupied = trigger.current ? trigger.current.offsetWidth + gap : 0;
      setOverflow(track.scrollWidth > strip.clientWidth + occupied + 1);
      reveal();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    observer.observe(track);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(reveal, [activeKey, overflow]);

  return { viewport, row, trigger, overflow };
}

export interface TabOverflowControl {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listRef: RefObject<HTMLDivElement | null>;
}

export function TabOverflowMenu({
  label,
  tabs,
  activeKey,
  onSelect,
  onClose,
  triggerRef,
  control,
}: {
  label: string;
  tabs: { key: string; title: string; closing?: boolean }[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  onClose?: (key: string, restoreFocus: () => boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  control?: TabOverflowControl;
}) {
  const localList = useRef<HTMLDivElement>(null);
  const list = control?.listRef ?? localList;

  return (
    <Popover.Root open={control?.open} onOpenChange={control?.onOpenChange}>
      <Popover.Trigger
        ref={triggerRef}
        className={styles.action}
        aria-label={`所有已打开的${label}`}
        title={`所有已打开的${label}`}
      >
        <ChevronDown aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <PopoverPanel
          side="bottom"
          align="end"
          aria-label={`已打开的${label}列表`}
          maxWidth={260}
          padding={6}
        >
          <div className={styles.overflow} ref={list}>
            {tabs.map(({ key, title, closing }, index) => (
              <div
                key={key}
                className={styles.overflowRow}
                data-active={activeKey === key}
              >
                <Popover.Close
                  className={styles.overflowTitle}
                  aria-current={activeKey === key ? "true" : undefined}
                  title={title}
                  onClick={() => onSelect(key)}
                >
                  {title}
                </Popover.Close>
                {onClose && (
                  <button
                    className={styles.overflowClose}
                    type="button"
                    aria-label={`关闭${label}：${title}`}
                    title={`关闭${label}`}
                    disabled={closing}
                    onClick={() => {
                      const previousList = list.current;
                      onClose(key, () => {
                        const rows = list.current;
                        if (!rows) return false;
                        const focus = rows.ownerDocument.activeElement;
                        if (
                          focus === rows.ownerDocument.body ||
                          (rows !== previousList && rows.contains(focus))
                        ) {
                          const next =
                            rows.children[index] ?? rows.lastElementChild;
                          next
                            ?.querySelector<HTMLButtonElement>(
                              "button:not(:disabled):last-child",
                            )
                            ?.focus({ preventScroll: true });
                        }
                        return true;
                      });
                    }}
                  >
                    <X aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </PopoverPanel>
      </Popover.Portal>
    </Popover.Root>
  );
}

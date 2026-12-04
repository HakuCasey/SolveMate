import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { DiscoveryFilter } from "./filter";
import { FavoriteFilter } from "./FavoriteFilter";
import styles from "./DiscoveryFilters.module.css";

/** 筛选默认只占一行；测量完整标签宽度，收起时不留下半截按钮或隐藏焦点。 */
export function DiscoveryFilters({
  label,
  tags,
  selected,
  onSelect,
  count,
}: {
  label: string;
  tags: string[];
  selected: DiscoveryFilter;
  onSelect: (filter: DiscoveryFilter) => void;
  count: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [layout, setLayout] = useState({ visible: 1, overflow: false });
  const viewport = useRef<HTMLDivElement>(null);
  const measurement = useRef<HTMLDivElement>(null);
  const listId = useId();
  useEffect(() => {
    const area = viewport.current,
      row = measurement.current;
    if (!area || !row) return;
    const observer = new ResizeObserver(() => {
      const width = area.clientWidth;
      const gap = parseFloat(getComputedStyle(row).gap) || 0;
      let used = 0,
        visible = 0;
      for (const element of row.children) {
        const next =
          element.getBoundingClientRect().width + (visible ? gap : 0);
        if (used + next > width + 0.5) break;
        used += next;
        visible++;
      }
      // 单个超长标签也保留入口，按钮自身省略文字。
      visible = Math.max(1, visible);
      const overflow = visible < tags.length;
      setLayout((current) =>
        current.visible === visible && current.overflow === overflow
          ? current
          : { visible, overflow },
      );
      if (!overflow) setExpanded(false);
    });
    observer.observe(area);
    observer.observe(row);
    return () => observer.disconnect();
  }, [tags]);
  return (
    <div className={styles.filters} aria-label={label}>
      <FavoriteFilter
        selected={selected.kind === "favorites"}
        onSelect={() => onSelect({ kind: "favorites" })}
      />
      <div className={styles.viewport} ref={viewport}>
        <div className={styles.measurement} aria-hidden="true">
          <div className={styles.measurementRow} ref={measurement}>
            {tags.map((tag) => (
              <span className={styles.option} key={tag}>
                {tag}
              </span>
            ))}
          </div>
        </div>
        <div className={styles.tags} id={listId} data-expanded={expanded}>
          {(expanded ? tags : tags.slice(0, layout.visible)).map((tag) => (
            <button
              type="button"
              key={tag}
              title={tag}
              aria-pressed={
                tag === "全部"
                  ? selected.kind === "all"
                  : selected.kind === "tag" && selected.tag === tag
              }
              onClick={() =>
                onSelect(
                  tag === "全部" ? { kind: "all" } : { kind: "tag", tag },
                )
              }
            >
              {tag}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.trailing}>
        <span className={styles.count}>{count} 项</span>
        <button
          type="button"
          className={styles.expand}
          aria-label={expanded ? "收起标签" : "展开标签"}
          title={expanded ? "收起标签" : "展开标签"}
          aria-expanded={expanded}
          aria-controls={listId}
          hidden={!layout.overflow}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <ChevronUp aria-hidden="true" />
          ) : (
            <ChevronDown aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

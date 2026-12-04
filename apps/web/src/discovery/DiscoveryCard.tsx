import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { Star } from "lucide-react";
import type { FavoriteControl } from "./favorites";
import styles from "./DiscoveryCard.module.css";

/** 公开资源与社区条目共用展示；下载、更新等状态仍由各自管理服务提供。 */
export const DiscoveryCard = forwardRef<
  HTMLElement,
  ComponentPropsWithoutRef<"article"> & {
    title: string;
    favorite: FavoriteControl;
    subtitle?: string;
    description?: string;
    fields?: { label: string; value: string }[];
    tags: string[];
    actions: ReactNode;
  }
>(function DiscoveryCard(
  {
    title,
    favorite,
    subtitle,
    description,
    fields,
    tags,
    actions,
    children,
    className,
    ...props
  },
  ref,
) {
  return (
    <article
      {...props}
      ref={ref}
      className={[styles.card, className].filter(Boolean).join(" ")}
      aria-label={title}
    >
      <header className={styles.heading}>
        <div className={styles.identity}>
          <div className={styles.title}>
            <button
              type="button"
              className={styles.favorite}
              title={favorite.selected ? "取消收藏" : "收藏"}
              aria-label={favorite.selected ? "取消收藏" : "收藏"}
              aria-pressed={favorite.selected}
              disabled={favorite.busy}
              onClick={favorite.onToggle}
            >
              <Star aria-hidden="true" />
            </button>
            <h2 title={title}>{title}</h2>
          </div>
          {subtitle !== undefined && (
            <p className={styles.subtitle} title={subtitle || "无"}>
              {subtitle || "无"}
            </p>
          )}
        </div>
        <div className={styles.actions}>{actions}</div>
      </header>
      {description && (
        <p className={styles.description} title={description}>
          {description}
        </p>
      )}
      {fields && (
        <dl className={styles.fields}>
          {fields.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd title={value}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className={styles.tags} aria-label="标签" title={tags.join("、")}>
        {/* 标签只占一行；完整元数据仍供搜索、筛选和悬停查看。 */}
        {tags.slice(0, 4).map((tag) => (
          <span key={tag} title={tag}>
            {tag}
          </span>
        ))}
      </div>
      {children}
    </article>
  );
});

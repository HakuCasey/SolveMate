import { Star } from "lucide-react";
import styles from "./DiscoveryFilters.module.css";

/** 收藏入口常驻分类筛选最左侧，所有发现内容共用相同状态样式。 */
export function FavoriteFilter({
  selected,
  onSelect,
}: {
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.favoriteFilter}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <Star aria-hidden="true" />
      收藏
    </button>
  );
}

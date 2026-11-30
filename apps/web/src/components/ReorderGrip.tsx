import { GripVertical } from "lucide-react";
import type { ListReorder } from "./useListReorder";
import styles from "./ReorderGrip.module.css";

export function ReorderGrip({
  name,
  reorder,
  disabled = false,
}: {
  name: string;
  reorder: ListReorder;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={styles.handle}
      aria-label={`调整顺序：${name}`}
      title="拖动调整顺序，也可用方向键"
      disabled={disabled}
      {...reorder.handleProps}
    >
      <GripVertical aria-hidden="true" />
    </button>
  );
}

export function ReorderError({
  reorder,
  scope = "",
}: {
  reorder: ListReorder;
  scope?: string;
}) {
  return reorder.error?.scope === scope ? (
    <p className={styles.error} role="alert">
      {reorder.error.message}
    </p>
  ) : null;
}

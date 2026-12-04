import { Equal } from "lucide-react";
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
      data-reorder-handle
      aria-label={`调整顺序：${name}`}
      disabled={disabled}
      {...reorder.handleProps}
    >
      <Equal aria-hidden="true" />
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

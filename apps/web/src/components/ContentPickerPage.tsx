import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { PaneHeader } from "./PaneHeader";
import styles from "./ContentPickerDialog.module.css";

/** 列表正文也可放在对话框内，主区只提供标题栏。 */
export function ContentPickerPage({
  title,
  icon,
  actions,
  header,
  children,
}: {
  title: string;
  icon: LucideIcon;
  actions?: ReactNode;
  header?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={styles.page} aria-label={title}>
      {header ?? (
        <PaneHeader title={title} icon={icon} actions={actions} sidebarToggle />
      )}
      <div className={styles.list}>{children}</div>
    </section>
  );
}

import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import styles from "./BackupActionRow.module.css";

export function BackupActionRow({
  icon: Icon,
  title,
  description,
  action,
  children,
}: {
  icon: LucideIcon;
  title?: string;
  description: ReactNode;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={styles.row}>
      <Icon className={styles.icon} aria-hidden="true" />
      <div className={styles.copy}>
        {title && <h3>{title}</h3>}
        <p>{description}</p>
      </div>
      <div className={styles.action}>{action}</div>
      {children && <div className={styles.detail}>{children}</div>}
    </div>
  );
}

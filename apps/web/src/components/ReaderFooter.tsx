import type { ReactNode } from "react";
import styles from "./ReaderFooter.module.css";

export function ReaderFooter({
  start,
  center,
  end,
}: {
  start: ReactNode;
  center?: ReactNode;
  end: ReactNode;
}) {
  return (
    <footer className={styles.frame}>
      <div className={styles.start}>{start}</div>
      {center && <div className={styles.center}>{center}</div>}
      <div className={styles.end}>{end}</div>
    </footer>
  );
}

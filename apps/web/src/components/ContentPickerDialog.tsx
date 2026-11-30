import type { ReactNode } from "react";
import { Dialog } from "radix-ui";
import { BookOpen, X, type LucideIcon } from "lucide-react";
import styles from "./ContentPickerDialog.module.css";

export function ContentPickerDialog({
  open,
  onOpenChange,
  title = "资料选择",
  icon: Icon = BookOpen,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.picker} aria-describedby={undefined}>
          <header className={styles.header}>
            <Dialog.Title>
              <Icon aria-hidden="true" />
              {title}
            </Dialog.Title>
            <Dialog.Close aria-label={`关闭${title}`}>
              <X aria-hidden="true" />
            </Dialog.Close>
          </header>
          <div className={styles.list}>{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

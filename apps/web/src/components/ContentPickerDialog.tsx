import type { ReactNode } from "react";
import { Dialog } from "radix-ui";
import { BookOpen, X, type LucideIcon } from "lucide-react";
import styles from "./ContentPickerDialog.module.css";

export function PickerDialogHeader({
  title,
  icon: Icon,
  closeDisabled,
}: {
  title: string;
  icon: LucideIcon;
  closeDisabled?: boolean;
}) {
  return (
    <header className={styles.header}>
      <Dialog.Title>
        <Icon aria-hidden="true" />
        {title}
      </Dialog.Title>
      <Dialog.Close aria-label={`关闭${title}`} disabled={closeDisabled}>
        <X aria-hidden="true" />
      </Dialog.Close>
    </header>
  );
}

export function ContentPickerDialog({
  open,
  onOpenChange,
  title = "资料选择",
  icon = BookOpen,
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
        <Dialog.Content
          className={`${styles.picker} ${styles.fixedPicker}`}
          aria-describedby={undefined}
        >
          <PickerDialogHeader title={title} icon={icon} />
          <div className={styles.list}>{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

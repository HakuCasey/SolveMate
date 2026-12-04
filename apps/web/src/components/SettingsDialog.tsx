import { Dialog } from "radix-ui";
import { X, type LucideIcon } from "lucide-react";
import type { ComponentType, ReactNode, SVGProps } from "react";
import picker from "./ContentPickerDialog.module.css";
import styles from "./BackupDialog.module.css";

/** 设置页统一使用现有的紧凑标题、横向页签和可滚动内容区。 */
export function SettingsDialog({
  title,
  icon: Icon,
  tabs,
  active,
  onSelect,
  onClose,
  children,
  busy = false,
}: {
  title: string;
  icon: LucideIcon | ComponentType<SVGProps<SVGSVGElement>>;
  tabs: readonly string[];
  active: string;
  onSelect: (tab: string) => void;
  onClose: () => void;
  children: ReactNode;
  busy?: boolean;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={picker.overlay} />
        <Dialog.Content
          className={`${picker.picker} ${styles.dialog}`}
          aria-describedby={undefined}
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <header className={`${picker.header} ${styles.header}`}>
            <Dialog.Title>
              <Icon aria-hidden="true" />
              {title}
            </Dialog.Title>
            <button
              aria-label={`关闭${title}`}
              disabled={busy}
              onClick={onClose}
            >
              <X />
            </button>
          </header>
          <div className={styles.workspace}>
            <nav className={styles.nav} aria-label={`${title}分类`}>
              {tabs.map((tab) => (
                <button
                  key={tab}
                  disabled={busy}
                  className={styles.navItem}
                  aria-current={active === tab ? "page" : undefined}
                  onClick={() => onSelect(tab)}
                >
                  {tab}
                </button>
              ))}
            </nav>
            <section className={styles.pane} aria-label={active}>
              {children}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

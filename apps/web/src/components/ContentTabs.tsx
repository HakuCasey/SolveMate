import type { ReactNode } from "react";
import { House, Plus, X } from "lucide-react";
import { SidebarToggle } from "./SidebarLayout";
import { TabOverflowMenu, useTabStrip } from "./TabOverflow";
import styles from "./ContentTabs.module.css";

export function ContentTabs({
  label = "资料",
  home,
  actions,
  tabs,
  activeKey,
  onSelect,
  onClose,
  onOpen,
}: {
  label?: string;
  home: { selected: boolean; label: string; onSelect: () => void };
  actions?: ReactNode;
  tabs: { key: string; title: string }[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  onOpen: () => void;
}) {
  const { viewport, row, trigger, overflow } = useTabStrip(activeKey);

  return (
    <header className={styles.toolbar} aria-label={`${label}页签`}>
      <div className={styles.navigation}>
        <SidebarToggle />
        <button
          type="button"
          className={styles.action}
          aria-label={home.label}
          title={home.label}
          aria-pressed={home.selected}
          onClick={home.onSelect}
        >
          <House aria-hidden="true" />
        </button>
      </div>
      <div
        className={styles.strip}
        ref={viewport}
        role="group"
        aria-label={`已打开的${label}`}
      >
        <div className={styles.row} ref={row}>
          {tabs.map(({ key, title }) => (
            <div
              className={styles.tab}
              key={key}
              data-active={activeKey === key}
            >
              <button
                type="button"
                title={title}
                aria-pressed={activeKey === key}
                onClick={() => onSelect(key)}
              >
                <span>{title}</span>
              </button>
              <button
                type="button"
                aria-label={`关闭${label}：${title}`}
                title={`关闭 ${title}`}
                onClick={() => onClose(key)}
              >
                <X aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      </div>
      {overflow && (
        <TabOverflowMenu
          label={label}
          tabs={tabs}
          activeKey={activeKey}
          onSelect={onSelect}
          triggerRef={trigger}
        />
      )}
      <button
        type="button"
        className={styles.action}
        aria-label={`打开${label}`}
        title={`打开${label}`}
        onClick={onOpen}
      >
        <Plus aria-hidden="true" />
      </button>
      {actions && <div className={styles.actions}>{actions}</div>}
    </header>
  );
}

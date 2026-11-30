import { useId } from "react";
import { Eye, FileText } from "lucide-react";
import { Popover } from "radix-ui";
import type { NotePaper } from "@solvemate/contracts";
import type { NoteMode } from "./note-format";
import { PopoverPanel } from "./PopoverPanel";
import styles from "./NoteReader.module.css";
import footerStyles from "./ReaderFooter.module.css";

export function NoteDisplay({
  paper,
  mode,
  onPaper,
  onMode,
  disabled,
}: {
  paper: NotePaper;
  mode: NoteMode;
  onPaper: (paper: NotePaper) => void;
  onMode: (mode: NoteMode) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <Popover.Root>
      <Popover.Trigger
        className={footerStyles.displayTrigger}
        aria-label="笔记显示选项"
        title="笔记显示选项"
      >
        <Eye aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <PopoverPanel
          side="top"
          align="start"
          width={148}
          padding={8}
          aria-label="笔记显示选项"
        >
          <div className={styles.displayRow}>
            <span id={`${id}-paper`}>背景</span>
            <div
              className={styles.paperOptions}
              role="radiogroup"
              aria-labelledby={`${id}-paper`}
            >
              {(["default", "grass"] as const).map((value) => {
                const label = value === "grass" ? "草纸" : "默认";
                return (
                  <label
                    key={value}
                    className={styles.displayChoice}
                    title={label}
                  >
                    <input
                      type="radio"
                      name={`${id}-paper-choice`}
                      aria-label={label}
                      checked={paper === value}
                      onChange={() => onPaper(value)}
                    />
                    <span className={styles.paperOption}>
                      <span
                        className={styles.paperSample}
                        data-paper={value}
                        aria-hidden="true"
                      >
                        <i />
                        <i />
                        <i />
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
          <div className={styles.displayRow}>
            <span id={`${id}-mode`}>视图</span>
            <div
              className={styles.viewOptions}
              data-mode={mode}
              role="radiogroup"
              aria-labelledby={`${id}-mode`}
            >
              <span className={styles.viewThumb} aria-hidden="true" />
              {(["visual", "markdown"] as const).map((value) => {
                const label = value === "visual" ? "可视化" : "Markdown";
                return (
                  <label
                    key={value}
                    className={styles.displayChoice}
                    title={label}
                  >
                    <input
                      type="radio"
                      name={`${id}-mode-choice`}
                      aria-label={label}
                      checked={mode === value}
                      disabled={disabled}
                      onChange={() => onMode(value)}
                    />
                    <span className={styles.viewIcon}>
                      {value === "visual" ? (
                        <FileText aria-hidden="true" />
                      ) : (
                        <span className={styles.mdIcon} aria-hidden="true">
                          MD
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </PopoverPanel>
      </Popover.Portal>
    </Popover.Root>
  );
}

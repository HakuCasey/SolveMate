import {
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
} from "react";
import { Popover, Tooltip } from "radix-ui";
import {
  ArrowRight,
  Copy,
  LoaderCircle,
  NotebookPen,
  RefreshCw,
  Square,
  X,
} from "lucide-react";
import { PopoverPanel } from "../components/PopoverPanel";
import { SettingsSelect } from "../components/SettingsSelect";
import {
  maxTranslationLength,
  needsTranslation,
  translationLanguages,
  type SelectionTranslation,
  type TranslationInput,
} from "./selection-translation";
import styles from "./PdfTranslationPopover.module.css";

const targetLanguages = Object.entries(translationLanguages).map(
  ([value, name]) => ({ value, name }),
);
const sourceLanguages = [
  { value: "auto", name: "自动识别" },
  ...targetLanguages,
];
const modes = [
  { value: "ordinary", name: "普通" },
  { value: "professional", name: "专业" },
] as const;

function TranslationIconButton({
  label,
  ...props
}: ComponentPropsWithoutRef<"button"> & { label: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button type="button" aria-label={label} {...props} />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className={styles.tooltip} sideOffset={6}>
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function PdfTranslationPopover({
  bounds,
  boundary,
  session,
  onClose,
  onNote,
}: {
  bounds: DOMRect;
  boundary: HTMLElement;
  session: SelectionTranslation;
  onClose: () => void;
  onNote: (content: string) => void;
}) {
  const anchor = useRef({ getBoundingClientRect: () => bounds });
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const { input, result, resultKey, pending, error, notice } = state;
  const [copyFeedback, setCopyFeedback] = useState({ text: "", message: "" });
  const hasResult = resultKey !== null;
  const canUseResult = !!result.trim();
  const changed = needsTranslation(state);
  const showRetranslate = hasResult && (changed || pending);
  const canRetryInitial = !pending && !hasResult;
  const feedback =
    error ||
    notice ||
    (copyFeedback.text === result ? copyFeedback.message : "");

  async function copy() {
    try {
      await navigator.clipboard.writeText(result);
      setCopyFeedback({ text: result, message: "已复制译文。" });
    } catch {
      setCopyFeedback({ text: result, message: "无法复制译文，请重试。" });
    }
  }

  return (
    <Popover.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <PopoverPanel
          aria-label="选段翻译"
          padding={0}
          maxWidth={760}
          side="bottom"
          align="start"
          collisionBoundary={boundary}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div className={styles.surface}>
            <Tooltip.Provider delayDuration={250}>
              <div className={styles.toolbar}>
                <div className={styles.requestControls}>
                  <div
                    className={styles.modes}
                    role="group"
                    aria-label="翻译模式"
                  >
                    {modes.map(({ value, name }) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={input.mode === value}
                        disabled={pending}
                        onClick={() => session.changeOptions({ mode: value })}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <div
                    className={styles.languages}
                    role="group"
                    aria-label="翻译方向"
                  >
                    <SettingsSelect
                      className={styles.source}
                      label="原文语言"
                      compactValue={input.sourceLanguage.toUpperCase()}
                      value={input.sourceLanguage}
                      disabled={pending}
                      options={sourceLanguages}
                      onValueChange={(value) =>
                        session.changeOptions({
                          sourceLanguage:
                            value as TranslationInput["sourceLanguage"],
                        })
                      }
                    />
                    <ArrowRight aria-hidden="true" />
                    <SettingsSelect
                      className={styles.target}
                      label="译文语言"
                      compactValue={input.targetLanguage.toUpperCase()}
                      value={input.targetLanguage}
                      disabled={pending}
                      options={targetLanguages}
                      onValueChange={(value) =>
                        session.changeOptions({
                          targetLanguage:
                            value as TranslationInput["targetLanguage"],
                        })
                      }
                    />
                  </div>
                  {showRetranslate && (
                    <TranslationIconButton
                      label="重新翻译"
                      className={styles.retranslate}
                      disabled={pending || !input.text.trim()}
                      aria-busy={pending || undefined}
                      onClick={() => void session.submit()}
                    >
                      {pending ? (
                        <LoaderCircle
                          className={styles.spinner}
                          aria-hidden="true"
                        />
                      ) : (
                        <RefreshCw aria-hidden="true" />
                      )}
                    </TranslationIconButton>
                  )}
                </div>
                <div className={styles.actions}>
                  {pending && (
                    <TranslationIconButton
                      label="停止翻译"
                      className={styles.stop}
                      onClick={() => session.stop()}
                    >
                      <Square aria-hidden="true" />
                    </TranslationIconButton>
                  )}
                  <TranslationIconButton
                    label="复制译文"
                    onClick={() => void copy()}
                    disabled={!canUseResult}
                  >
                    <Copy aria-hidden="true" />
                  </TranslationIconButton>
                  <TranslationIconButton
                    label="译文添加到笔记"
                    onClick={() => onNote(result)}
                    disabled={!canUseResult}
                  >
                    <NotebookPen aria-hidden="true" />
                  </TranslationIconButton>
                  <Popover.Close type="button" aria-label="关闭翻译">
                    <X aria-hidden="true" />
                  </Popover.Close>
                </div>
              </div>
            </Tooltip.Provider>
            <div className={styles.editors}>
              <textarea
                className={styles.source}
                aria-label="原文"
                value={input.text}
                maxLength={maxTranslationLength}
                spellCheck={false}
                onChange={(event) => session.editSource(event.target.value)}
              />
              {pending && !hasResult ? (
                <div
                  className={`${styles.target} ${styles.waiting}`}
                  role="status"
                >
                  <LoaderCircle className={styles.spinner} aria-hidden="true" />
                  翻译中…
                </div>
              ) : (
                <textarea
                  className={styles.target}
                  aria-label="译文"
                  aria-busy={pending || undefined}
                  value={result}
                  readOnly={pending || !hasResult}
                  spellCheck={false}
                  onChange={(event) => session.editResult(event.target.value)}
                />
              )}
            </div>
            {(feedback || canRetryInitial) && (
              <div
                className={error ? styles.error : styles.feedback}
                role={error ? "alert" : "status"}
              >
                {feedback && <span>{feedback}</span>}
                {canRetryInitial && (
                  <button
                    type="button"
                    onClick={() => void session.submit()}
                    disabled={!input.text.trim()}
                  >
                    重试
                  </button>
                )}
              </div>
            )}
          </div>
        </PopoverPanel>
      </Popover.Portal>
    </Popover.Root>
  );
}

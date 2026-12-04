import { useRef, useState } from "react";
import { useUnsavedForm } from "../refresh/drafts";
import { ExternalLink, RotateCcw } from "lucide-react";
import {
  DEFAULT_CONTENT_SERVICE_URL,
  contentApiBase,
  contentServiceUrlError,
  normalizeContentServiceUrl,
} from "../content/settings";
import styles from "./GeneralSettingsDialog.module.css";
import { SettingsDialog } from "./SettingsDialog";
import { CommunityIcon } from "./CommunityIcon";
import { openSystemTarget } from "../settings/paths";

interface Props {
  onClose: () => void;
  contentServiceUrl?: string;
  onSave: (url: string | undefined) => Promise<unknown>;
}

/**
 * 社区内容服务的运行时配置。
 * 输入框默认填好内置地址；保存后内容接口会按新地址重新读取目录。
 */
export function ContentServiceSettings({
  contentServiceUrl,
  onClose,
  onSave,
}: Props) {
  const [tab, setTab] = useState("社区设置");
  const saved = contentApiBase(contentServiceUrl);
  const [input, setDraft] = useState<string | null>(null);
  const draft = input ?? saved;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const normalized = normalizeContentServiceUrl(draft);
  const defaultUrl = normalizeContentServiceUrl(DEFAULT_CONTENT_SERVICE_URL);
  const changed =
    (normalized ?? (draft.trim() || defaultUrl)) !==
    normalizeContentServiceUrl(saved);
  const release = useUnsavedForm("content-service-settings", changed || saving);

  async function save() {
    if (pending.current || !changed) return;
    const problem = contentServiceUrlError(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    pending.current = true;
    setSaving(true);
    try {
      await onSave(normalized === defaultUrl ? undefined : normalized);
      release();
      setDraft(null);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "社区内容地址未保存，请重试。",
      );
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function close() {
    if (saving) return;
    if (changed && !window.confirm("地址尚未保存，是否放弃修改并关闭？"))
      return;
    release();
    onClose();
  }
  return (
    <SettingsDialog
      title="社区内容"
      icon={CommunityIcon}
      tabs={["社区设置", "软件官网"]}
      active={tab}
      onSelect={setTab}
      onClose={close}
      busy={saving}
    >
      <div className={styles.body}>
        {tab === "社区设置" ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className={styles.field}>
              服务地址
              <input
                value={draft}
                readOnly={saving}
                spellCheck={false}
                autoComplete="off"
                inputMode="url"
                aria-invalid={!!error}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setError(null);
                }}
              />
            </label>
            <div className={styles.actions}>
              <button
                className={styles.end}
                type="button"
                disabled={saving || draft === DEFAULT_CONTENT_SERVICE_URL}
                onClick={() => {
                  setDraft(DEFAULT_CONTENT_SERVICE_URL);
                  setError(null);
                }}
              >
                <RotateCcw />
                恢复默认
              </button>
              <button
                className={styles.primary}
                type="submit"
                disabled={!changed || saving}
              >
                {saving ? "正在保存…" : "保存"}
              </button>
            </div>
          </form>
        ) : (
          <>
            <label className={styles.field}>
              官网地址
              <span className={styles.path}>
                https://hakucasey.github.io/SolveMate/
              </span>
            </label>
            <div className={styles.actions}>
              <button
                onClick={() => {
                  setError(null);
                  void openSystemTarget(
                    "https://hakucasey.github.io/SolveMate/",
                  ).catch((failure: unknown) =>
                    setError(
                      failure instanceof Error
                        ? failure.message
                        : "无法打开官网，请重试。",
                    ),
                  );
                }}
              >
                <ExternalLink />
                打开官网
              </button>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </SettingsDialog>
  );
}

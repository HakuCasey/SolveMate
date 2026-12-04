import { FileLabel } from "./FileLabel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { Dialog } from "radix-ui";
import { Folder, FolderOpen } from "lucide-react";
import { localRequest } from "../storage/local-client";
import { useUnsavedForm } from "../refresh/drafts";
import { BackupActionRow } from "./BackupActionRow";
import rowStyles from "./BackupActionRow.module.css";
import paneHeader from "./PaneHeader.module.css";
import styles from "./BackupDialog.module.css";
import shared from "./ExportDialog.module.css";

interface DirectoryInfo {
  current: string;
  default: string;
  pending: { path: string; migrate: boolean } | null;
  error: string;
  configurable: boolean;
}
const restart =
  import.meta.env.VITE_DESKTOP === "1"
    ? "退出并重新打开应用后生效。"
    : "重启本机服务并刷新页面后生效。";

export function DataDirectorySettings({ disabled }: { disabled: boolean }) {
  const [info, setInfo] = useState<DirectoryInfo | null>(null);
  const [editing, setEditing] = useState(false);
  const [path, setPath] = useState("");
  const [migrate, setMigrate] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const generation = useRef({ version: 0 });
  const refresh = useCallback(async () => {
    const request = ++generation.current.version;
    try {
      const response = await localRequest("/directory");
      const value = (await response.json()) as DirectoryInfo;
      if (request === generation.current.version) {
        // 已保存目录与表单输入分别维护，刷新不覆盖用户尚未提交的路径。
        setInfo(value);
        setReadError("");
      }
    } catch (failure) {
      if (request !== generation.current.version) return;
      setReadError(
        failure instanceof Error
          ? failure.message
          : "无法读取用户数据路径，请重试。",
      );
      throw failure;
    }
  }, []);
  useRefreshResource("directory", refresh);
  useEffect(() => {
    const requests = generation.current;
    void refresh().catch(() => undefined);
    return () => {
      requests.version++;
    };
  }, [refresh]);

  async function save(target: string) {
    setSaving(true);
    setError("");
    try {
      const response = await localRequest("/directory", {
        method: "PUT",
        body: JSON.stringify({ path: target, migrate }),
      });
      const value = (await response.json()) as DirectoryInfo;
      generation.current.version++;
      setInfo(value);
      setReadError("");
      setEditing(false);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "路径未保存，请重试。",
      );
    } finally {
      setSaving(false);
    }
  }

  const changed =
    info &&
    (path.trim() !== (info.pending?.path ?? info.current) ||
      (info.pending && migrate !== info.pending.migrate));
  useUnsavedForm(
    "data-directory-settings",
    saving ||
      (editing &&
        !!info &&
        (!!changed || migrate !== (info.pending?.migrate ?? true))),
  );
  const directoryError = !editing && (error || readError || info?.error);
  return (
    <BackupActionRow
      icon={Folder}
      title="用户数据目录"
      description={
        info ? (
          <span className={styles.path}>{info.current}</span>
        ) : readError ? (
          ""
        ) : (
          "读取中…"
        )
      }
      action={
        <Dialog.Root
          open={editing}
          onOpenChange={(open) => {
            if (saving) return;
            if (open && info) {
              setPath(info.pending?.path ?? info.current);
              setMigrate(info.pending?.migrate ?? true);
            }
            setError("");
            setEditing(open);
          }}
        >
          <Dialog.Trigger
            className={rowStyles.button}
            data-primary
            disabled={disabled || saving || !info?.configurable}
          >
            更改目录
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className={shared.overlay} />
            <Dialog.Content
              className={shared.dialog}
              aria-describedby={undefined}
              onPointerDownOutside={(e) => e.preventDefault()}
            >
              <header className={shared.heading}>
                <FolderOpen
                  className={paneHeader.titleIcon}
                  aria-hidden="true"
                />
                <Dialog.Title>更改用户数据目录</Dialog.Title>
              </header>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (path.trim() && changed && !saving) void save(path.trim());
                }}
              >
                <div className={shared.fields}>
                  <label htmlFor="user-data-directory">数据文件夹</label>
                  <div className={shared.filename}>
                    <input
                      id="user-data-directory"
                      disabled={saving}
                      autoComplete="off"
                      spellCheck={false}
                      value={path}
                      onChange={(e) => {
                        setPath(e.target.value);
                        setError("");
                      }}
                    />
                  </div>
                </div>
                <label className={styles.migrate}>
                  <input
                    type="checkbox"
                    checked={migrate}
                    disabled={saving}
                    onChange={(e) => setMigrate(e.target.checked)}
                  />
                  将现有数据复制到新目录
                </label>
                <p className={shared.hint}>
                  {migrate
                    ? "请选择空文件夹，原目录会保留。"
                    : "使用目标目录中的用户数据。空目录将从初始内容开始。"}
                  {restart}
                </p>
                {error && (
                  <p role="alert" className={shared.error}>
                    {error}
                  </p>
                )}
                <footer className={shared.actions}>
                  <Dialog.Close type="button" disabled={saving}>
                    取消
                  </Dialog.Close>
                  <button
                    className={shared.primary}
                    disabled={saving || !changed || !path.trim()}
                  >
                    {saving ? "正在保存…" : "保存路径"}
                  </button>
                </footer>
              </form>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      }
    >
      {(info?.pending || (info && !info.configurable) || directoryError) && (
        <>
          {info?.pending && (
            <div className={styles.pending}>
              <div role="status" className={styles.pendingTarget}>
                <div className={styles.targetLine}>
                  将切换到 <FileLabel value={info.pending.path} />
                </div>
                {restart}
              </div>
              <button
                className={styles.link}
                disabled={disabled || saving}
                onClick={() => void save(info.current)}
              >
                撤销切换
              </button>
            </div>
          )}
          {info && !info.configurable && (
            <p className={shared.hint}>数据目录由启动参数指定。</p>
          )}
          {directoryError && (
            <p role="alert" className={shared.error}>
              {directoryError}
            </p>
          )}
        </>
      )}
    </BackupActionRow>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Folder, FolderOpen, Settings } from "lucide-react";
import { SettingsDialog } from "./SettingsDialog";
import {
  chooseOutputPath,
  openConfiguredPath,
  readPathSettings,
  saveOutputPath,
  type PathSettings,
} from "../settings/paths";
import { useUnsavedForm } from "../refresh/drafts";
import { useRefreshResource } from "../refresh/useDataRefresh";
import { isStaleData } from "../refresh/errors";
import styles from "./GeneralSettingsDialog.module.css";

export function GeneralSettingsDialog({ onClose }: { onClose: () => void }) {
  const pending = useRef(false);
  const generation = useRef({ version: 0 });
  const [tab, setTab] = useState("输出路径");
  const [info, setInfo] = useState<PathSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  useUnsavedForm("output-path", busy);
  const refresh = useCallback(async () => {
    const request = ++generation.current.version;
    try {
      const value = await readPathSettings();
      if (request === generation.current.version) {
        setInfo(value);
        setError("");
      }
    } catch (failure) {
      if (request !== generation.current.version) return;
      setError(
        failure instanceof Error ? failure.message : "无法读取路径，请重试。",
      );
      throw failure;
    }
  }, []);
  useRefreshResource("paths", refresh);
  useEffect(() => {
    const requests = generation.current;
    void refresh().catch(() => undefined);
    return () => {
      requests.version++;
    };
  }, [refresh]);
  async function act(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
    } catch (failure) {
      // 冲突后采用本机当前配置，下一次操作由用户重新确认，不重放旧写入。
      if (isStaleData(failure)) await refresh().catch(() => undefined);
      setError(
        failure instanceof Error ? failure.message : "操作未完成，请重试。",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function change(path: string | null) {
    if (!info) return;
    const saved = await saveOutputPath(path, info.configured);
    generation.current.version++;
    setInfo(saved);
    setStatus("已保存，下次发送生效。已有文件不移动。");
  }
  const output = tab === "输出路径";
  const path = info ? (output ? info.output : info.workspace) : "";
  return (
    <SettingsDialog
      title="通用设置"
      icon={Settings}
      tabs={["输出路径", "工作区路径"]}
      active={tab}
      onSelect={(value) => {
        setTab(value);
        setError("");
        setStatus("");
      }}
      onClose={onClose}
      busy={busy}
    >
      <div className={styles.body}>
        <div className={styles.path}>
          <Folder aria-hidden="true" />
          <span>{path || (error ? "无法读取路径" : "读取中…")}</span>
        </div>
        <div className={styles.actions}>
          {!info && error && (
            <button
              onClick={() => {
                setError("");
                void refresh().catch(() => undefined);
              }}
            >
              重新读取
            </button>
          )}
          {output && (
            <button
              disabled={busy || !info}
              onClick={() =>
                void act(async () => {
                  const selected = await chooseOutputPath();
                  if (selected) await change(selected);
                })
              }
            >
              <FolderOpen />
              选择文件夹
            </button>
          )}
          <button
            disabled={busy || !path}
            onClick={() =>
              void act(() =>
                openConfiguredPath(output ? "output" : "workspace"),
              )
            }
          >
            <ExternalLink />
            打开
          </button>
          {output ? (
            <button
              className={styles.end}
              disabled={busy || !info?.configured}
              onClick={() => void act(() => change(null))}
            >
              恢复默认
            </button>
          ) : (
            <span className={styles.end}>只读</span>
          )}
        </div>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        {status && (
          <p role="status" className={styles.status}>
            {status}
          </p>
        )}
      </div>
    </SettingsDialog>
  );
}

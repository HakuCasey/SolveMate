import { useState, useSyncExternalStore } from "react";
import type { AppData } from "@solvemate/contracts";
import { FileDown, ScanLine } from "lucide-react";
import { valueAt, type DataConflict } from "./merge";
import { operations } from "../operations/store";
import {
  checkLocalDiagnostics,
  diagnosticSummary,
  exportOperationDiagnostics,
} from "../operations/diagnostics";
import { BackupActionRow } from "../components/BackupActionRow";
import rowStyles from "../components/BackupActionRow.module.css";
import styles from "./RefreshControls.module.css";

const labels: Record<string, string> = {
  robots: "机器人",
  conversations: "对话",
  noteLibrary: "笔记",
  notes: "笔记",
  notebooks: "笔记本",
  skills: "教研技能",
  "#order": "顺序",
  subjects: "学科",
  settings: "显示设置",
  title: "标题",
  name: "名称",
  prompt: "角色指令",
  content: "内容",
  fontSize: "阅读字号",
  userName: "昵称",
  petName: "宠物名称",
  profileAvatar: "头像",
  profileSignature: "个性签名",
  chatFontSize: "对话字号",
  appearance: "外观",
  aiConfig: "AI 配置",
  aiDefaults: "AI 配置",
  defaultRobotId: "默认机器人",
  drafts: "提问草稿",
};
function titleOf(path: string[], data: AppData | null) {
  let current: unknown = data;
  const names: string[] = [];
  for (const part of path) {
    if (part.startsWith("@") && Array.isArray(current)) {
      current = current.find(
        (item: { id: string }) => item.id === part.slice(1),
      );
      const value = current as { title?: string; name?: string } | undefined;
      names.push(value?.title ?? value?.name ?? "已删除的记录");
    } else {
      if (labels[part]) names.push(labels[part]);
      current =
        current && typeof current === "object"
          ? (current as Record<string, unknown>)[part]
          : undefined;
    }
  }
  return names.join(" · ") || "未保存修改";
}
const display = (value: unknown) =>
  value === undefined
    ? "记录已删除"
    : typeof value === "string"
      ? value
      : JSON.stringify(value, null, 2);

function conflictValue(path: string[], value: unknown, data: AppData | null) {
  if (path.at(-1) === "#order" && Array.isArray(value)) {
    const items = valueAt(data, path.slice(0, -1)) as
      { id: string; title?: string; name?: string }[] | undefined;
    const titles = new Map(
      items?.map((item) => [item.id, item.title ?? item.name]),
    );
    return (
      <textarea
        readOnly
        value={value
          .map((id: string) => titles.get(id) ?? "已删除的条目")
          .join("\n")}
      />
    );
  }
  if (path.at(-1) === "profileAvatar")
    return typeof value === "string" &&
      value.startsWith("data:image/png;base64,") ? (
      <img src={value} width={56} height={56} alt="头像预览" />
    ) : (
      <span>默认头像</span>
    );
  return <textarea readOnly value={display(value)} />;
}

export function RefreshControls({
  data,
  conflicts,
  onResolve,
  loadFailure,
  readError,
  onRetry,
  onRefresh,
  refreshing,
  conflict,
}: {
  data: AppData | null;
  conflicts: DataConflict[];
  onResolve: (index: number, choice: "local" | "remote") => void;
  loadFailure?: unknown;
  readError?: string;
  onRetry: (key?: string) => void;
  onRefresh: () => Promise<boolean>;
  refreshing: boolean;
  conflict: boolean;
}) {
  const snapshot = useSyncExternalStore(
    operations.subscribe,
    operations.snapshot,
    operations.snapshot,
  );
  const [running, setRunning] = useState<"check" | "export" | null>(null);
  const [checkResult, setCheckResult] = useState("");
  const [exportResult, setExportResult] = useState("");
  const loadError =
    loadFailure instanceof Error &&
    !snapshot.failures.some((item) => item.key === "records:load")
      ? loadFailure.message
      : "";
  const hasIssues =
    readError ||
    loadError ||
    conflicts.length > 0 ||
    snapshot.failures.length > 0;

  async function diagnose(action: "check" | "export") {
    setRunning(action);
    const report = await checkLocalDiagnostics().catch(() => undefined);
    try {
      if (action === "check") {
        setCheckResult(
          report
            ? diagnosticSummary(report)
            : "无法取得本机检查结果，请确认本机服务已启动后重试。",
        );
      } else {
        exportOperationDiagnostics(report ?? { unavailable: true });
        setExportResult(
          report
            ? "已发起诊断日志下载。"
            : "本机服务不可用。已发起浏览器诊断日志下载。",
        );
      }
    } catch {
      setExportResult("诊断日志导出失败，请重试。");
    } finally {
      setRunning(null);
    }
  }
  return (
    <>
      <BackupActionRow
        icon={ScanLine}
        title="检查本机数据"
        description="检查用户数据和 AI 会话是否能正常读取。"
        action={
          <button
            className={rowStyles.button}
            data-primary
            aria-label="检查本机数据"
            disabled={running !== null}
            onClick={() => void diagnose("check")}
          >
            检查
          </button>
        }
      >
        {(running === "check" || checkResult) && (
          <p role="status">{running === "check" ? "正在检查…" : checkResult}</p>
        )}
      </BackupActionRow>
      <BackupActionRow
        icon={FileDown}
        title="导出诊断日志"
        description="保存检查结果和错误日志。"
        action={
          <button
            className={rowStyles.button}
            aria-label="导出诊断日志"
            disabled={running !== null}
            onClick={() => void diagnose("export")}
          >
            导出
          </button>
        }
      >
        {(running === "export" || exportResult) && (
          <p role="status">
            {running === "export" ? "正在准备诊断日志…" : exportResult}
          </p>
        )}
      </BackupActionRow>
      {hasIssues && (
        <section
          className={styles.issues}
          aria-labelledby="backup-issues-title"
        >
          <h3 id="backup-issues-title">待处理的问题</h3>
          {readError && <p>读取社区内容失败：{readError}</p>}
          {loadError && <p>读取用户数据失败：{loadError}</p>}
          {conflicts.map((item, index) => (
            <section key={JSON.stringify(item.path)}>
              <h3>{titleOf(item.path, data)}</h3>
              <label>
                本页修改
                {conflictValue(item.path, item.local, data)}
              </label>
              <label>
                已保存的内容
                {conflictValue(item.path, item.remote, data)}
              </label>
              <div className={styles.actions}>
                {!item.deleted && (
                  <button onClick={() => onResolve(index, "local")}>
                    保留本页修改
                  </button>
                )}
                <button onClick={() => onResolve(index, "remote")}>
                  {item.deleted ? "确认条目已删除" : "使用最新内容"}
                </button>
              </div>
            </section>
          ))}
          {snapshot.failures.map((item) => (
            <section className={styles.record} key={item.id}>
              <header>
                <div>
                  <strong>
                    {item.failures?.length === 1
                      ? `${item.failures[0].label}读取失败`
                      : `${item.label}失败`}
                    {item.targetName ? ` · ${item.targetName}` : ""}
                  </strong>
                  <time>
                    {new Date(
                      item.finishedAt ?? item.startedAt,
                    ).toLocaleString()}
                  </time>
                </div>
                {item.key.startsWith("records:") &&
                  !conflict &&
                  !loadFailure && (
                    <button onClick={() => onRetry(item.key)}>重试</button>
                  )}
                {item.key === "refresh:data" && (
                  <button
                    disabled={refreshing}
                    onClick={() => void onRefresh()}
                  >
                    重试刷新
                  </button>
                )}
              </header>
              {item.failures?.length ? (
                <details>
                  <summary>查看详情</summary>
                  <ul>
                    {item.failures.map((failure) => (
                      <li key={failure.label}>
                        {failure.label}
                        {failure.message ? `：${failure.message}` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p>{item.error}</p>
              )}
              {item.guidance && <p>{item.guidance}</p>}
            </section>
          ))}
        </section>
      )}
    </>
  );
}

import { useState } from "react";
import { AlertDialog } from "radix-ui";
import { Trash2 } from "lucide-react";
import { useUnsavedForm } from "../refresh/drafts";
import { localRequest, userCache } from "../storage/local-client";
import { materialApi } from "../materials/api";
import { logError } from "../logger";
import { BackupActionRow } from "./BackupActionRow";
import rowStyles from "./BackupActionRow.module.css";
import styles from "./ExportDialog.module.css";
import cleanupStyles from "./DataCleanupAction.module.css";

type CleanupPlan = { directory: string; storeId: string | null };

declare global {
  interface Window {
    solvemateUserData?: {
      quit: () => Promise<void>;
    };
  }
}

export function DataCleanupAction({ disabled }: { disabled: boolean }) {
  const bridge = window.solvemateUserData;
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<CleanupPlan>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useUnsavedForm("user-data-cleanup", busy);

  async function describe() {
    setError("");
    setPlan(undefined);
    try {
      const reply: CleanupPlan = await (
        await localRequest("/directory/cleanup")
      ).json();
      setPlan(reply);
      if (!reply.storeId)
        setError("当前用户数据目录不可用或没有可删除的数据。");
    } catch {
      setError("无法读取用户数据目录，请重新打开后重试。");
    }
  }

  async function remove() {
    if (!plan?.storeId || busy) return;
    setBusy(true);
    setError("");
    try {
      await localRequest("/directory/cleanup", {
        method: "DELETE",
        body: JSON.stringify(plan),
        signal: AbortSignal.timeout(600_000),
      });
      const cleared = await Promise.allSettled([
        userCache.transaction("rw", userCache.tables, () =>
          Promise.all(userCache.tables.map((table) => table.clear())),
        ),
        materialApi.clearCache(),
      ]);
      for (const result of cleared)
        if (result.status === "rejected")
          logError("Could not clear a user data cache.", result.reason);
      try {
        for (const key of Object.keys(sessionStorage))
          if (key.startsWith("solvemate:")) sessionStorage.removeItem(key);
      } catch (failure) {
        logError("Could not clear local window state.", failure);
      }
      if (bridge) await bridge.quit();
      else window.location.reload();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "未能确认删除结果，请检查用户数据目录。",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <BackupActionRow
      icon={Trash2}
      description="删除当前目录中的 SolveMate 用户数据。"
      action={
        <AlertDialog.Root
          open={open}
          onOpenChange={(next) => {
            if (busy) return;
            setOpen(next);
            if (next) void describe();
          }}
        >
          <AlertDialog.Trigger className={rowStyles.button} disabled={disabled}>
            删除用户数据
          </AlertDialog.Trigger>
          <AlertDialog.Portal>
            <AlertDialog.Overlay className={styles.overlay} />
            <AlertDialog.Content
              className={styles.dialog}
              onEscapeKeyDown={(event) => {
                if (busy) event.preventDefault();
              }}
            >
              <header className={styles.heading}>
                <Trash2 aria-hidden="true" />
                <AlertDialog.Title>删除用户数据</AlertDialog.Title>
              </header>
              <div className={cleanupStyles.content}>
                {plan && (
                  <div className={cleanupStyles.path}>{plan.directory}</div>
                )}
                <AlertDialog.Description>
                  将永久删除对话、笔记、资料副本、设置和此目录中的备份。
                  {bridge ? "删除后应用会退出。" : "删除后网页会重新载入。"}
                </AlertDialog.Description>
                {error && (
                  <p role="alert" className={styles.error}>
                    {error}
                  </p>
                )}
              </div>
              <footer className={styles.actions}>
                <AlertDialog.Cancel disabled={busy}>取消</AlertDialog.Cancel>
                <button
                  type="button"
                  className={cleanupStyles.danger}
                  disabled={!plan?.storeId || busy}
                  onClick={() => void remove()}
                >
                  {busy ? "正在删除…" : bridge ? "删除并退出" : "删除用户数据"}
                </button>
              </footer>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      }
    />
  );
}

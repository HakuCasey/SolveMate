import { AlertDialog } from "radix-ui";
import { Waves } from "lucide-react";
import { useState } from "react";
import { useStudyTime } from "./StudyProvider";
import styles from "../components/ConversationSwitchDialog.module.css";

/** 只提示实际跨过段位门槛的回退；确认状态跟随用户数据备份和恢复。 */
export function StudyRankNotice() {
  const { summary, error, acknowledgeRank } = useStudyTime();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const event = summary?.rank?.decline;
  const open = !!event && summary?.rank?.acknowledged !== event.id && !error;
  async function close() {
    if (!event || saving) return;
    setSaving(true);
    setFailure("");
    try {
      await acknowledgeRank?.(event.id);
    } catch (error) {
      setFailure(
        error instanceof Error ? error.message : "未能保存确认，请重试。",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) void close();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={styles.overlay} />
        <AlertDialog.Content className={styles.dialog}>
          <div className={styles.heading}>
            <Waves aria-hidden="true" />
            <AlertDialog.Title>逆水行舟</AlertDialog.Title>
          </div>
          <AlertDialog.Description>
            连续休息超过 {event?.graceDays} 天，累计学习段位已回退。
          </AlertDialog.Description>
          {failure && <p role="alert">{failure}</p>}
          <div className={styles.actions}>
            <button
              type="button"
              disabled={saving}
              onClick={() => void close()}
            >
              {saving ? "保存中…" : "好的"}
            </button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

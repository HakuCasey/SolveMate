import { isConversationLimitError } from "../state/conversation-limits";
import { useState } from "react";
import { AlertDialog } from "radix-ui";
import { MessagesSquare, X } from "lucide-react";
import type { ServicePlan } from "../ai/service-selection";
import styles from "./ConversationSwitchDialog.module.css";

export interface ConversationSwitch {
  kind: "service" | "send" | "session";
  plan?: ServicePlan;
  cancel?: () => void;
  confirm: () => void | Promise<void>;
}

export function switchPrompt(
  pending: Pick<ConversationSwitch, "kind" | "plan">,
) {
  const { fromName, toName } = pending.plan ?? {
    fromName: "原服务",
    toName: "目标服务",
  };
  if (pending.kind === "service")
    return {
      title: "切换服务？",
      description: `此对话的会话属于 ${fromName}，你选择了 ${toName}。`,
      consequence: `下一次发送消息时，将在 ${toName} 重建会话，并带入已有对话内容。`,
      action: "确认切换",
    };
  if (pending.kind === "send")
    return {
      title: "重建会话并发送？",
      description: `此对话的会话属于 ${fromName}，本次使用 ${toName}。`,
      consequence: `继续将在 ${toName} 重建会话，并带入已有对话内容，然后发送本次消息。`,
      action: "继续发送",
    };
  return {
    title: "重新发起会话？",
    description: "第三方 Harness 中的会话无法匹配。",
    consequence: "继续将重建会话，并带入已有对话内容，然后重试本次消息。",
    action: "继续发送",
  };
}

export function ConversationSwitchDialog({
  pending,
  onClose,
}: {
  pending: ConversationSwitch | null;
  onClose: () => void;
}) {
  return pending ? <SwitchContent pending={pending} onClose={onClose} /> : null;
}
function SwitchContent({
  pending,
  onClose,
}: {
  pending: ConversationSwitch;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const prompt = switchPrompt(pending);
  return (
    <AlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={styles.overlay} />
        <AlertDialog.Content className={styles.dialog}>
          <div className={styles.heading}>
            <MessagesSquare size={18} aria-hidden />
            <AlertDialog.Title>{prompt.title}</AlertDialog.Title>
            <AlertDialog.Cancel
              className={styles.close}
              aria-label="关闭"
              disabled={saving}
            >
              <X size={18} />
            </AlertDialog.Cancel>
          </div>
          <AlertDialog.Description asChild>
            <div>
              <p>{prompt.description}</p>
              <p>{prompt.consequence}</p>
              <p className={styles.secondary}>当前对话和历史消息保留。</p>
            </div>
          </AlertDialog.Description>
          {error && <p role="alert">{error}</p>}
          <div className={styles.actions}>
            <AlertDialog.Cancel disabled={saving}>取消</AlertDialog.Cancel>
            <AlertDialog.Action
              disabled={saving}
              onClick={async (event) => {
                event.preventDefault();
                setSaving(true);
                try {
                  await pending.confirm();
                  onClose();
                } catch (failure) {
                  if (isConversationLimitError(failure)) {
                    onClose();
                    return;
                  }
                  setError(
                    failure instanceof Error
                      ? failure.message
                      : "操作失败，请重试。",
                  );
                  setSaving(false);
                }
              }}
            >
              {saving ? "正在确认…" : prompt.action}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

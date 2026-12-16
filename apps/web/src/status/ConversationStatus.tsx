import { useState } from "react";
import { MessagesSquare, ChevronRight } from "lucide-react";
import { StatusPopover } from "./StatusPopover";
import { ReplyTimer } from "../components/ReplyActivity";
import type { AiTurn, Conversation } from "@solvemate/contracts";
import { conversationTasks } from "./state";
import styles from "./StatusBar.module.css";

export function ConversationStatus({
  conversations,
  turns,
  activeId,
  connectionErrors,
  onOpen,
}: {
  conversations: Conversation[];
  turns: Record<string, AiTurn>;
  activeId: string | null;
  connectionErrors: Record<string, string>;
  onOpen: (conversation: Conversation) => void;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const tasks = conversationTasks(
    conversations,
    turns,
    activeId,
    connectionErrors,
  ).filter(
    (item) =>
      !["回复失败", "回复结果待确认"].includes(item.label) ||
      !dismissed.includes(item.id),
  );
  const first = tasks[0];
  const busy = !!first && !first.attention;
  const label = first?.attention
    ? first.label
    : tasks.length > 1
      ? tasks.every((task) => task.label === "正在回复…")
        ? `${tasks.length} 个对话正在回复…`
        : `${tasks.length} 个对话处理中…`
      : (first?.label ?? "AI 空闲");
  const tone =
    first?.label === "回复失败" ? "danger" : first ? "active" : "neutral";
  return (
    <StatusPopover
      category="对话状态"
      value={label}
      tone={tone}
      busy={busy}
      open={open}
      onOpenChange={setOpen}
    >
      {!!tasks.length && (
        <div className={styles.taskList}>
          {tasks.map((task) => (
            <div className={styles.taskCard} key={task.id}>
              <button
                className={styles.task}
                onClick={() => {
                  onOpen(task.conversation);
                  setOpen(false);
                }}
              >
                <MessagesSquare aria-hidden="true" />
                <strong title={task.conversation.title}>
                  {task.conversation.title}
                </strong>
                {task.label === "正在回复…" ? (
                  <ReplyTimer
                    startedAt={task.startedAt}
                    className={styles.taskMeta}
                  />
                ) : tasks.length > 1 ? (
                  <span className={styles.taskMeta}>{task.label}</span>
                ) : null}
                <ChevronRight aria-hidden="true" />
              </button>
              {(task.error || task.label === "回复失败") && (
                <div className={styles.taskDetails}>
                  {task.error && <p className={styles.error}>{task.error}</p>}
                  {["回复失败", "回复结果待确认"].includes(task.label) && (
                    <button
                      onClick={() =>
                        setDismissed((previous) => [...previous, task.id])
                      }
                    >
                      {task.label === "回复失败" ? "关闭失败提示" : "关闭提示"}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </StatusPopover>
  );
}

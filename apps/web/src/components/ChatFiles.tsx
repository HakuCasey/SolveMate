import type { ChatFile } from "@solvemate/contracts";
import { File, X } from "lucide-react";
import { useState } from "react";
import { Popover } from "radix-ui";
import { localRequest } from "../storage/local-client";
import { localPathHref } from "./message-links";
import { openSystemTarget } from "../settings/paths";
import styles from "./ChatFiles.module.css";
import { PopoverPanel } from "./PopoverPanel";

export const chatFileLimit = 10;
export async function saveChatFile(
  file: File,
  signal: AbortSignal,
): Promise<ChatFile> {
  if (file.size > 100 * 1024 * 1024)
    throw new Error("单个文件不能超过 100 MiB。");
  return (
    await localRequest(`/chat-files?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      body: file,
      signal,
      headers: { "Content-Type": "application/octet-stream" },
    })
  ).json();
}

export function ChatFiles({
  files,
  onRemove,
  compact = false,
}: {
  files: readonly ChatFile[];
  onRemove?: (id: string) => void;
  compact?: boolean;
}) {
  const [error, setError] = useState("");
  async function open(file: ChatFile) {
    try {
      const result = await localRequest(`/chat-files/${file.id}`);
      const { path } = (await result.json()) as { path: string };
      await openSystemTarget(localPathHref(path));
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法打开附件路径。");
    }
  }
  if (!files.length) return null;
  return (
    <div className={styles.files} data-compact={compact} aria-label="文件附件">
      {(compact ? files.slice(0, 2) : files).map((file) => (
        <span className={styles.file} key={file.id}>
          <button
            type="button"
            title={`打开文件路径：${file.name}`}
            aria-label={`打开文件路径：${file.name}`}
            onClick={() => void open(file)}
          >
            <File size={16} aria-hidden="true" />
            <span>{file.name}</span>
          </button>
          {onRemove && (
            <button
              type="button"
              title={`移除附件：${file.name}`}
              aria-label={`移除附件：${file.name}`}
              onClick={() => onRemove(file.id)}
            >
              <X size={14} />
            </button>
          )}
        </span>
      ))}
      {compact && files.length > 2 && (
        <Popover.Root>
          <Popover.Trigger
            className={styles.more}
            aria-label={`查看全部 ${files.length} 个文件附件`}
            title="查看全部附件"
          >
            +{files.length - 2}
          </Popover.Trigger>
          <Popover.Portal>
            <PopoverPanel
              side="top"
              align="start"
              maxWidth={360}
              padding={10}
              aria-label="全部文件附件"
            >
              <ChatFiles files={files} />
            </PopoverPanel>
          </Popover.Portal>
        </Popover.Root>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

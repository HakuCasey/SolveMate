import type { ChatFile } from "@solvemate/contracts";
import { ChatFiles } from "./ChatFiles";
import { ChatImages } from "./ChatImages";
import styles from "./ChatAttachments.module.css";

/** 消息、输入框和队列共用附件展示；移除只改变调用方的关联。 */
export function ChatAttachments({
  files = [],
  imageIds = [],
  compact = false,
  onRemoveFile,
  onRemoveImage,
}: {
  files?: readonly ChatFile[];
  imageIds?: readonly string[];
  compact?: boolean;
  onRemoveFile?: (id: string) => void;
  onRemoveImage?: (id: string) => void;
}) {
  if (!files.length && !imageIds.length) return null;
  return (
    <div className={styles.attachments} data-compact={compact}>
      <ChatImages ids={imageIds} compact={compact} onRemove={onRemoveImage} />
      <ChatFiles files={files} compact={compact} onRemove={onRemoveFile} />
    </div>
  );
}

import { ImageOff, X } from "lucide-react";
import { Dialog, Popover } from "radix-ui";
import { PopoverPanel } from "./PopoverPanel";
import { useEffect, useState } from "react";
import { localRequest } from "../storage/local-client";
import styles from "./ChatImages.module.css";

export const chatImageLimit = 4;

export async function saveChatImage(file: File, signal: AbortSignal) {
  const response = await localRequest("/chat-images", {
    method: "POST",
    body: file,
    headers: { "Content-Type": "application/octet-stream" },
    signal,
  });
  const { name } = (await response.json()) as { name: string };
  return name;
}

function ChatImage({ id, remove }: { id: string; remove?: () => void }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void localRequest(`/chat-images/${encodeURIComponent(id)}`, {
      signal: controller.signal,
    })
      .then((response) => response.blob())
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);
  return (
    <div className={styles.image}>
      <Dialog.Root>
        <Dialog.Trigger
          className={styles.thumbnail}
          disabled={!url}
          aria-label="查看图片"
          title={failed ? "图片无法读取" : "查看图片"}
        >
          {url ? <img src={url} alt="" /> : <ImageOff aria-hidden="true" />}
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className={styles.overlay} />
          <Dialog.Content
            className={styles.preview}
            aria-describedby={undefined}
          >
            <Dialog.Title className={styles.previewTitle}>
              图片预览
            </Dialog.Title>
            <Dialog.Close
              className={styles.closePreview}
              aria-label="关闭图片预览"
            >
              <X aria-hidden="true" />
            </Dialog.Close>
            {url && <img src={url} alt="对话附件" />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {remove && (
        <button
          type="button"
          className={styles.remove}
          onClick={remove}
          aria-label="移除图片"
          title="移除图片"
        >
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function ChatImages({
  ids,
  onRemove,
  compact = false,
}: {
  ids: readonly string[];
  onRemove?: (id: string) => void;
  compact?: boolean;
}) {
  if (!ids.length) return null;
  return (
    <div className={styles.images} data-compact={compact}>
      {(compact ? ids.slice(0, 2) : ids).map((id) => (
        <ChatImage key={id} id={id} remove={onRemove && (() => onRemove(id))} />
      ))}
      {compact && ids.length > 2 && (
        <Popover.Root>
          <Popover.Trigger
            className={styles.more}
            aria-label={`查看全部 ${ids.length} 张图片`}
            title="查看全部图片"
          >
            +{ids.length - 2}
          </Popover.Trigger>
          <Popover.Portal>
            <PopoverPanel
              side="top"
              align="start"
              maxWidth={360}
              padding={10}
              aria-label="全部图片附件"
            >
              <ChatImages ids={ids} />
            </PopoverPanel>
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}

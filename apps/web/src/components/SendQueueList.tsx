import { ArrowUp, Link, Pencil, SendHorizontal, Trash2 } from "lucide-react";
import type { QueuedQuestion, SendQueue } from "../ai/useSendQueue";
import { moveEntries } from "../state/entry-order";
import { ReorderError, ReorderGrip } from "./ReorderGrip";
import { useListReorder } from "./useListReorder";
import styles from "./SendQueueList.module.css";
import { ChatAttachments } from "./ChatAttachments";

export function SendQueueList({
  queue,
  running,
  onEdit,
  onError,
}: {
  queue: SendQueue;
  running: boolean;
  onEdit: (item: QueuedQuestion) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const items = queue.items;
  const reorder = useListReorder(async (_scope, move) => {
    const ordered = moveEntries(items, move);
    if (ordered === items) return;
    await queue.reorder(
      queue.items.map(({ id }) => id),
      ordered.map(({ id }) => id),
    );
  });
  if (!items.length && !queue.paused) return null;
  return (
    <section className={styles.queue} aria-label="待发送消息">
      {queue.paused && (
        <div className={styles.pauseNotice}>
          <span>发送已暂停</span>
          <button
            type="button"
            onClick={() => void queue.resume().catch(onError)}
          >
            继续发送
          </button>
        </div>
      )}
      {items.length > 0 && (
        <ol className={styles.items} data-reorder-scroll>
          {items.map((item) => {
            const label =
              item.text ||
              item.files?.map((file) => file.name).join("、") ||
              "图片消息";
            const steer = running && queue.canSteer;
            const send = queue.paused && !running;
            const references =
              item.references.length + Number(!!item.readingContext);
            const titles = [
              ...item.references.map(({ title }) => title),
              ...(item.readingContext ? [item.readingContext.title] : []),
            ];
            return (
              <li
                key={item.id}
                className={styles.row}
                {...reorder.rowProps(item.id)}
              >
                <ReorderGrip
                  reorder={reorder}
                  name={label}
                  disabled={!!item.delivery}
                />
                {item.text && (
                  <div className={styles.text} title={item.text}>
                    {item.text}
                  </div>
                )}
                {(!!item.files?.length || !!item.imageIds?.length) && (
                  <div className={styles.attachments} data-only={!item.text}>
                    <ChatAttachments
                      files={item.files}
                      imageIds={item.imageIds}
                      compact
                    />
                  </div>
                )}
                <div className={styles.controls}>
                  {item.delivery && (
                    <span className={styles.delivery} role="status">
                      {item.delivery === "steering"
                        ? "正在引导…"
                        : "送达待确认"}
                    </span>
                  )}
                  {references > 0 && (
                    <span
                      className={styles.references}
                      title={titles.join("、")}
                      aria-label={`${references} 条引用`}
                    >
                      <Link aria-hidden="true" /> {references}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={item.delivery === "steering"}
                    aria-label={`移除待发送消息：${label}`}
                    title="移除"
                    onClick={() =>
                      void queue.edit(item, "remove").catch(onError)
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={!!item.delivery}
                    aria-label={`编辑待发送消息：${label}`}
                    title="编辑"
                    onClick={() => void onEdit(item).catch(onError)}
                  >
                    <Pencil aria-hidden="true" />
                  </button>
                  {(steer || send) && (
                    <button
                      type="button"
                      className={styles.primaryAction}
                      disabled={!!item.delivery}
                      aria-label={`${steer ? "引导" : "发送这条"}：${label}`}
                      title={steer ? "引导" : "发送这条"}
                      onClick={() =>
                        void (
                          steer ? queue.steer(item) : queue.edit(item, "send")
                        ).catch(onError)
                      }
                    >
                      {steer ? (
                        <SendHorizontal aria-hidden="true" />
                      ) : (
                        <ArrowUp aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <ReorderError reorder={reorder} />
    </section>
  );
}

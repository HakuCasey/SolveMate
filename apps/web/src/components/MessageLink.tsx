import { useRef, useState, type ReactNode } from "react";
import { ContextMenu } from "radix-ui";
import { Copy, ExternalLink, FolderOpen } from "lucide-react";
import {
  copyMessagePath,
  openSystemTarget,
  type MessageLocation,
} from "../settings/paths";
import { logError } from "../logger";
import { openableTarget } from "./message-links";
import styles from "./Markdown.module.css";
import menuStyles from "./MessageLink.module.css";

export function MessageLink({
  href,
  children,
  location,
}: {
  href?: string;
  children: ReactNode;
  location?: MessageLocation;
}) {
  const pending = useRef(false);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!href || !openableTarget(href))
    return href?.startsWith("#") ? (
      <a href={href}>{children}</a>
    ) : (
      <span>{children}</span>
    );
  const local = !/^https?:/i.test(href);
  const target = href;
  async function perform(action: "reveal" | "open" | "copy") {
    if (pending.current) return;
    pending.current = true;
    setOpening(true);
    setError("");
    setCopied(false);
    try {
      if (action === "copy") {
        await copyMessagePath(target, location);
        setCopied(true);
      } else {
        await openSystemTarget(target, location, action);
      }
    } catch (failure) {
      logError("Message link action failed", failure);
      setError(
        failure instanceof Error && failure.name !== "NotAllowedError"
          ? failure.message
          : action === "copy"
            ? "无法复制文件路径，请检查剪贴板权限后重试。"
            : "无法打开链接，请重试。",
      );
    } finally {
      pending.current = false;
      setOpening(false);
    }
  }
  const link = (
    <a
      href={href}
      title={local ? "打开文件路径" : `在默认浏览器中打开 · ${href}`}
      aria-disabled={opening || undefined}
      onKeyDown={(event) => {
        if (
          !local ||
          !(
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          )
        )
          return;
        event.preventDefault();
        // Radix 以 contextmenu 的坐标定位；键盘入口复用同一事件，不另维护菜单状态。
        const bounds = event.currentTarget.getBoundingClientRect();
        event.currentTarget.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: bounds.left,
            clientY: bounds.bottom,
          }),
        );
      }}
      onClick={(event) => {
        event.preventDefault();
        void perform("reveal");
      }}
    >
      {children}
    </a>
  );
  return (
    <>
      {local ? (
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>{link}</ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content
              className={menuStyles.menu}
              collisionPadding={8}
              aria-label="文件操作"
            >
              <ContextMenu.Item
                className={menuStyles.item}
                disabled={opening}
                onSelect={() => void perform("reveal")}
              >
                <FolderOpen aria-hidden="true" />
                打开文件路径
                <span className={menuStyles.defaultAction} aria-hidden="true">
                  默认
                </span>
              </ContextMenu.Item>
              <ContextMenu.Item
                className={menuStyles.item}
                disabled={opening}
                onSelect={() => void perform("open")}
              >
                <ExternalLink aria-hidden="true" />
                打开文件
              </ContextMenu.Item>
              <ContextMenu.Separator className={menuStyles.separator} />
              <ContextMenu.Item
                className={menuStyles.item}
                disabled={opening}
                onSelect={() => void perform("copy")}
              >
                <Copy aria-hidden="true" />
                复制文件路径
              </ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      ) : (
        link
      )}
      {copied && (
        <span role="status" className={menuStyles.copyFeedback}>
          已复制文件路径
        </span>
      )}
      {error && (
        <span role="alert" className={styles.linkError}>
          {error}
        </span>
      )}
    </>
  );
}

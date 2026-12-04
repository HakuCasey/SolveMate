import { MessageLink } from "./MessageLink";
import {
  isLocalTarget,
  localPathHref,
  messageUrlTransform,
  remarkPathLinks,
} from "./message-links";
import type { MessageLocation } from "../settings/paths";
import { useLayoutEffect, useMemo, useRef } from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { noteImagePresentation } from "./note-images";
import { NoteImage } from "./NoteImage";
import { observeFormulas, wrapMarkdownFormulas } from "./formula-layout";
import "./formula-layout.css";
import styles from "./Markdown.module.css";

import { normalizeMathDelimiters } from "../reading/normalize-math";
export { normalizeMathDelimiters } from "../reading/normalize-math";

interface MarkdownProps {
  children: string;
  className?: string;
  printImages?: ReadonlyMap<string, string>;
  noteImages?: boolean;
  linkLocation?: MessageLocation;
}

const noteImageComponents: Components = {
  img: ({ src, alt, title }) => (
    <span data-note-image="">
      <NoteImage source={src ?? ""} alt={alt} title={title} preview />
    </span>
  ),
};

export function Markdown({
  children,
  className,
  printImages,
  noteImages = false,
  linkLocation,
}: MarkdownProps) {
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (content.current) return observeFormulas(content.current);
  }, [children]);
  const conversationId = linkLocation?.conversationId;
  const messageId = linkLocation?.messageId;
  const messageLinks = linkLocation !== undefined;
  // 保持渲染组件身份稳定，避免父层刷新清掉链接的打开状态和错误提示。
  const components = useMemo<Components>(() => {
    const linkLocation = messageLinks
      ? { conversationId, messageId }
      : undefined;
    return {
      ...(printImages
        ? {
            img: ({ src, alt, title }) => {
              const { source, width } = noteImagePresentation(src ?? "");
              return (
                <img
                  src={printImages.get(source)}
                  alt={alt}
                  title={title}
                  width={width}
                />
              );
            },
          }
        : noteImages
          ? noteImageComponents
          : {}),
      ...(linkLocation && !printImages
        ? {
            a: ({ href, children }) => (
              <MessageLink href={href} location={linkLocation}>
                {children}
              </MessageLink>
            ),
          }
        : {}),
      ...(linkLocation
        ? {
            code: ({ children, className }) => {
              const value = String(children);
              return (
                <code className={className}>
                  {!className &&
                  !value.includes("\n") &&
                  isLocalTarget(value) ? (
                    <MessageLink
                      href={localPathHref(value)}
                      location={linkLocation}
                    >
                      {children}
                    </MessageLink>
                  ) : (
                    children
                  )}
                </code>
              );
            },
          }
        : {}),
    };
  }, [printImages, noteImages, messageLinks, conversationId, messageId]);
  return (
    <div
      ref={content}
      className={[styles.content, className].filter(Boolean).join(" ")}
    >
      <ReactMarkdown
        components={components}
        urlTransform={(url, key) =>
          printImages
            ? key === "src"
              ? url
              : defaultUrlTransform(url)
            : linkLocation
              ? messageUrlTransform(url, key)
              : defaultUrlTransform(url)
        }
        skipHtml
        remarkPlugins={[
          remarkGfm,
          remarkMath,
          ...(linkLocation ? [remarkPathLinks] : []),
        ]}
        rehypePlugins={[
          [
            rehypeKatex,
            { throwOnError: false, trust: false, strict: "ignore" },
          ],
          wrapMarkdownFormulas,
        ]}
      >
        {normalizeMathDelimiters(children)}
      </ReactMarkdown>
    </div>
  );
}

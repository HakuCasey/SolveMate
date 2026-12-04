import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";
import {
  isLocalTarget,
  localPathHref,
  messageUrlTransform,
  openableTarget,
} from "./message-links";

describe("message links", () => {
  it.each([
    "https://example.org/a",
    "/Users/me/结果.pdf",
    "file:///Users/me/a%20b.pdf",
    "C:\\Users\\me\\结果.pdf",
    "C:%5CUsers%5Cme%5C%E7%BB%93%E6%9E%9C.pdf",
    "./output/a.pdf",
    "output/a.pdf",
  ])("opens an explicit link %s", (target) => {
    expect(openableTarget(target)).toBe(true);
    expect(messageUrlTransform(target, "href")).toBe(target);
  });
  it.each([
    "javascript:alert(1)",
    "data:text/html,test",
    "command:run",
    "//example.org/a",
    "\\\\server\\share",
    "#section",
    "bad\u0000path",
  ])("does not dispatch %s to the system", (target) => {
    expect(openableTarget(target)).toBe(false);
  });
  it("does not turn ordinary inline code into a path or permit local image loading", () => {
    expect(isLocalTarget("printf(x)")).toBe(false);
    expect(messageUrlTransform("file:///secret.png", "src")).toBe("");
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        children:
          "[文件](file:///tmp/a.pdf)\n\n`/tmp/b.pdf`\n\n```sh\n/tmp/c.pdf\n```\n\n[恶意](javascript:alert)",
        linkLocation: { conversationId: "c", messageId: "m" },
      }),
    );
    expect(html).toContain('href="file:///tmp/a.pdf"');
    expect(html).toContain('href="/tmp/b.pdf"');
    expect(html).not.toContain('href="/tmp/c.pdf"');
    expect(html).not.toContain('href="javascript:');
  });

  it("encodes literal paths once and keeps Markdown URL destinations intact", () => {
    expect(localPathHref("/tmp/结果%20 文件#1?.pdf")).toBe(
      "/tmp/%E7%BB%93%E6%9E%9C%2520%20%E6%96%87%E4%BB%B6%231%3F.pdf",
    );
    expect(localPathHref("C:\\Users\\me\\结果.pdf")).toBe(
      "C:/Users/me/%E7%BB%93%E6%9E%9C.pdf",
    );
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        children:
          "[回答要求.pptx](/Users/haku/Documents/SolveMate/回答要求.pptx)\n\n`/tmp/结果%20 文件.pdf`\n\n/tmp/结果%20文件.pdf\n\n[百分号](file:///tmp/%2520.pdf)",
        linkLocation: { conversationId: "c", messageId: "m" },
      }),
    );
    expect(html).toContain(
      'href="/Users/haku/Documents/SolveMate/%E5%9B%9E%E7%AD%94%E8%A6%81%E6%B1%82.pptx"',
    );
    expect(html).toContain(
      'href="/tmp/%E7%BB%93%E6%9E%9C%2520%20%E6%96%87%E4%BB%B6.pdf"',
    );
    expect(html).toContain(
      'href="/tmp/%E7%BB%93%E6%9E%9C%2520%E6%96%87%E4%BB%B6.pdf"',
    );
    expect(html).toContain('href="file:///tmp/%2520.pdf"');
  });
});

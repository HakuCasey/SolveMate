import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReplyActivity } from "./ReplyActivity";

const notice = "已连续 5 分钟未收到新进展，可以继续等待，也可以停止生成。";

function render(waitingForProgress: boolean, received = true) {
  return renderToStaticMarkup(
    createElement(ReplyActivity, {
      phase: "tool",
      received,
      disconnected: false,
      waitingForProgress,
    }),
  );
}

describe("generation waiting notice", () => {
  it("shows only the confirmed sentence even when partial content was received", () => {
    const html = render(true);
    expect(html).toContain(notice);
    expect(html).not.toContain("正在执行工具");
    expect(html).not.toContain("中断");
    expect(html).not.toContain("还未收到回复正文");
    expect(render(true, false)).toContain(notice);
  });

  it("removes the notice when the Harness reports further progress", () => {
    const html = render(false);
    expect(html).not.toContain(notice);
    expect(html).toContain("正在执行工具");
  });
});

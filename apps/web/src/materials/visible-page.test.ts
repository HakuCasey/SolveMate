import { describe, expect, it } from "vitest";
import { primaryVisiblePage } from "./visible-page";

describe("current page in continuous reading", () => {
  it("uses the main visible page instead of the sliver of the previous page", () => {
    const pages = [
      { number: 1, visibleRect: { width: 600, height: 12 } },
      { number: 2, visibleRect: { width: 600, height: 650 } },
    ];
    expect(primaryVisiblePage(pages)?.number).toBe(2);
    expect(primaryVisiblePage([...pages].reverse())?.number).toBe(2);
  });
  it("ignores offscreen pages and keeps the earlier page on an equal-area boundary", () => {
    expect(
      primaryVisiblePage([{ visibleRect: { width: 0, height: 900 } }]),
    ).toBeUndefined();
    const pages = [
      { number: 2, visibleRect: { width: 600, height: 300 } },
      { number: 3, visibleRect: { width: 600, height: 300 } },
    ];
    expect(primaryVisiblePage(pages)?.number).toBe(2);
  });
});

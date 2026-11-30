import { MarkdownPlugin } from "@platejs/markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { normalizeMathDelimiters } from "../reading/normalize-math";

export const noteMarkdownPlugin = MarkdownPlugin.configure({
  options: { remarkPlugins: [remarkGfm, remarkMath] },
});

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

/** 比较正文语义，忽略串行化时重排的源码位置及列表空行。 */
export function sameMarkdownContent(a: string, b: string) {
  const comparable = (value: string) =>
    JSON.stringify(
      parser.parse(normalizeMathDelimiters(value)),
      (key, item: unknown) =>
        key === "position" || key === "spread" ? undefined : item,
    );
  return comparable(a) === comparable(b);
}

import {
  MarkdownPlugin,
  convertChildrenDeserialize,
  defaultRules,
  type MdRules,
} from "@platejs/markdown";
import { KEYS, NodeApi, TextApi, type SlateEditor } from "platejs";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { normalizeMathDelimiters } from "../reading/normalize-math";

export const noteMarkdownPlugin = MarkdownPlugin.configure({
  options: {
    remarkPlugins: [remarkGfm, remarkMath],
    rules: {
      p: {
        deserialize: (node, decoration, options) => {
          if (!node.children.some(({ type }) => type === "image")) {
            return defaultRules.p!.deserialize!(node, decoration, options);
          }
          // 同段图片保留在同一个段落，空行分隔的仍是独立段落。
          return {
            type: options.editor?.getType(KEYS.p) ?? KEYS.p,
            children: convertChildrenDeserialize(
              node.children,
              decoration,
              options,
            ),
          };
        },
      },
      img: {
        serialize: ({ caption, title, url }) => ({
          type: "image",
          url,
          title: typeof title === "string" ? title : undefined,
          alt: caption?.map((child) => NodeApi.string(child)).join(""),
        }),
      },
    } satisfies MdRules,
  },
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

export function serializeVisualNote(editor: SlateEditor) {
  // 空段落的 Markdown 串行化会生成零宽占位字符。正文为空时直接保存空字符串，
  // 以编辑器节点判断，避免把图片、公式或分隔线这类无文字内容一起清掉。
  if (editor.children.every((node) => editor.api.isEmpty(node))) return "";
  return editor.getApi(MarkdownPlugin).markdown.serialize({
    // 非文本块后的空段落供编辑时落光标，写入内容后才进入正文。
    value: editor.children.filter((node) => {
      const child = node.children[0];
      return !(
        node.type === KEYS.p &&
        node.noteContinuation === true &&
        node.children.length === 1 &&
        TextApi.isText(child) &&
        child.text === ""
      );
    }),
  });
}

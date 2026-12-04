import type { Definition, Image, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

function descendants(root: Root) {
  const nodes: RootContent[] = [];
  function visit(node: Root | RootContent) {
    if (node.type !== "root") nodes.push(node);
    if ("children" in node) node.children.forEach(visit);
  }
  visit(root);
  return nodes;
}

/** 解析真实图片和引用式图片，代码块及行内代码里的示例保持原样。 */
export function markdownImages(markdown: string) {
  const nodes = descendants(parser.parse(markdown));
  const definitions = new Map<string, Definition>();
  for (const node of nodes) {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
  }

  return nodes.flatMap<{ alt: string; target: Image | Definition }>((node) => {
    if (node.type === "image") return [{ alt: node.alt ?? "", target: node }];
    if (node.type !== "imageReference") return [];
    const target = definitions.get(node.identifier);
    return target ? [{ alt: node.alt ?? "", target }] : [];
  });
}

export function rewriteMarkdownImages(
  markdown: string,
  replacements: ReadonlyMap<string, string>,
) {
  const targets = new Set(markdownImages(markdown).map(({ target }) => target));
  const edits = [];
  for (const node of targets) {
    const replacement = replacements.get(node.url);
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (replacement === undefined || start === undefined || end === undefined)
      continue;
    const escape = (value: string) => value.replace(/[\\[\]&]/g, "\\$&");
    const title = node.title
      ? ' "' +
        node.title.replace(/[\\"&]/g, "\\$&").replace(/\r?\n/g, " ") +
        '"'
      : "";
    const label =
      node.type === "definition"
        ? /^\[(?:\\.|[^\]\\])*\]:/.exec(markdown.slice(start, end))?.[0]
        : undefined;
    if (node.type === "definition" && !label)
      throw new Error(`无法读取图片引用：${node.url}`);
    const text = label
      ? `${label} ${replacement}${title}`
      : `![${escape((node.type === "image" ? node.alt : "") ?? "")}](${replacement}${title})`;
    edits.push({ start, end, text });
  }
  let result = markdown;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  return result;
}

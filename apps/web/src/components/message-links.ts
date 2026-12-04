import type { Root, RootContent } from "mdast";
import { defaultUrlTransform } from "react-markdown";

/** 普通正文只识别明确的本机路径，Markdown 链接另允许相对文件地址。 */
function hasControlCharacters(value: string) {
  return Array.from(value).some(
    (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
  );
}

export function isLocalTarget(value: string) {
  return (
    /^(?:file:\/\/|\/(?!\/)|~\/|[A-Za-z]:(?:[\\/]|%5c|%2f)|\.{1,2}\/)/i.test(
      value,
    ) && !hasControlCharacters(value)
  );
}
/** 裸路径和行内代码是文件名，Markdown 链接目标则已经是 URL；不能混用解码规则。 */
export function localPathHref(value: string) {
  if (/^file:/i.test(value)) return value;
  const path = /^[a-z]:\\/i.test(value) ? value.replaceAll("\\", "/") : value;
  return encodeURI(path).replace(/[?#]/g, encodeURIComponent);
}
export function openableTarget(value: string) {
  if (
    !value.trim() ||
    hasControlCharacters(value) ||
    value.startsWith("//") ||
    value.startsWith("\\\\")
  )
    return false;
  if (/^https?:\/\//i.test(value) || isLocalTarget(value)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[#?]/.test(value);
}
export function messageUrlTransform(url: string, key: string) {
  return key === "href" && openableTarget(url) ? url : defaultUrlTransform(url);
}

/** 单独成段的明确路径可点击；不遍历链接或代码，避免改变代码含义。 */
export function remarkPathLinks() {
  return (tree: Root) => {
    function visit(node: Root | RootContent) {
      if (node.type === "paragraph" && node.children.length === 1) {
        const text = node.children[0];
        if (text.type === "text" && isLocalTarget(text.value.trim())) {
          node.children = [
            {
              type: "link",
              url: localPathHref(text.value.trim()),
              children: [{ type: "text", value: text.value }],
            },
          ];
        }
      } else if ("children" in node && node.type !== "link") {
        for (const child of node.children) visit(child);
      }
    }
    visit(tree);
  };
}

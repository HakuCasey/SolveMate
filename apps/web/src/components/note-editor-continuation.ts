import { createSlatePlugin, ElementApi, KEYS, PathApi } from "platejs";
import { isImageParagraph } from "./note-editor-images";

function needsAdjacentParagraph(node: unknown): boolean {
  return (
    ElementApi.isElement(node) &&
    (node.type === KEYS.equation ||
      node.type === KEYS.hr ||
      node.type === KEYS.table ||
      isImageParagraph(node))
  );
}

export const noteContinuationPlugin = createSlatePlugin({
  key: "noteContinuation",
}).overrideEditor(({ editor, tf: { normalizeNode } }) => ({
  transforms: {
    normalizeNode(entry, options) {
      // 先让 Slate 为行内节点补齐两侧的可编辑文本，再处理段落之间的落点。
      normalizeNode(entry, options);
      const [, path] = entry;
      if (
        path.length !== 1 ||
        !needsAdjacentParagraph(editor.children[path[0]])
      )
        return;

      const next = PathApi.next(path);
      const following = editor.children[next[0]];
      if (path[0] > 0 && following && !needsAdjacentParagraph(following))
        return;
      editor.tf.insertNodes(
        { type: KEYS.p, children: [{ text: "" }], noteContinuation: true },
        { at: path[0] === 0 ? path : next },
      );
    },
  },
}));

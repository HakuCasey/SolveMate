import type { At, SlateEditor } from "platejs";

export function restoreNoteFocus(editor: SlateEditor, at?: At) {
  if (at) editor.tf.select(at);
  // 等 Slate 提交这次操作后再聚焦，避免它因为选区尚未同步而用计时器重试。
  queueMicrotask(() => {
    const content = editor.api.toDOMNode(editor);
    if (!content?.isContentEditable) return;
    if (content.ownerDocument.activeElement !== content) {
      editor.tf.blur();
      editor.tf.focus();
      return;
    }
    // 浏览器可能在点击非文本块后仍把原生光标放进只读占位符。
    const current = editor.selection;
    if (!at || !current) return;
    const anchor = editor.api.toDOMPoint(current.anchor);
    const focus = editor.api.toDOMPoint(current.focus);
    if (anchor && focus)
      content.ownerDocument
        .getSelection()
        ?.setBaseAndExtent(anchor[0], anchor[1], focus[0], focus[1]);
  });
}

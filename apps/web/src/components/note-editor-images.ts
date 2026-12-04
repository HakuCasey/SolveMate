import {
  ElementApi,
  KEYS,
  PathApi,
  TextApi,
  type SlateEditor,
  type TElement,
} from "platejs";
import type { NoteImageReference } from "./note-images";

export type NoteImageDrop = "left" | "right" | "above" | "below";

export function noteImageParagraph({ url, alt }: NoteImageReference): TElement {
  return {
    type: KEYS.p,
    children: [
      {
        type: KEYS.img,
        url,
        caption: [{ text: alt }],
        children: [{ text: "" }],
      },
    ],
  };
}

export function isImageParagraph(node: TElement) {
  let hasImage = false;
  return (
    node.type === KEYS.p &&
    node.children.every((child) => {
      if (TextApi.isText(child)) return !child.text.trim();
      if (child.type !== KEYS.img) return false;
      hasImage = true;
      return true;
    }) &&
    hasImage
  );
}

export function moveNoteImage(
  editor: SlateEditor,
  image: TElement,
  target: TElement,
  drop: NoteImageDrop,
) {
  const from = editor.api.findPath(image);
  const to = editor.api.findPath(target);
  if (!from || !to || PathApi.equals(from, to)) return;
  const parentPath = PathApi.parent(from);
  const parent = editor.api.node(parentPath)?.[0];
  const cleanUp = ElementApi.isElement(parent) && isImageParagraph(parent);
  editor.tf.withNewBatch(() =>
    editor.tf.withoutNormalizing(() => {
      const sourceParent = editor.api.pathRef(parentPath);
      const destination = editor.api.pathRef(to);
      editor.tf.removeNodes({ at: from });
      const targetPath = destination.unref();
      if (targetPath) {
        if (drop === "left" || drop === "right") {
          const at = drop === "left" ? targetPath : PathApi.next(targetPath);
          editor.tf.insertNodes(image, { at });
        } else {
          const path = PathApi.parent(targetPath);
          const at = drop === "above" ? path : PathApi.next(path);
          editor.tf.insertNodes({ type: KEYS.p, children: [image] }, { at });
        }
      }
      const remainingPath = sourceParent.unref();
      const remaining = remainingPath && editor.api.node(remainingPath)?.[0];
      if (
        cleanUp &&
        remainingPath &&
        ElementApi.isElement(remaining) &&
        remaining.children.every(
          (child) => TextApi.isText(child) && !child.text.trim(),
        )
      ) {
        editor.tf.removeNodes({ at: remainingPath });
      }
    }),
  );
}

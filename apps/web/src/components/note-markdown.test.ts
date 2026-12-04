import { MarkdownPlugin } from "@platejs/markdown";
import {
  createSlateEditor,
  createSlatePlugin,
  KEYS,
  TextApi,
  type TElement,
} from "platejs";
import { describe, expect, it } from "vitest";
import { noteContinuationPlugin } from "./note-editor-continuation";
import { moveNoteImage, noteImageParagraph } from "./note-editor-images";
import { noteMarkdownPlugin, sameMarkdownContent } from "./note-markdown";
import { markdownImages, rewriteMarkdownImages } from "./note-markdown-images";

const first = "![图 A](uploads/note-images/a.png#solvemate-width=220)";
const second = "![图 B](uploads/note-images/a.png#solvemate-width=180)";
const image = createSlatePlugin({
  key: KEYS.img,
  node: { isElement: true, isInline: true, isVoid: true },
});

function editorWithMarkdown(markdown: string, withContinuation = false) {
  return createSlateEditor({
    plugins: withContinuation
      ? [image, noteMarkdownPlugin, noteContinuationPlugin]
      : [image, noteMarkdownPlugin],
    shouldNormalizeEditor: true,
    value: (editor) =>
      editor.getApi(MarkdownPlugin).markdown.deserialize(markdown),
  });
}

function imageIn(
  editor: ReturnType<typeof editorWithMarkdown>,
  paragraph: number,
) {
  return editor.children[paragraph].children.find(
    (child): child is TElement => child.type === KEYS.img,
  )!;
}

describe("笔记图片排版", () => {
  it("在新插入及重开的图片段落两侧都保留可输入文本", () => {
    const reopened = editorWithMarkdown(first, true);
    const inserted = editorWithMarkdown("图片之前", true);
    inserted.tf.insertNodes(noteImageParagraph({ url: "a.png", alt: "图 A" }), {
      at: [1],
    });

    for (const editor of [reopened, inserted]) {
      const picture = imageIn(editor, 1);
      expect(editor.children[1].children).toEqual([
        { text: "" },
        picture,
        { text: "" },
      ]);
      const after = editor.api.after([1, 1]);
      expect(after).toEqual({ path: [1, 2], offset: 0 });
      editor.tf.select(after!);
      editor.tf.insertText("接着写");
      const trailing = editor.children[1].children[2];
      expect(TextApi.isText(trailing) && trailing.text).toBe("接着写");
    }
  });

  it("同一段的图片往返后保留次序和各自的宽度", () => {
    const markdown = `${first} ${second}\n\n下一段。`;
    const editor = editorWithMarkdown(markdown);
    const serialized = editor.getApi(MarkdownPlugin).markdown.serialize();
    expect(sameMarkdownContent(markdown, serialized)).toBe(true);
    expect(
      editor.children[0].children.filter((child) => child.type === KEYS.img),
    ).toHaveLength(2);
  });

  it("并排、撤销和移至下一段只移动指定引用", () => {
    const markdown = `${first}\n\n${second}\n\n下一段。`;
    const editor = editorWithMarkdown(markdown);
    const read = () => editor.getApi(MarkdownPlugin).markdown.serialize();
    moveNoteImage(editor, imageIn(editor, 1), imageIn(editor, 0), "right");
    expect(read().split("\n")[0]).toBe(`${first}${second}`);
    editor.tf.undo();
    expect(sameMarkdownContent(markdown, read())).toBe(true);

    moveNoteImage(editor, imageIn(editor, 1), imageIn(editor, 0), "left");
    const [b, a] = editor.children[0].children.filter(
      (child): child is TElement => child.type === KEYS.img,
    );
    moveNoteImage(editor, b, a, "below");
    expect(sameMarkdownContent(markdown, read())).toBe(true);
  });
});

it("rewrites image links while preserving formulas and code samples", () => {
  const body = [
    "公式 $x=2$",
    "![中文图片][图]",
    '[图]: <照片 1.png> "尺寸说明"',
    "`![示例](照片.png)`",
    '![另一张图](<照片 1.png> "尺寸说明")',
  ].join("\n\n");
  const updated = rewriteMarkdownImages(
    body,
    new Map([["照片 1.png", "images/file.png#solvemate-width=40"]]),
  );
  expect(updated).toContain(
    '[图]: images/file.png#solvemate-width=40 "尺寸说明"',
  );
  expect(updated).toContain(
    '![另一张图](images/file.png#solvemate-width=40 "尺寸说明")',
  );
  expect(updated).toContain("`![示例](照片.png)`");
  expect(updated).toContain("公式 $x=2$");
  expect(markdownImages(updated).map(({ alt }) => alt)).toEqual([
    "中文图片",
    "另一张图",
  ]);
});

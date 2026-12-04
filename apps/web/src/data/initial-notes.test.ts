import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { renderToString } from "katex";
import { createInitialData, createEmptyData } from "./catalog";
import { initializeNotes } from "../state/notes";

describe("首次安装的 SVM 笔记", () => {
  it("读取失败时的空白工作区不含安装示例", () => {
    expect(createEmptyData().noteLibrary!.notes).toEqual([]);
    expect(
      createInitialData().noteLibrary!.notes.map((note) => note.id),
    ).toEqual(["builtin-note-svm"]);
  });
  it("包含可解析的图片、表格、公式、列表、代码及行内格式", () => {
    const note = createInitialData().noteLibrary!.notes[0];
    const ast = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkMath)
      .parse(note.content);
    const types = new Set<string>();
    function visit(node: {
      type: string;
      value?: string;
      children?: typeof ast.children;
      checked?: boolean | null;
    }) {
      types.add(node.type);
      if (node.type === "inlineMath" || node.type === "math")
        expect(() =>
          renderToString(node.value!, { throwOnError: true }),
        ).not.toThrow();
      if (typeof node.checked === "boolean") types.add("task");
      node.children?.forEach(visit);
    }
    visit(ast);
    for (const type of [
      "heading",
      "paragraph",
      "image",
      "table",
      "math",
      "inlineMath",
      "code",
      "inlineCode",
      "strong",
      "emphasis",
      "delete",
      "list",
      "task",
      "blockquote",
      "link",
      "thematicBreak",
    ])
      expect(types.has(type), type).toBe(true);
  });

  it("已有笔记库、删除示例及缺少旧结构时均不补回示例", () => {
    const initial = createInitialData();
    expect(initializeNotes(initial)).toBe(initial);
    initial.noteLibrary!.notes = [];
    expect(initializeNotes(initial)).toBe(initial);
    delete initial.noteLibrary;
    expect(initializeNotes(initial).noteLibrary!.notes).toEqual([]);
  });
});

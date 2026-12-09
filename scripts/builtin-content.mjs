import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const root = new URL("../", import.meta.url);
const json = async (path) =>
  JSON.parse(await readFile(new URL(path, root), "utf8"));
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted(value[key])]),
    );
  return value;
}
export async function builtinContent() {
  const ppt = await json("packages/contracts/ppt-generation.json");
  const entries = [{ kind: "skills", value: ppt }];
  for (const name of ["question-development", "question-explanation"]) {
    const published = await json(`data/tools/${name}.json`);
    const { skill: instructions, ...fields } = published;
    const version = createHash("sha256")
      .update(JSON.stringify(sorted(published)))
      .digest("hex");
    entries.push({
      kind: "skills",
      value: { ...fields, instructions, version },
    });
  }
  entries.unshift({
    kind: "notes",
    value: {
      id: "builtin-note-svm",
      notebookId: "notebook-unclassified",
      title: "支持向量机：从间隔到分类",
      content: (
        await readFile(new URL("apps/web/src/data/svm-note.md", root), "utf8")
      ).replace(/\r\n/g, "\n"),
      tagIds: [],
      revision: 1,
      createdAt: null,
      updatedAt: null,
      origins: [],
    },
  });
  return JSON.stringify(entries, null, 2) + "\n";
}

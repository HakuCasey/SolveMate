import type { Note, Notebook, NoteOrigin } from "@solvemate/contracts";
import { customNoteTagIds } from "../state/notes";
import { Markdown } from "./Markdown";

const sideMarginMm = 18;
export const notebookPrintWidth = `${210 - 2 * sideMarginMm}mm`;

/** 导出使用固定白纸排版，不随当前界面明暗模式改变。 */
export const notebookPrintCss = `
@page { size: A4; margin: 19mm ${sideMarginMm}mm 20mm; @bottom-center { content: counter(page); font: 9pt sans-serif; color: #777; } }
body { --formula-font-size: 1.21em; margin: 0; color: #20252c; background: white; font: 11pt/1.8 "SolveMate Print", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; overflow-wrap: anywhere; }
h1 { margin: 10mm 0 3mm; font-size: 25pt; line-height: 1.4; }
h2 { font-size: 19pt; line-height: 1.5; margin: 0 0 6mm; }
h3 { font-size: 14pt; } h4 { font-size: 12pt; } h1,h2,h3,h4 { break-after: avoid; }
p { margin: 0 0 4mm; orphans: 3; widows: 3; }
a { color: #36557c; text-decoration: none; }
.cover { margin-bottom: 10mm; } .muted { color: #69717c; font-size: 9pt; }
.contents { padding-left: 6mm; } .note { break-before: page; }
pre { background: #f4f5f7; border: 1px solid #e1e4e9; border-radius: 4px; padding: 4mm; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 9pt; }
code { font-family: "SFMono-Regular", Consolas, "SolveMate Print", monospace; font-size: .9em; }
blockquote { margin: 4mm 0; border-left: 2px solid #b6bdc9; padding-left: 4mm; color: #4c5666; }
table { width: 100%; border-collapse: collapse; margin: 4mm 0; font-size: 10pt; }
th,td { padding: 2mm; border: 1px solid #d5d9df; text-align: left; } th { background: #f4f5f7; } thead { display: table-header-group; } tr { break-inside: avoid; }
[data-formula-fit="display"] { break-inside: avoid; }
img { max-width: 100%; max-height: 245mm; object-fit: contain; vertical-align: baseline; break-inside: avoid; }
hr { border: 0; border-top: 1px solid #ddd; margin: 6mm 0; }
`;

export function NotebookDocument({
  notebook,
  notes,
  tags,
  originLabel,
  printImages,
}: {
  notebook: Notebook;
  notes: Note[];
  tags: Record<string, string>;
  printImages?: ReadonlyMap<string, string>;
  originLabel?: (origin: NoteOrigin) => string;
}) {
  return (
    <main>
      <header className="cover">
        <h1>{notebook.title}</h1>
        <p className="muted">{notes.length} 篇笔记</p>
        {notes.length ? (
          <ol className="contents">
            {notes.map((note, index) => (
              <li key={note.id}>
                <a href={`#note-${index}`}>{note.title}</a>
              </li>
            ))}
          </ol>
        ) : (
          <p>这个笔记本还没有笔记。</p>
        )}
      </header>
      {notes.map((note, index) => (
        <section className="note" id={`note-${index}`} key={note.id}>
          <h2>{note.title}</h2>
          {customNoteTagIds(note).some((id) => tags[id]) && (
            <p className="muted">
              {customNoteTagIds(note)
                .map((id) => tags[id])
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {note.origins.map((origin, index) => (
            <p className="muted" key={index}>
              来源：
              {originLabel?.(origin) ??
                (origin.kind === "conversation"
                  ? "对话"
                  : `第 ${origin.pageNumber} 页`)}
            </p>
          ))}
          {note.sourceLabels?.map((label) => (
            <p className="muted" key={label}>
              来源：{label}
            </p>
          ))}
          <Markdown printImages={printImages}>{note.content}</Markdown>
        </section>
      ))}
    </main>
  );
}

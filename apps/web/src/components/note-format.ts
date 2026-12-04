export type NoteMode = "visual" | "markdown";
export type NoteFormat =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "quote"
  | "bold"
  | "italic"
  | "code"
  | "bullet"
  | "ordered"
  | "table"
  | "inline-formula"
  | "formula";

export function formatNoteSource(
  value: string,
  from: number,
  to: number,
  format: NoteFormat,
) {
  const selected = value.slice(from, to);
  if (format === "inline-formula") {
    const formula = selected.includes("\n") ? "x" : selected || "x";
    const end = selected.includes("\n") ? from : to;
    return {
      from,
      to: end,
      insert: `$${formula}$`,
      anchor: from + 1,
      head: from + formula.length + 1,
    };
  }
  const delimiter =
    format === "bold"
      ? "**"
      : format === "italic"
        ? "*"
        : format === "code"
          ? "`"
          : "";
  if (delimiter) {
    if (
      selected.startsWith(delimiter) &&
      selected.endsWith(delimiter) &&
      selected.length >= delimiter.length * 2
    ) {
      const insert = selected.slice(delimiter.length, -delimiter.length);
      return { from, to, insert, anchor: from, head: from + insert.length };
    }
    const insert = delimiter + selected + delimiter;
    return {
      from,
      to,
      insert,
      anchor: from + delimiter.length,
      head: from + delimiter.length + selected.length,
    };
  }
  if (format === "table" || format === "formula") {
    const start = from && value[from - 1] !== "\n" ? "\n\n" : "\n";
    const template =
      format === "table"
        ? "| 列一 | 列二 |\n| --- | --- |\n|  |  |"
        : `$$\n${selected || "x"}\n$$`;
    const insert = start + template + "\n\n";
    const anchor = from + start.length + (format === "table" ? 2 : 3);
    return {
      from,
      to,
      insert,
      anchor,
      head: anchor + (format === "table" ? 2 : (selected || "x").length),
    };
  }
  const start = from === 0 ? 0 : value.lastIndexOf("\n", from - 1) + 1;
  const end = value.indexOf("\n", to);
  const stop = end < 0 ? value.length : end;
  const prefix =
    format === "paragraph"
      ? ""
      : format === "quote"
        ? "> "
        : format === "bullet"
          ? "- "
          : format === "ordered"
            ? "1. "
            : "#".repeat(Number(format[1])) + " ";
  const insert = value
    .slice(start, stop)
    .split("\n")
    .map(
      (line, index) =>
        (format === "ordered" ? `${index + 1}. ` : prefix) +
        line.replace(/^ {0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/, ""),
    )
    .join("\n");
  return {
    from: start,
    to: stop,
    insert,
    anchor: from === to ? start + insert.length : start,
    head: start + insert.length,
  };
}

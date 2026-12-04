export const noteFileMetadataPrefix = "<!-- solvemate-note:v1 ";

type NoteFileMetadata = {
  title?: string;
  sourceLabels: string[];
};

/** 在可移植的 Markdown 文件中保存标题和来源说明。 */
export function writeNoteFile(content: string, metadata: NoteFileMetadata) {
  if (!metadata.title && !metadata.sourceLabels.length) return content;
  const serialized = JSON.stringify(metadata).replaceAll(
    "--",
    "\\u002d\\u002d",
  );
  return `${noteFileMetadataPrefix}${serialized} -->\n${content}`;
}

export function readNoteFile(source: string): {
  content: string;
  metadata?: NoteFileMetadata;
} {
  const fallback = { content: source };
  if (!source.startsWith(noteFileMetadataPrefix)) return fallback;
  const line = source.indexOf("\n");
  if (line < 0) return fallback;
  const header = source.slice(0, line).trimEnd();
  if (!header.endsWith(" -->")) return fallback;
  try {
    const metadata = JSON.parse(
      header.slice(noteFileMetadataPrefix.length, -4),
    ) as Partial<NoteFileMetadata>;
    if (
      !Array.isArray(metadata?.sourceLabels) ||
      Object.keys(metadata).some(
        (key) => key !== "title" && key !== "sourceLabels",
      ) ||
      metadata.sourceLabels.some(
        (label) => typeof label !== "string" || !label.trim(),
      ) ||
      (metadata.title !== undefined &&
        (typeof metadata.title !== "string" || !metadata.title.trim()))
    )
      return fallback;
    return {
      content: source.slice(line + 1),
      metadata: {
        title: metadata.title,
        sourceLabels: [...new Set(metadata.sourceLabels)],
      },
    };
  } catch {
    return fallback;
  }
}

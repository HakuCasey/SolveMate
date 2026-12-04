import { localRequest } from "../storage/local-client";

export type NoteImageReference = { url: string; alt: string };

export function noteImagePresentation(url: string) {
  const match = /#solvemate-width=([^#]*)$/.exec(url);
  if (!match) return { source: url, width: undefined };
  const width = /^[1-9][0-9]{0,4}$/.test(match[1])
    ? Number(match[1])
    : undefined;
  return { source: url.slice(0, match.index), width };
}

export function noteImageWithWidth(url: string, width: number) {
  const { source } = noteImagePresentation(url);
  return `${source}#solvemate-width=${Math.round(width)}`;
}

export function noteImageName(source: string) {
  return /^uploads\/note-images\/([a-f0-9]{64}\.(?:png|jpeg|webp|gif))$/.exec(
    source,
  )?.[1];
}

export function noteImageMarkdown({ alt, url }: NoteImageReference) {
  return `![${alt.replace(/[\\[\]]/g, "\\$&")}](${url})`;
}

export async function uploadNoteImages(files: File[], signal: AbortSignal) {
  const images: NoteImageReference[] = [];
  for (const file of files) {
    const response = await localRequest("/note-images", {
      method: "POST",
      body: file,
      headers: { "Content-Type": "application/octet-stream" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    });
    const { name } = (await response.json()) as { name: string };
    const url = `uploads/note-images/${name}`;
    if (!noteImageName(url)) throw new Error("图片未能保存，请重试。");
    images.push({
      url,
      alt: file.name.replace(/\.[^.]+$/, "").replace(/[\r\n]/g, " ") || "图片",
    });
  }
  return images;
}

export async function readNoteImage(name: string, signal?: AbortSignal) {
  const response = await localRequest(`/note-images/${name}`, {
    signal: AbortSignal.any([
      signal ?? new AbortController().signal,
      AbortSignal.timeout(15000),
    ]),
  });
  return response.blob();
}

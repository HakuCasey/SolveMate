import { unzipSync, zip, type AsyncZippable } from "fflate";
import type { Note, NoteOrigin } from "@solvemate/contracts";
import { filenameError, safeExportName } from "../exports/files";
import {
  noteFileMetadataPrefix,
  readNoteFile,
  writeNoteFile,
} from "../data/note-file-metadata";
import type { ImportedNote } from "../state/notes";
import {
  noteImageName,
  noteImagePresentation,
  noteImageWithWidth,
  readNoteImage,
  uploadNoteImages,
} from "./note-images";
import { markdownImages, rewriteMarkdownImages } from "./note-markdown-images";

const manifestName = "solvemate-notes.json";
const maxBundleBytes = 96 * 1024 * 1024;
const maxImageBytes = 10 * 1024 * 1024;
const maxMarkdownBytes = 512 * 1024;
const maxManifestBytes = 2 * 1024 * 1024;
const maxEntries = 1000;
const utf8 = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });
const bundleImagePath = /^images\/([a-f0-9]{64}\.(?:png|jpeg|webp|gif))$/;
const imageMimeTypes: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};
const labelError = (title: string, label: string) =>
  new Error(`「${title}」缺少图片「${label}」。请检查附件后重试。`);

function externalImage(source: string) {
  return /^(?:https?:\/\/|\/\/|data:)/i.test(source);
}

export function noteExportExtension(notes: Note[], wholeNotebook: boolean) {
  return wholeNotebook ||
    notes.some((note) =>
      markdownImages(note.content).some(
        ({ target }) =>
          !externalImage(noteImagePresentation(target.url).source),
      ),
    )
    ? "zip"
    : "md";
}

function parseMarkdownFile(name: string, value: Uint8Array): ImportedNote {
  let markdown: string;
  try {
    markdown = decode.decode(value);
  } catch (error) {
    throw new Error(`「${name}」不是有效的 UTF-8 文件。`, { cause: error });
  }
  const { content, metadata } = readNoteFile(markdown);
  if (!metadata && markdown.startsWith(noteFileMetadataPrefix))
    throw new Error("笔记文件的标题或来源格式有误。");
  return {
    title: metadata?.title ?? name.replace(/\.md$/i, ""),
    sourceLabels: metadata?.sourceLabels ?? [],
    content,
  };
}

function zipNotes(files: AsyncZippable, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const stop = zip(files, { level: 0 }, (error, bytes) => {
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(new Uint8Array(bytes));
    });
    function cancel() {
      stop();
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function exportMarkdownNotes(
  notes: Note[],
  wholeNotebook: boolean,
  originLabel: (origin: NoteOrigin) => string,
  signal: AbortSignal,
) {
  const files: AsyncZippable = Object.create(null);
  const archive = noteExportExtension(notes, wholeNotebook) === "zip";
  const paths: string[] = [];
  const overhead = () => new Error("笔记文件过大，请分批导出。");
  let total = 0;
  function addFile(path: string, bytes: Uint8Array, maxBytes: number) {
    total += bytes.byteLength;
    if (
      bytes.byteLength > maxBytes ||
      total > maxBundleBytes ||
      paths.length >= maxEntries ||
      Object.keys(files).length >= maxEntries
    )
      throw overhead();
    files[path] = bytes;
  }

  for (const note of notes) {
    const metadata = {
      title: note.title,
      sourceLabels: [
        ...new Set([
          ...note.origins.map(originLabel),
          ...(note.sourceLabels ?? []),
        ]),
      ],
    };
    if (!archive) {
      const bytes = utf8.encode(writeNoteFile(note.content, metadata));
      if (bytes.byteLength > maxMarkdownBytes) throw overhead();
      return new Blob([bytes], { type: "text/markdown" });
    }

    const replacements = new Map<string, string>();
    for (const { target, alt } of markdownImages(note.content)) {
      signal.throwIfAborted();
      const { source, width } = noteImagePresentation(target.url);
      if (externalImage(source)) continue;
      const name = noteImageName(source);
      if (!name) throw labelError(note.title, alt || source);
      const path = `images/${name}`;
      if (!(path in files)) {
        let blob;
        try {
          blob = await readNoteImage(name, signal);
        } catch (error) {
          signal.throwIfAborted();
          throw new Error(labelError(note.title, alt || source).message, {
            cause: error,
          });
        }
        addFile(path, new Uint8Array(await blob.arrayBuffer()), maxImageBytes);
      }
      replacements.set(
        target.url,
        width ? noteImageWithWidth(path, width) : path,
      );
    }
    const path = `${String(paths.length + 1).padStart(3, "0")} ${safeExportName(note.title)}.md`;
    addFile(
      path,
      utf8.encode(
        writeNoteFile(
          rewriteMarkdownImages(note.content, replacements),
          metadata,
        ),
      ),
      maxMarkdownBytes,
    );
    paths.push(path);
  }
  addFile(
    manifestName,
    utf8.encode(JSON.stringify({ version: 1, notes: paths }, null, 2)),
    maxManifestBytes,
  );
  const bytes = await zipNotes(files, signal);
  if (bytes.byteLength > maxBundleBytes) throw overhead();
  return new Blob([bytes], { type: "application/zip" });
}

function readBundleFiles(
  bytes: Uint8Array,
  options: Parameters<typeof unzipSync>[1],
) {
  try {
    return unzipSync(bytes, options);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "number"
    )
      throw new Error("无法读取笔记 ZIP，文件可能已经损坏。", { cause: error });
    throw error;
  }
}

function openBundle(bytes: Uint8Array) {
  const seen = new Map<string, number>();
  let size = 0;
  const files = readBundleFiles(bytes, {
    filter(entry) {
      const name = entry.name;
      const max =
        name === manifestName
          ? maxManifestBytes
          : bundleImagePath.test(name)
            ? maxImageBytes
            : !filenameError(name) &&
                !name.includes("/") &&
                name.endsWith(".md")
              ? maxMarkdownBytes
              : 0;
      size += entry.originalSize;
      if (
        max === 0 ||
        entry.originalSize > max ||
        size > maxBundleBytes ||
        entry.size > maxBundleBytes ||
        (entry.compression === 0 && entry.size !== entry.originalSize) ||
        seen.size >= maxEntries ||
        seen.has(name.toLowerCase()) ||
        name === "__proto__"
      )
        throw new Error("压缩包中有无效、重复或过大的文件。");
      seen.set(name.toLowerCase(), entry.originalSize);
      return true;
    },
  });
  for (const [path, result] of Object.entries(files)) {
    if (result.byteLength !== seen.get(path.toLowerCase()))
      throw new Error("压缩包不完整，请重新选择。");
  }
  if (!Object.hasOwn(files, manifestName))
    throw new Error("请选择 SolveMate 导出的笔记 ZIP。");
  const manifest = JSON.parse(decode.decode(files[manifestName])) as {
    version?: unknown;
    notes?: unknown;
  };
  if (
    manifest?.version !== 1 ||
    !Array.isArray(manifest.notes) ||
    new Set(manifest.notes).size !== manifest.notes.length ||
    manifest.notes.some(
      (path) =>
        typeof path !== "string" ||
        !path.endsWith(".md") ||
        !Object.hasOwn(files, path),
    ) ||
    Object.keys(files).filter((path) => path.endsWith(".md")).length !==
      manifest.notes.length
  )
    throw new Error("压缩包的笔记清单无效，请重新选择。");
  return { files, paths: manifest.notes as string[] };
}

function validateMarkdown(note: ImportedNote) {
  if (!note.content.trim()) throw new Error(`「${note.title}」没有正文。`);
  if (note.content.length > 100000)
    throw new Error(`「${note.title}」的正文超过 100000 个字符。`);
  return note;
}

export async function readNoteTransfer(file: File, signal: AbortSignal) {
  const archive = /\.zip$/i.test(file.name);
  if (!archive && !/\.md$/i.test(file.name))
    throw new Error("请选择 Markdown 文件或笔记 ZIP。");
  if (file.size > (archive ? maxBundleBytes : maxMarkdownBytes))
    throw new Error("文件太大，请减少内容后重试。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const { files, paths } = archive
    ? openBundle(bytes)
    : { files: { [file.name]: bytes }, paths: [file.name] };
  if (!paths.length) throw new Error("压缩包里没有笔记。");

  const notes = paths.map((path) =>
    validateMarkdown(parseMarkdownFile(path, files[path])),
  );
  const referenced = new Set<string>();
  const noteReferences = notes.map((note) =>
    markdownImages(note.content).flatMap(({ alt, target }) => {
      const { source, width } = noteImagePresentation(target.url);
      if (externalImage(source)) return [];
      const name = bundleImagePath.exec(source)?.[1];
      if (!archive || !name || !Object.hasOwn(files, source))
        throw labelError(note.title, alt || source);
      referenced.add(source);
      return [{ url: target.url, source, width }];
    }),
  );

  return {
    async prepare(importSignal: AbortSignal) {
      const uploaded = new Map<string, string>();
      for (const source of referenced) {
        importSignal.throwIfAborted();
        const name = source.split("/")[1];
        const blob = new Blob([new Uint8Array(files[source])], {
          type: imageMimeTypes[name.split(".").at(-1)!],
        });
        const [image] = await uploadNoteImages(
          [new File([blob], name, { type: blob.type })],
          importSignal,
        );
        if (noteImageName(image.url) !== name)
          throw new Error(`图片「${name}」内容与压缩包中的图片记录不符。`);
        uploaded.set(source, image.url);
      }
      return notes.map((note, index) => {
        const replacements = new Map(
          noteReferences[index].map(({ url, source, width }) => {
            const local = uploaded.get(source)!;
            return [url, width ? noteImageWithWidth(local, width) : local];
          }),
        );
        return validateMarkdown({
          ...note,
          content: rewriteMarkdownImages(note.content, replacements),
        });
      });
    },
  };
}

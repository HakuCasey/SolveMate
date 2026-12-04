import { renderToStaticMarkup } from "react-dom/server";
import type { Note, Notebook, NoteOrigin } from "@solvemate/contracts";
import printFontUrl from "../assets/fonts/solvemate-print.woff2?url";
import katexCss from "katex/dist/katex.min.css?inline";
import { DataRequestError } from "../refresh/errors";
import { dataRefresh } from "../refresh/coordinator";
import { normalizeMathDelimiters } from "../reading/normalize-math";
import {
  noteImageName,
  noteImagePresentation,
  readNoteImage,
} from "./note-images";
import { markdownImages } from "./note-markdown-images";
import formulaCss from "./formula-layout.css?inline";
import { fitFormulas } from "./formula-layout";
import {
  NotebookDocument,
  notebookPrintCss,
  notebookPrintWidth,
} from "./NotebookDocument";

let embeddedFonts: Promise<string> | null = null;
function fontStyles(base: string) {
  if (!embeddedFonts)
    embeddedFonts = (async () => {
      // 每种字体仅保留 WOFF2，避免重复嵌入 WOFF、TTF；资源随应用离线提供。
      let css = katexCss.replace(/src:([^;}]+);/g, (all, src: string) => {
        const first = src.match(/url\([^)]+\)\s*format\(["']woff2["']\)/);
        return first ? `src:${first[0]};` : all;
      });
      css += `\n@font-face { font-family: "SolveMate Print"; font-style: normal; font-weight: 400; src: url("${printFontUrl}") format("woff2"); }`;
      const urls = [
        ...new Set(
          [...css.matchAll(/url\(["']?([^)'"\s]+)["']?\)/g)].map(
            (item) => item[1],
          ),
        ),
      ];
      for (const resource of urls) {
        if (resource.startsWith("data:")) continue;
        const url = new URL(resource, base);
        if (url.origin !== new URL(base).origin)
          throw new Error("导出字体地址无效，请更新应用后重试。");
        const response = await fetch(url, {
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok)
          throw new Error("导出所需字体未能读取，请更新应用后重试。");
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 32768)
          binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
        css = css.replaceAll(
          resource,
          `data:font/woff2;base64,${btoa(binary)}`,
        );
      }
      return css;
    })().catch((error) => {
      embeddedFonts = null;
      throw error;
    });
  return embeddedFonts;
}
const maxPrintSize = 20 * 1024 * 1024;

function printSizeError() {
  return new Error("这个笔记本的导出内容超过 PDF 容量限制，请分批导出。");
}

async function printImagesFor(notes: Note[], signal?: AbortSignal) {
  const images = new Map<string, string>();
  let imageBytes = 0;
  for (const note of notes) {
    for (const { alt, target } of markdownImages(
      normalizeMathDelimiters(note.content),
    )) {
      signal?.throwIfAborted();
      const { source } = noteImagePresentation(target.url);
      if (!images.has(source)) {
        const name = noteImageName(source);
        try {
          if (name) {
            const blob = await readNoteImage(name, signal);
            images.set(
              source,
              await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
              }),
            );
          } else if (
            /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(
              source,
            )
          ) {
            images.set(source, source);
          } else {
            throw new Error("图片需要先保存到笔记。");
          }
        } catch (error) {
          signal?.throwIfAborted();
          throw new Error(
            `「${note.title}」中的图片「${alt || source}」无法嵌入 PDF。`,
            { cause: error },
          );
        }
      }
      imageBytes += images.get(source)!.length;
      if (imageBytes > maxPrintSize) throw printSizeError();
    }
  }
  return images;
}

async function layOutPrintFormulas(
  markup: string,
  css: string,
  signal?: AbortSignal,
) {
  if (!markup.includes("data-formula-fit=")) return markup;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: "fixed",
    visibility: "hidden",
    border: "0",
    width: notebookPrintWidth,
    height: "1px",
  });
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:"><style>${css}</style><body>${markup}</body>`;
  const deadline = AbortSignal.timeout(10000);
  const wait = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener("load", () => resolve(), { once: true }),
  );
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(wait.reason);
    wait.addEventListener("abort", onAbort, { once: true });
  });
  try {
    wait.throwIfAborted();
    document.body.append(frame);
    await Promise.race([loaded, cancelled]);
    const paper = frame.contentDocument;
    if (!paper) throw new Error("无法读取 PDF 排版预览，请重试。");
    await Promise.race([paper.fonts.ready, cancelled]);
    fitFormulas(paper);
    return paper.body.innerHTML;
  } catch (failure) {
    if (deadline.aborted && !signal?.aborted)
      throw new Error("PDF 公式排版超时，请重试。", { cause: failure });
    throw failure;
  } finally {
    if (onAbort) wait.removeEventListener("abort", onAbort);
    frame.remove();
  }
}

export async function notebookHtml(
  notebook: Notebook,
  notes: Note[],
  tags: Record<string, string>,
  base = window.location.href,
  originLabel?: (origin: NoteOrigin) => string,
  signal?: AbortSignal,
) {
  const images = await printImagesFor(notes, signal);
  const fontCss = await fontStyles(base);
  signal?.throwIfAborted();
  const css = `${fontCss}\n${formulaCss}\n${notebookPrintCss}`;
  const markup = renderToStaticMarkup(
    <NotebookDocument
      notebook={notebook}
      notes={notes}
      tags={tags}
      originLabel={originLabel}
      printImages={images}
    />,
  );
  const style = `<style>${css}</style>`;
  if (style.length + markup.length > maxPrintSize) throw printSizeError();
  const layout = await layOutPrintFormulas(markup, css, signal);
  if (style.length + layout.length > maxPrintSize) throw printSizeError();
  return style + layout;
}

export async function exportNotebook(
  notebook: Notebook,
  notes: Note[],
  tags: Record<string, string>,
  signal?: AbortSignal,
  originLabel?: (origin: NoteOrigin) => string,
) {
  const html = await notebookHtml(
    notebook,
    notes,
    tags,
    window.location.href,
    originLabel,
    signal,
  );
  let response: Response;
  try {
    response = await fetch("/local-api/v1/user/exports/notebook.pdf", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SolveMate-Client": "web",
      },
      body: JSON.stringify({
        notebookId: notebook.id,
        revision: notebook.revision,
        notes: Object.fromEntries(
          notes.map((note) => [note.id, note.revision]),
        ),
        html,
      }),
      signal: AbortSignal.any([
        signal ?? new AbortController().signal,
        AbortSignal.timeout(65000),
      ]),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("无法完成 PDF 导出，请确认本机服务正在运行后重试。", {
      cause: error,
    });
  }
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    const error = new DataRequestError(
      typeof failure.detail === "string"
        ? failure.detail
        : "PDF 未能生成，请重试。",
      failure.code ?? "pdf_export_failed",
      response.status,
    );
    if (failure.code === "revision_conflict")
      dataRefresh.recover(error, ["records"]);
    throw error;
  }
  if (!response.headers.get("content-type")?.includes("application/pdf"))
    throw new Error("服务没有返回 PDF，请重试。");
  return response.blob();
}

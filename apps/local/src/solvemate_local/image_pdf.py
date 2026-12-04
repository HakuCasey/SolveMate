"""在独立进程中合成图片 PDF，或为一页写入不可见的识别文字。"""

import io
import json
import logging
import os
import sys
import threading
import time
from contextlib import closing
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject

from .processes import parent_is_running

MAX_PIXELS = 32_000_000
IMAGE_FORMATS = {"JPEG", "PNG", "WEBP"}
log = logging.getLogger(__name__)


class ImagePageError(Exception):
    def __init__(self, page):
        self.page = page


def compose(folder, count):
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    writer = PdfWriter()
    # 固定输出时间，网络中断后重传同一批图片可以复用同一份资料。
    for index in range(1, count + 1):
        try:
            with Image.open(folder / str(index)) as source:
                if (
                    source.format not in IMAGE_FORMATS
                    or source.width * source.height > MAX_PIXELS
                    or getattr(source, "n_frames", 1) != 1
                ):
                    raise ValueError("Unsupported image format or dimensions")
                oriented = ImageOps.exif_transpose(source)
                oriented.thumbnail((3200, 3200))
                image = Image.new("RGB", oriented.size, "white")
                if "A" in oriented.getbands() or "transparency" in oriented.info:
                    alpha = oriented.convert("RGBA")
                    image.paste(alpha, mask=alpha.getchannel("A"))
                else:
                    image.paste(oriented.convert("RGB"))
                page_pdf = io.BytesIO()
                image.save(
                    page_pdf,
                    format="PDF",
                    resolution=200,
                    quality=90,
                    creationDate=None,
                    modDate=None,
                )
                page_pdf.seek(0)
                writer.add_page(PdfReader(page_pdf).pages[0])
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            raise ImagePageError(index) from error
    writer.write(Path.cwd() / "merged.pdf")


def image_pages(path):
    import pypdfium2 as pdfium

    with pdfium.PdfDocument(path) as document:
        pages = []
        for number in range(len(document)):
            with closing(document[number]) as page:
                if next(page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE]), None):
                    pages.append(number + 1)
        return pages


def pixel_box(bounds, pos):
    left, bottom, right, top = bounds
    points = [pos.to_bitmap(x, y) for x in (left, right) for y in (bottom, top)]
    xs, ys = zip(*points, strict=True)
    return min(xs), min(ys), max(xs), max(ys)


def page_image_boxes(page, pos, image_type):
    for image in page.get_objects(filter=[image_type]):
        bounds = image.get_bounds()
        container = image.container
        while container:
            bounds = container.get_matrix().on_rect(*bounds)
            container = container.container
        yield pixel_box(bounds, pos)


def overlaps(first, second):
    a, b, c, d = first
    x, y, r, t = second
    return max(0, min(c, r) - max(a, x)) * max(0, min(d, t) - max(b, y))


def recognize(source, page_number, redo=False, base=None):
    import pypdfium2 as pdfium
    import rapidocr
    from PIL import Image, ImageOps
    from rapidocr import RapidOCR
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfgen import canvas

    original = base or source.parent / "original.pdf"
    raw = source.parent / "images" / str(page_number)
    images = []
    native = []
    with (
        pdfium.PdfDocument(original) as document,
        closing(document[page_number - 1]) as page,
    ):
        width, height = page.get_size()
        if raw.is_file():
            with Image.open(raw) as uploaded:
                oriented = ImageOps.exif_transpose(uploaded)
                oriented.thumbnail((3000, 3000))
                rgba = oriented.convert("RGBA")
                image = Image.new("RGB", rgba.size, "white")
                image.paste(rgba, mask=rgba.getchannel("A"))
            transform = width / image.width, 0, 0, height / image.height, 0, 0
            images = [(0, 0, image.width, image.height)]
        else:
            with closing(
                page.render(scale=min(250 / 72, 3000 / max(width, height)))
            ) as bitmap:
                image = bitmap.to_pil().copy()
                pos = bitmap.get_posconv(page)
                # 输出在原页坐标中，可复用已有页码、标注和引用，包括旋转或裁剪的页面。
                x, y = pos.to_page(0, image.height)
                r, s = pos.to_page(image.width, image.height)
                u, v = pos.to_page(0, 0)
                transform = (
                    (r - x) / image.width,
                    (s - y) / image.width,
                    (u - x) / image.height,
                    (v - y) / image.height,
                    x,
                    y,
                )
                images = list(
                    page_image_boxes(page, pos, pdfium.raw.FPDF_PAGEOBJ_IMAGE)
                )
                if not images:
                    return
                with closing(page.get_textpage()) as text_page:
                    native = [
                        pixel_box(text_page.get_charbox(index), pos)
                        for index in range(text_page.count_chars())
                    ]
    models = Path(rapidocr.__file__).parent / "models"
    output = RapidOCR(
        params={
            "Det.model_path": str(models / "PP-OCRv6_det_small.onnx"),
            "Rec.model_path": str(models / "PP-OCRv6_rec_small.onnx"),
            "Cls.model_path": str(models / "ch_ppocr_mobile_v2.0_cls_mobile.onnx"),
            "EngineConfig.onnxruntime.intra_op_num_threads": 2,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        }
    )(image)
    if not output.txts:
        if redo:
            raise ValueError("No text found during OCR replacement")
        return
    overlay = io.BytesIO()
    font = "STSong-Light"
    pdfmetrics.registerFont(UnicodeCIDFont(font))
    page_canvas = canvas.Canvas(overlay, pagesize=(width, height), invariant=1)
    page_canvas.transform(*transform)
    written = False
    for box, line in zip(output.boxes, output.txts, strict=True):
        xs, ys = zip(*box, strict=True)
        left, right = min(xs), max(xs)
        top, bottom = min(ys), max(ys)
        line = line.strip()
        if not line or right <= left or bottom <= top:
            continue
        candidate = (left, top, right, bottom)
        area = (right - left) * (bottom - top)
        if not any(overlaps(candidate, bounds) >= area * 0.55 for bounds in images):
            continue
        if sum(overlaps(candidate, bounds) for bounds in native) >= area * 0.18:
            continue
        size = bottom - top
        natural = pdfmetrics.stringWidth(line, font, size)
        if natural <= 0:
            continue
        text = page_canvas.beginText(left, image.height - bottom + size * 0.18)
        text.setFont(font, size)
        text.setTextRenderMode(3)
        text.setHorizScale(100 * (right - left) / natural)
        text.textOut(line)
        page_canvas.drawText(text)
        written = True
    if not written:
        return
    page_canvas.save()
    overlay.seek(0)
    writer = PdfWriter(clone_from=source)
    target = writer.pages[page_number - 1]
    if redo:
        page_base = PdfReader(original).pages[page_number - 1]
        resources = NameObject("/Resources")
        target[resources] = page_base[resources].clone(writer, force_duplicate=True)
        target.replace_contents(
            page_base.get_contents().clone(writer, force_duplicate=True)
        )
    extra = PdfReader(overlay).pages[0]
    extra.cropbox = target.cropbox
    target.merge_page(extra)
    writer.write(Path.cwd() / "ocr.pdf")


def main():
    action, folder, number, *parent = sys.argv[1:]
    if parent:
        pid = int(parent[0])

        def watch_parent():
            while parent_is_running(pid):
                time.sleep(1)
            os._exit(1)

        threading.Thread(target=watch_parent, daemon=True).start()
    try:
        if action == "compose":
            compose(Path(folder), int(number))
        elif action == "inspect":
            print(json.dumps(image_pages(Path(folder))), flush=True)
        else:
            base = Path(parent[1]) if len(parent) > 1 else None
            recognize(Path(folder), int(number), redo=action == "redo", base=base)
    except ImagePageError as error:
        print(json.dumps({"page": error.page}), flush=True)
        raise SystemExit(2) from None
    except Exception as error:  # noqa: BLE001 -- 隔离进程只回传错误类型，资料正文不进入日志。
        log.error("PDF image worker failed: %s", type(error).__name__)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()

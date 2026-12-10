"""完整保存有序原图，合成工作交给资料解析任务。"""

import asyncio
import hashlib
import json
import re
import tempfile
from pathlib import Path

from PIL import Image
from starlette.requests import ClientDisconnect

from .image_pdf import IMAGE_FORMATS, MAX_PIXELS
from .image_process import run_image_process
from .material_converter import MaterialError
from .materials import MAX_BYTES

MAX_IMAGES = 100


def image_sizes(header):
    parts = header.split(",")
    if len(parts) > MAX_IMAGES or not all(
        re.fullmatch(r"[1-9][0-9]{0,8}", part) for part in parts
    ):
        raise MaterialError("请选择 1–100 张有效图片。", "image_manifest_invalid")
    sizes = [int(part) for part in parts]
    if sum(sizes) > MAX_BYTES:
        raise MaterialError("图片总大小超过 100 MiB。", "image_batch_too_large", 413)
    return sizes


async def receive_images(request, folder, sizes):
    page = 0
    remaining = sizes[0]
    hashes = [hashlib.sha256() for _ in sizes]
    stream = (folder / "1").open("wb")
    try:
        async for block in request.stream():
            data = memoryview(block)
            while data:
                if page >= len(sizes):
                    raise MaterialError(
                        "图片传输长度不一致，请重试。", "image_upload_incomplete"
                    )
                piece = data[:remaining]
                stream.write(piece)
                hashes[page].update(piece)
                data = data[len(piece) :]
                remaining -= len(piece)
                if not remaining:
                    stream.close()
                    page += 1
                    if page < len(sizes):
                        remaining = sizes[page]
                        stream = (folder / str(page + 1)).open("wb")
        if page != len(sizes):
            raise MaterialError("图片没有传完，请重试。", "image_upload_incomplete")
    finally:
        stream.close()
    return [digest.hexdigest() for digest in hashes]


def validate_images(folder, hashes=None):
    count = len(hashes) if hashes is not None else len(list(folder.iterdir()))
    for page in range(1, count + 1):
        path = folder / str(page)
        try:
            with Image.open(path) as image:
                if (
                    image.format not in IMAGE_FORMATS
                    or image.width * image.height > MAX_PIXELS
                    or getattr(image, "n_frames", 1) != 1
                ):
                    raise ValueError("Unsupported image dimensions")
                image.verify()
            if hashes is not None:
                with path.open("rb") as stream:
                    if (
                        hashlib.file_digest(stream, "sha256").hexdigest()
                        != hashes[page - 1]
                    ):
                        raise ValueError("Original image changed")
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            raise MaterialError(
                f"第 {page} 张图片无法读取或与保存的原图不一致，请重新选择图片。",
                "image_invalid",
            ) from error


async def assemble_images(manifest, stage):
    try:
        pages = json.loads(manifest.read_text(encoding="utf-8"))
        if (
            not isinstance(pages, list)
            or not 1 <= len(pages) <= MAX_IMAGES
            or not all(
                isinstance(hash_value, str) and re.fullmatch("[0-9a-f]{64}", hash_value)
                for hash_value in pages
            )
        ):
            raise ValueError("Invalid image manifest")
    except (ValueError, OSError) as error:
        raise MaterialError(
            "原图记录无法读取，请恢复文件或重新导入。", "image_manifest_invalid"
        ) from error
    await asyncio.to_thread(validate_images, manifest.parent / "images", pages)
    code, output, errors = await run_image_process(
        "compose", manifest.parent / "images", len(pages), stage, 90
    )
    if code == 2:
        number = json.loads(output)["page"]
        raise MaterialError(
            f"第 {number} 张图片无法读取或像素过大，请更换后重新导入。",
            "image_invalid",
            detail=(errors or b"").decode("utf-8", "replace").strip()[-2000:] or None,
        )
    pdf = stage / "merged.pdf"
    if code or not pdf.is_file():
        raise MaterialError(
            "未能合成 PDF，请重试。",
            "image_merge_failed",
            detail=(errors or b"").decode("utf-8", "replace").strip()[-2000:] or None,
        )
    if pdf.stat().st_size > MAX_BYTES:
        raise MaterialError(
            "合成的 PDF 超过 100 MiB，请减少图片后重试。", "image_pdf_too_large"
        )
    return pdf


async def import_images(materials, request, title, course_id):
    try:
        title = title.strip()
        if not title or len(title) > 200 or any(ord(c) < 32 for c in title):
            raise MaterialError(
                "请填写 1–200 个字符的资料名称。", "image_title_invalid"
            )
        if course_id and not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", course_id):
            raise MaterialError("学科编号无效，请重新选择学科。")
        sizes = image_sizes(request.headers.get("X-SolveMate-Image-Sizes", ""))
        with tempfile.TemporaryDirectory(
            prefix="images-", dir=materials.directory
        ) as tmp:
            folder = Path(tmp)
            images = folder / "images"
            images.mkdir()
            hashes = await asyncio.wait_for(receive_images(request, images, sizes), 120)
            await asyncio.to_thread(validate_images, images)
            manifest = folder / "images.json"
            manifest.write_text(json.dumps(hashes), encoding="utf-8")
            version = hashlib.sha256(manifest.read_bytes()).hexdigest()
            return materials.store_upload(
                manifest,
                title + ".pdf",
                sum(sizes),
                version,
                course_id,
                image_sources=images,
            )
    except (TimeoutError, OSError, ClientDisconnect) as error:
        if isinstance(error, ClientDisconnect):
            failure = MaterialError(
                "图片导入已中断，可以重新上传。", "image_upload_interrupted", 409
            )
        elif isinstance(error, TimeoutError):
            failure = MaterialError("图片上传超时，请重试。", "image_upload_timeout")
        else:
            failure = MaterialError(
                "未能保存原图，请检查磁盘空间后重试。", "image_save_failed", 507
            )
        if materials.diagnostics:
            materials.diagnostics.record("image_upload", failure.code)
        raise failure from error
    except MaterialError as error:
        if materials.diagnostics:
            materials.diagnostics.record("image_upload", error.code)
        raise

"""本机资料接口沿用本机浏览器访问限制，不经过社区内容服务。"""

import asyncio
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse
from pydantic import Field

from .image_import import import_images
from .models import MaterialCourseChange, MaterialDelete, MaterialRename, RequestModel
from .pdf_annotations import AnnotationDelete, AnnotationWrite

router = APIRouter(prefix="/local-api/v1/materials", tags=["materials"])


def material_response(record, processing):
    # 旧版资料校验拒绝未知字段。仅向请求处理进度的客户端返回该字段。
    if not processing and "availability" in record:
        record["availability"].pop("processing", None)
        record["availability"].pop("copiesRemoved", None)
    return record


@router.get("")
async def list_materials(
    request: Request, response: Response, processing: bool = False
):
    materials = request.app.state.materials
    items = materials.list()
    response.headers["X-SolveMate-Material-Errors"] = str(materials.read_errors)
    return [material_response(item, processing) for item in items]


@router.post(
    "",
    status_code=202,
    responses={
        200: {"description": "Reused an existing material with identical content."}
    },
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"}
                }
            },
        }
    },
)
async def import_material(
    request: Request,
    response: Response,
    filename: str,
    courseId: str | None = None,
    processing: bool = False,
):
    record, reused = await request.app.state.materials.import_file(
        request, filename, courseId
    )
    response.status_code = 200 if reused else 202
    return material_response(record, processing)


@router.post(
    "/images",
    status_code=201,
    responses={
        200: {"description": "Reused an existing material with identical content."}
    },
)
async def upload_images(
    request: Request, response: Response, title: str, courseId: str | None = None
):
    record, reused = await import_images(
        request.app.state.materials, request, title, courseId
    )
    response.status_code = 200 if reused else 201
    return record


class OcrControl(RequestModel):
    action: Literal["stop", "resume", "retry", "redo"]
    page: int | None = Field(default=None, ge=1)


@router.get("/{ident}/{version}/ocr")
async def ocr_status(ident: str, version: str, request: Request):
    return request.app.state.materials.processing.status(ident, version)


@router.post("/{ident}/{version}/ocr")
async def ocr_control(ident: str, version: str, request: Request, body: OcrControl):
    return request.app.state.materials.processing.control(
        ident, version, body.action, body.page
    )


@router.post("/{ident}/retry", status_code=202)
async def retry_material(ident: str, request: Request, processing: bool = False):
    return material_response(request.app.state.materials.retry(ident), processing)


@router.patch("/{ident}/subject")
async def assign_course(ident: str, body: MaterialCourseChange, request: Request):
    return request.app.state.materials.assign_course(
        ident, body.subjectId, body.expectedRevision
    )


@router.patch("/{ident}/title")
async def rename_material(ident: str, body: MaterialRename, request: Request):
    return request.app.state.materials.rename(ident, body.title, body.expectedRevision)


@router.delete("/{ident}")
async def delete_material(
    ident: str, body: MaterialDelete, request: Request, processing: bool = False
):
    record = await asyncio.to_thread(
        request.app.state.materials.delete,
        ident,
        body.expectedRevision,
        body.deleteCopies,
    )
    return material_response(record, processing)


class VersionSelection(RequestModel):
    version: str
    expectedRevision: int = Field(ge=1)


@router.post("/{ident}/version")
def select_version(ident: str, body: VersionSelection, request: Request):
    return request.app.state.materials.activate(
        ident, body.version, body.expectedRevision
    )


@router.get("/{ident}/{version}/metadata")
def version_metadata(
    ident: str, version: str, request: Request, processing: bool = False
):
    return material_response(
        request.app.state.materials.get(ident, version), processing
    )


@router.get("/{ident}/{version}/annotations")
def list_annotations(ident: str, version: str, request: Request):
    return request.app.state.materials.annotations.list(ident, version)


@router.put("/{ident}/{version}/annotations/{annotation}")
def save_annotation(
    ident: str, version: str, annotation: UUID, body: AnnotationWrite, request: Request
):
    return request.app.state.materials.annotations.save(
        ident, version, annotation, body
    )


@router.delete("/{ident}/{version}/annotations/{annotation}", status_code=204)
def delete_annotation(
    ident: str, version: str, annotation: UUID, body: AnnotationDelete, request: Request
):
    request.app.state.materials.annotations.delete(ident, version, annotation, body)


@router.get("/{ident}/{version}/reader")
async def reader(ident: str, version: str, request: Request):
    _, path = request.app.state.materials.reader_path(ident, version)
    return FileResponse(
        path,
        media_type="application/pdf",
        headers={"Cache-Control": "no-store", "X-SolveMate-Ocr-Revision": path.name},
    )


@router.get("/{ident}/{version}/pages/{page_number}")
async def page(ident: str, version: str, page_number: int, request: Request):
    return await asyncio.to_thread(
        request.app.state.materials.page, ident, version, page_number
    )

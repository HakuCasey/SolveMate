"""从 data/catalog.json 发布课程；最后原子替换目录，失败时保留旧目录。"""

import argparse
import hashlib
import io
import logging
import os
import posixpath
import re
import shutil
import tempfile
import zipfile
from pathlib import Path, PurePosixPath
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from pydantic import ValidationError

from .config import Settings
from .discovery import DiscoveryCatalog
from .models import (
    CatalogEntry,
    ContentFile,
    CourseInfo,
    CourseSpec,
    DiscussionFile,
    LearningFile,
    PublishedCatalog,
    ReleaseManifest,
    SourceCatalog,
    TeachingTool,
    TextbookPages,
    ToolCatalogEntry,
)
from .repository import ContentRepository, RepositoryError, json_bytes
from .retire_questions import retained_catalog

logger = logging.getLogger(__name__)


def read_course(data_dir: Path, course: CourseSpec) -> dict[str, bytes]:
    root = data_dir.resolve(strict=True)
    course_root = (root / course.id).resolve(strict=True)
    course_root.relative_to(root)
    files: dict[str, bytes] = {}
    by_kind = {item.kind: item for item in course.files}
    for item in course.files:
        source = (course_root / item.path).resolve(strict=True)
        source.relative_to(course_root)
        files[item.path] = source.read_bytes()

    textbook = files[by_kind["textbook"].path].decode("utf-8")
    if not textbook.strip():
        raise ValueError("Textbook must not be empty.")
    anchors = set(re.findall(r'<a\s+id="([^"]+)"\s*>', textbook))
    if "textbook-pdf" in by_kind:
        pdf = files[by_kind["textbook-pdf"].path]
        pages = TextbookPages.model_validate_json(files[by_kind["textbook-pages"].path])
        chapter_ids = re.findall(r'<a\s+id="([^"]+)"\s*>', textbook)
        if (
            not pdf.startswith(b"%PDF-")
            or pages.textbookId != by_kind["textbook"].id
            or pages.sourceSha256
            != hashlib.sha256(files[by_kind["textbook"].path]).hexdigest()
            or pages.pdfSha256 != hashlib.sha256(pdf).hexdigest()
            or len(pages.chapterPages) != len(chapter_ids)
            or pages.chapterPages != sorted(set(pages.chapterPages))
            or not all(1 <= page <= len(pages.pages) for page in pages.chapterPages)
        ):
            raise ValueError(
                "Textbook PDF or page index is outdated; export the textbook again."
            )
    for kind, model in [
        ("learning-points", LearningFile),
        ("discussion-points", DiscussionFile),
    ]:
        item = by_kind[kind]
        try:
            memory = model.model_validate_json(files[item.path])
        except ValidationError as error:
            raise ValueError(f"Invalid {kind} data for course {course.id}.") from error
        if memory.course != course.title or len(
            {point.id for point in memory.points}
        ) != len(memory.points):
            raise ValueError("Memory course or point IDs are invalid.")
        for point in memory.points:
            reference = urlsplit(point.source.textbook)
            target = posixpath.normpath(
                str(PurePosixPath(item.path).parent / reference.path)
            )
            if (
                reference.scheme
                or reference.netloc
                or reference.query
                or target != by_kind["textbook"].path
                or reference.fragment not in anchors
            ):
                raise ValueError("Memory reference does not match the course content.")
    return files


def build_release(data_dir: Path, course: CourseSpec) -> tuple[ReleaseManifest, bytes]:
    files = read_course(data_dir, course)
    info = CourseInfo.model_validate(
        course.model_dump(exclude={"files", "published_on"})
    )
    descriptors = [
        ContentFile(
            **item.model_dump(),
            media_type=(
                "text/markdown; charset=utf-8"
                if item.kind == "textbook"
                else "application/pdf"
                if item.kind == "textbook-pdf"
                else "application/json"
            ),
            size_bytes=len(files[item.path]),
            sha256=hashlib.sha256(files[item.path]).hexdigest(),
        )
        for item in sorted(course.files, key=lambda item: item.path)
    ]
    # 包内清单描述原始文件，包本身的哈希放在包外，避免相互依赖。
    files["course.json"] = json_bytes(
        {
            "schema_version": 1,
            "course": info.model_dump(),
            "files": [item.model_dump() for item in descriptors],
        }
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path, content in sorted(files.items()):
            entry = zipfile.ZipInfo(path, date_time=(1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, content)
    payload = buffer.getvalue()
    version = hashlib.sha256(payload).hexdigest()
    manifest = ReleaseManifest(
        course=info,
        version=version,
        sha256=version,
        size_bytes=len(payload),
        files=descriptors,
        download_url=f"/api/v1/courses/{course.id}/versions/{version}/download",
    )
    return manifest, payload


def atomic_write(path: Path, payload: bytes) -> None:
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def restore_publication(base_url: str, content_dir: Path) -> None:
    """从上一份 Pages 产物恢复版本历史，交给同一个发布器校验和更新。"""
    if content_dir.exists():
        raise ValueError("The Pages output directory must not already exist.")

    def fetch(path: str) -> bytes:
        request = Request(
            f"{base_url.rstrip('/')}/{path}", headers={"Cache-Control": "no-cache"}
        )
        with urlopen(request, timeout=30) as response:
            return response.read()

    try:
        payload = fetch("catalog.json")
    except HTTPError as error:
        if error.code != 404:
            raise
        return
    catalog, _ = retained_catalog(
        payload,
        lambda course, version: fetch(f"courses/{course}/{version}/manifest.json"),
    )
    content_dir.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=content_dir.parent) as temporary:
        staging = Path(temporary)
        for course in catalog.courses:
            for version in course.versions:
                release = f"courses/{course.course.id}/{version}"
                destination = staging / release
                destination.mkdir(parents=True)
                for name in ("manifest.json", "content.zip"):
                    (destination / name).write_bytes(fetch(f"{release}/{name}"))
        for tool in catalog.tools:
            for version in tool.versions:
                path = f"tools/{tool.id}/{version}.json"
                destination = staging / path
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(fetch(path))
        if catalog.discovery:
            for version in catalog.discovery.versions:
                path = f"discovery/{version}.json"
                destination = staging / path
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(fetch(path))
        (staging / "catalog.json").write_bytes(json_bytes(catalog))
        ContentRepository(staging).validate()
        staging.rename(content_dir)


def publish(data_dir: Path, content_dir: Path) -> PublishedCatalog:
    try:
        definition = SourceCatalog.model_validate_json(
            (data_dir / "catalog.json").read_bytes()
        )
    except ValidationError as error:
        raise ValueError("Invalid source catalog; check data/catalog.json.") from error
    # 所有课程先校验并打包；任何源文件错误都不会改变当前发布目录。
    releases = [build_release(data_dir, course) for course in definition.courses]
    tools = []
    for ident in definition.tools:
        path = (data_dir / "tools" / f"{ident}.json").resolve(strict=True)
        path.relative_to(data_dir.resolve())
        tool = TeachingTool.model_validate_json(path.read_bytes())
        if tool.id != ident:
            raise ValueError("Tool ID does not match the source catalog.")
        payload = json_bytes(tool)
        tools.append((tool, hashlib.sha256(payload).hexdigest(), payload))
    discovery_payload = (
        json_bytes(
            DiscoveryCatalog.model_validate_json(
                (data_dir / "discovery.json").read_bytes()
            )
        )
        if definition.discovery
        else None
    )
    if discovery_payload is not None and len(discovery_payload) > 512 * 1024:
        raise ValueError("Discovery catalog exceeds the supported payload size.")
    content_dir.mkdir(parents=True, exist_ok=True)
    lock = content_dir / ".publish-lock"
    try:
        lock.mkdir()
    except FileExistsError as error:
        raise RuntimeError(
            "Another publication is running; the publish lock already exists."
        ) from error
    try:
        repository = ContentRepository(content_dir)
        retired = []
        if (content_dir / "catalog.json").exists():
            previous, retired = retained_catalog(
                (content_dir / "catalog.json").read_bytes(),
                lambda course, version: (
                    content_dir / "courses" / course / version / "manifest.json"
                ).read_bytes(),
            )
            repository.validate(previous)
        else:
            previous = PublishedCatalog(courses=[])
        entries: list[CatalogEntry] = []
        for course, (manifest, payload) in zip(
            definition.courses, releases, strict=True
        ):
            parent = content_dir / "courses" / manifest.course.id
            parent.mkdir(parents=True, exist_ok=True)
            destination = parent / manifest.version
            if destination.exists():
                if (destination / "content.zip").read_bytes() != payload or (
                    destination / "manifest.json"
                ).read_bytes() != json_bytes(manifest):
                    raise ValueError(
                        "Existing immutable content does not match this publication."
                    )
            else:
                with tempfile.TemporaryDirectory(dir=parent) as temporary:
                    staging = Path(temporary) / "release"
                    staging.mkdir()
                    atomic_write(staging / "content.zip", payload)
                    atomic_write(staging / "manifest.json", json_bytes(manifest))
                    os.replace(staging, destination)
            old = next(
                (
                    item
                    for item in previous.courses
                    if item.course.id == manifest.course.id
                ),
                None,
            )
            versions = list(old.versions) if old else []
            if manifest.version not in versions:
                versions.append(manifest.version)
            publication_dates = dict(old.publication_dates) if old else {}
            if course.published_on:
                # 发布源可更正同一版本的日期，日期与已发布的 ZIP 独立。
                publication_dates[manifest.version] = {
                    **publication_dates.get(manifest.version, {}),
                    **course.published_on,
                }
            entries.append(
                CatalogEntry(
                    course=manifest.course,
                    latest_version=manifest.version,
                    versions=versions,
                    publication_dates=publication_dates,
                )
            )
        tool_entries = []
        for tool, version, payload in tools:
            parent = content_dir / "tools" / tool.id
            parent.mkdir(parents=True, exist_ok=True)
            target = parent / f"{version}.json"
            if target.exists() and target.read_bytes() != payload:
                raise ValueError("Published tool version is immutable.")
            if not target.exists():
                atomic_write(target, payload)
            old = next((item for item in previous.tools if item.id == tool.id), None)
            versions = list(old.versions) if old else []
            if version not in versions:
                versions.append(version)
            tool_entries.append(
                ToolCatalogEntry(
                    id=tool.id,
                    title=tool.title,
                    description=tool.description,
                    latest_version=version,
                    versions=versions,
                    updatedAt=tool.updatedAt,
                )
            )
        discovery = None
        if discovery_payload is not None:
            version = hashlib.sha256(discovery_payload).hexdigest()
            parent = content_dir / "discovery"
            parent.mkdir(exist_ok=True)
            target = parent / f"{version}.json"
            if target.exists() and target.read_bytes() != discovery_payload:
                raise ValueError("Published discovery version is immutable.")
            if not target.exists():
                atomic_write(target, discovery_payload)
            versions = list(previous.discovery.versions) if previous.discovery else []
            if version not in versions:
                versions.append(version)
            discovery = {"version": version, "versions": versions}
        catalog = PublishedCatalog(
            courses=entries, tools=tool_entries, discovery=discovery
        )
        # 完整包全部落盘后才提交新目录；请求始终读到完整的旧目录或新目录。
        atomic_write(content_dir / "catalog.json", json_bytes(catalog))
        for course, version in retired:
            shutil.rmtree(content_dir / "courses" / course / version)
        # 下线技能的历史包也一并清理；仍在目录中的技能保留全部已发布版本。
        published_tools = {item.id for item in tool_entries}
        tools_directory = content_dir / "tools"
        if tools_directory.is_dir():
            for directory in tools_directory.iterdir():
                if (
                    directory.is_dir()
                    and not directory.is_symlink()
                    and directory.name not in published_tools
                ):
                    shutil.rmtree(directory)
        logger.info("Published content catalog: courses=%d", len(entries))
        return catalog
    finally:
        lock.rmdir()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    settings = Settings.from_env()
    parser = argparse.ArgumentParser(
        description="Publish SolveMate community course content."
    )
    parser.add_argument("--data-dir", type=Path, default=settings.data_dir)
    parser.add_argument("--content-dir", type=Path, default=settings.content_dir)
    parser.add_argument("--previous-url", help="Restore the last public release first.")
    arguments = parser.parse_args()
    try:
        if arguments.previous_url:
            restore_publication(arguments.previous_url, arguments.content_dir)
        publish(arguments.data_dir, arguments.content_dir)
    except (OSError, ValueError, RuntimeError, RepositoryError) as error:
        logger.error("Content publication failed: %s", error)
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()

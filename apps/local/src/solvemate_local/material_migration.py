"""把已知的旧资料记录转换到统一目录；保持编号、文件和历史版本不变。"""

import hashlib
import json
import os
import shutil
import sqlite3
import time
import zipfile
from contextlib import closing
from pathlib import Path

from .material_repository import MaterialRepository
from .user_data import UserDataError, atomic_write, encoded

DATA = Path(
    os.environ.get(
        "SOLVEMATE_BUNDLED_DATA", Path(__file__).resolve().parents[4] / "data"
    )
)


def prepare_course(root, course, version, files, directory, installed=0, active=False):
    records = []
    for file in files:
        kind = file["kind"]
        if kind != "textbook":
            continue
        ident = f"{course['id']}:textbooks:{file['id']}"
        original = directory / file["path"]
        if not original.is_file():
            raise UserDataError(f"资料文件缺失：{file['path']}，原记录已保留。")
        title = original.read_text(encoding="utf-8").splitlines()[0].lstrip("# ")
        pdf = next(
            (
                f
                for f in files
                if f["kind"] == "textbook-pdf" and f["id"] == file["id"] + "-pdf"
            ),
            None,
        )
        if pdf is None:
            # 旧包的原文校验一致才允许使用随应用提供的 PDF。
            bundled = DATA / course["id"] / "textbooks/primer.pages.json"
            if not bundled.is_file():
                raise UserDataError("旧资料缺少可核实的 PDF，原记录已保留。")
            index = json.loads(bundled.read_text(encoding="utf-8"))
            if (
                index["sourceSha256"]
                != hashlib.sha256(original.read_bytes()).hexdigest()
            ):
                raise UserDataError("旧资料的 PDF 与原文不匹配，原记录已保留。")
            target = directory / "textbooks/primer.pdf"
            target.parent.mkdir(parents=True, exist_ok=True)
            atomic_write(target, bundled.with_name("primer.pdf").read_bytes())
            pdf = {"path": "textbooks/primer.pdf"}
        path = directory / pdf["path"]
        from .materials import read_pdf

        count = read_pdf(path)
        media_type = "application/pdf"
        # 发布的 PDF 是资料原文件，Markdown 仅属于发布包。
        asset = pdf["path"]
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        detail = {
            "contentVersion": version,
            "mediaType": media_type,
            "originalAssetId": asset,
            "readerAssetId": asset,
            "storagePath": directory.relative_to(root).as_posix(),
            "filename": path.name,
            "sizeBytes": path.stat().st_size,
            "sha256": digest,
            "pageCount": count,
            "status": "ready",
            "error": None,
            "processor": None,
            "processorVersion": None,
        }
        records.append(
            {
                "id": ident,
                "title": title,
                "subjectId": course["id"],
                "source": "community",
                "kind": "textbooks",
                "publisher": {"courseId": course["id"], "itemId": file["id"]},
                "currentVersion": version,
                "revision": 1,
                "createdAt": int(installed),
                "updatedAt": int(installed),
                "deletedAt": None if active else 0,
                "version": detail,
            }
        )
    return records


def register_course(repository, records):
    """只登记资料版本，已有资料的名称、归属和当前版本由用户控制。"""
    for record in records:
        ident = record["id"]
        if repository.db.execute(
            "SELECT 1 FROM materials WHERE id=?", (ident,)
        ).fetchone():
            version = record["version"]
            repository.db.execute(
                "INSERT OR IGNORE INTO material_versions VALUES (?,?,?)",
                (ident, version["contentVersion"], encoded(version)),
            )
        else:
            repository.put(record)


def prepare_package_materials(user, package_record, *, active=False):
    course, version, manifest, installed = package_record
    manifest = json.loads(manifest)
    package = user.package_path(course, version)
    directory = package.parent / "files"
    with zipfile.ZipFile(package) as archive:
        for entry in manifest["files"]:
            target = directory / entry["path"]
            if not target.resolve().is_relative_to(directory.resolve()):
                raise UserDataError("内容包路径无效。")
            if not target.is_file():
                atomic_write(target, archive.read(entry["path"]))
    return prepare_course(
        user.root,
        manifest["course"],
        version,
        manifest["files"],
        directory,
        installed,
        active,
    )


def index_packages(repository, active=False):
    for row in repository.db.execute("SELECT * FROM versions").fetchall():
        user = repository.user
        if user.package_path(row["course"], row["version"]).is_file():
            register_course(
                repository, prepare_package_materials(user, tuple(row), active=active)
            )


def migrate_materials(user, uploads):
    repository = MaterialRepository(user)
    if user.db.execute("SELECT 1 FROM metadata WHERE id='unifiedMaterials'").fetchone():
        return repository
    # 学习记录无法读取时暂停转换，保留服务与备份恢复入口。
    try:
        user.state(allow_legacy=True)
    except (UserDataError, ValueError, TypeError, KeyError):
        return repository
    # 使用 SQLite backup，连同 WAL 中已提交的数据保存，迁移失败可完整恢复。
    backup = user.root / "backups" / f"materials-{time.time_ns()}.sqlite3"
    backup.parent.mkdir(parents=True, exist_ok=True)
    # SQLite 事务上下文不会关闭连接；备份完成后显式释放 Windows 文件句柄。
    with user.lock, closing(sqlite3.connect(backup)) as destination:
        user.db.backup(destination)
    with user.lock, user.db:
        row, saved = user._record()
        state = saved or {}
        subjects = {s["id"]: s for s in state.get("subjects", [])}
        for path in Path(uploads).glob("*/record.json"):
            record = json.loads(path.read_text(encoding="utf-8"))
            record["subjectId"] = record.pop("courseId", None)
            record["kind"] = "textbooks"
            record["version"]["storagePath"] = (
                Path("uploads") / record["id"] / record["currentVersion"]
            ).as_posix()
            subject = subjects.get(record["subjectId"])
            if subject and subject.get("deleted") and subject.get("materialsDeleted"):
                record["deletedAt"] = record.get("deletedAt") or 0
            repository.put(record)
        # 随应用分发的内容也登记为资料，文件固定保存，后续源码更新不改变旧版本。
        catalog = json.loads((DATA / "catalog.json").read_text(encoding="utf-8"))
        for course in catalog["courses"]:
            directory = user.root / "community" / course["id"] / "example-1" / "files"
            if not directory.exists():
                shutil.copytree(DATA / course["id"], directory)
            register_course(
                repository,
                prepare_course(
                    user.root,
                    course,
                    "example-1",
                    course["files"],
                    directory,
                    active=True,
                ),
            )
        index_packages(repository, active=True)
        apply_legacy_catalog(repository, state)
        if row:
            from .material_locations import unify_locations

            state = unify_locations(state)
            state.pop("officialMaterials", None)
            from .record_migration import upgrade_records
            from .user_data import validate_data

            validate_data(upgrade_records(state))
            # 保留旧格式及题目对话编号，交给启动升级统一清理队列和 AI 绑定。
            user.records.replace(state, row["revision"] + 1)
        user.db.execute("INSERT INTO metadata VALUES ('unifiedMaterials','1')")
    return repository


def apply_legacy_catalog(repository, state):
    subjects = {s["id"]: s for s in state.get("subjects", [])}
    heads = dict(repository.db.execute("SELECT course, version FROM heads"))
    old = {r["id"]: r for r in state.get("officialMaterials", [])}
    for item in repository.list():
        if item["source"] != "community":
            continue
        previous = old.get(item["id"], {})
        item["title"] = previous.get("customTitle", item["title"])
        item["subjectId"] = previous.get("subjectId", item["subjectId"])
        version = previous.get(
            "version", heads.get(item["publisher"]["courseId"], item["currentVersion"])
        )
        item["deletedAt"] = previous.get("deletedAt")
        subject = subjects.get(item["subjectId"])
        if version is None or (subject and subject.get("deleted")):
            item["deletedAt"] = item["deletedAt"] or 0
        if version:
            item["version"] = repository.version(item["id"], version)
            item["currentVersion"] = version
        item["updatedAt"] = int(previous.get("updatedAt", item["updatedAt"]))
        repository.put(item)

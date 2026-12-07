import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.error import HTTPError

import pytest

from solvemate_server.config import Settings
from solvemate_server.publish import publish, restore_publication
from solvemate_server.repository import ContentRepository, RepositoryError


def test_republish_is_deterministic_and_does_not_create_duplicate_versions(
    content_settings: Settings,
):
    root = content_settings.content_dir
    before = (root / "catalog.json").read_bytes()
    publish(content_settings.data_dir, root)
    assert (root / "catalog.json").read_bytes() == before
    assert all(
        len(course.versions) == 1
        for course in ContentRepository(root).validate().courses
    )


def test_publication_dates_follow_versions_without_changing_the_package(
    content_settings: Settings,
):
    source = content_settings.data_dir / "catalog.json"
    definition = json.loads(source.read_bytes())
    changes = definition["courses"][0]
    changes["published_on"] = {"textbooks": "2026-11-01"}
    source.write_text(json.dumps(definition), encoding="utf-8")
    directory = content_settings.content_dir
    original = ContentRepository(directory).catalog().courses[0]
    saved = publish(content_settings.data_dir, directory).courses[0]
    assert saved.latest_version == original.latest_version
    assert saved.versions == original.versions
    assert saved.model_dump(mode="json")["publication_dates"][saved.latest_version] == {
        "textbooks": "2026-11-01",
    }

    changes["release"] += "-next"
    changes["published_on"]["textbooks"] = "2026-11-03"
    source.write_text(json.dumps(definition), encoding="utf-8")
    next_entry = publish(content_settings.data_dir, directory).courses[0]
    assert next_entry.latest_version != saved.latest_version
    assert (
        next_entry.publication_dates[saved.latest_version]
        == (saved.publication_dates[saved.latest_version])
    )
    assert next_entry.model_dump(mode="json")["publication_dates"][
        next_entry.latest_version
    ] == {"textbooks": "2026-11-03"}


def test_pages_publication_restores_and_validates_history(
    content_settings: Settings, tmp_path: Path
):
    source = content_settings.content_dir
    handler = partial(SimpleHTTPRequestHandler, directory=str(tmp_path))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            target = tmp_path / "next"
            restore_publication(f"{base}/first", target)
            assert not target.exists()
            restore_publication(f"{base}/{source.name}", target)

            old = ContentRepository(source).catalog().courses[0]
            definition_path = content_settings.data_dir / "catalog.json"
            definition = json.loads(definition_path.read_bytes())
            definition["courses"][0]["description"] += " 新说明。"
            definition_path.write_text(json.dumps(definition), encoding="utf-8")
            updated = publish(content_settings.data_dir, target).courses[0]
            assert updated.latest_version != old.latest_version
            assert old.latest_version in updated.versions
            _, archive = ContentRepository(target).release(updated, old.latest_version)
            assert (
                archive.read_bytes()
                == (
                    source
                    / "courses"
                    / old.course.id
                    / old.latest_version
                    / "content.zip"
                ).read_bytes()
            )
            assert ContentRepository(target).validate().tools

            broken = (
                source / "courses" / old.course.id / old.latest_version / "content.zip"
            )
            broken.write_bytes(b"corrupted")
            rejected = tmp_path / "rejected"
            with pytest.raises(RepositoryError):
                restore_publication(f"{base}/{source.name}", rejected)
            assert not rejected.exists()
            broken.unlink()
            with pytest.raises(HTTPError):
                restore_publication(f"{base}/{source.name}", rejected)
            assert not rejected.exists()
        finally:
            server.shutdown()
            thread.join()


@pytest.mark.parametrize(
    "failure",
    [
        "invalid-json",
        "missing-file",
        "bad-question-reference",
        "bad-anchor",
        "unsafe-source-path",
    ],
)
def test_failed_publication_preserves_previous_catalog_and_packages(
    content_settings: Settings, failure: str
):
    data = content_settings.data_dir
    root = content_settings.content_dir
    before = (root / "catalog.json").read_bytes()
    repository = ContentRepository(root)
    old = repository.catalog().courses[0]
    _, archive = repository.release(old, old.latest_version)
    previous_bytes = archive.read_bytes()
    points_path = data / "calculus/memory/learning-points.json"
    if failure == "invalid-json":
        points_path.write_text("invalid JSON", encoding="utf-8")
    elif failure == "missing-file":
        points_path.unlink()
    elif failure in ("bad-question-reference", "bad-anchor"):
        points = json.loads(points_path.read_bytes())
        if failure == "bad-anchor":
            points["points"][0]["source"]["textbook"] = "../textbooks/primer.md#missing"
        else:
            points["points"][0]["source"]["question_ids"] = ["M999"]
        points_path.write_text(json.dumps(points), encoding="utf-8")
    else:
        catalog_path = data / "catalog.json"
        catalog = json.loads(catalog_path.read_bytes())
        catalog["courses"][0]["files"][0]["path"] = "../private-file.md"
        catalog_path.write_text(json.dumps(catalog), encoding="utf-8")
    with pytest.raises((ValueError, OSError)):
        publish(data, root)
    assert (root / "catalog.json").read_bytes() == before
    assert repository.release(old, old.latest_version)[1].read_bytes() == previous_bytes
    assert not (root / ".publish-lock").exists()


def test_source_symlink_cannot_read_files_outside_course(
    content_settings: Settings, tmp_path: Path
):
    original = content_settings.data_dir / "calculus/textbooks/primer.md"
    private = tmp_path / "private.md"
    private.write_bytes(original.read_bytes())
    original.unlink()
    try:
        original.symlink_to(private)
    except OSError as error:
        pytest.skip(f"当前系统无法创建符号链接：{error}")
    with pytest.raises(ValueError):
        publish(content_settings.data_dir, content_settings.content_dir)


def test_concurrent_publisher_cannot_change_existing_catalog(
    content_settings: Settings,
):
    root = content_settings.content_dir
    before = (root / "catalog.json").read_bytes()
    lock = root / ".publish-lock"
    lock.mkdir()
    with pytest.raises(RuntimeError, match="publish lock"):
        publish(content_settings.data_dir, root)
    assert (root / "catalog.json").read_bytes() == before
    assert lock.is_dir()


def test_package_write_failure_does_not_commit_new_catalog(
    content_settings: Settings, monkeypatch
):
    import solvemate_server.publish as module

    root = content_settings.content_dir
    before = (root / "catalog.json").read_bytes()
    path = content_settings.data_dir / "calculus/memory/learning-points.json"
    path.write_text(path.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    original_replace = module.os.replace

    def fail_package_commit(source, destination):
        if Path(source).name == "release":
            raise OSError("Simulated package commit failure.")
        return original_replace(source, destination)

    monkeypatch.setattr(module.os, "replace", fail_package_commit)
    with pytest.raises(OSError, match="commit failure"):
        publish(content_settings.data_dir, root)
    assert (root / "catalog.json").read_bytes() == before
    ContentRepository(root).validate()
    assert not (root / ".publish-lock").exists()


def test_outdated_pdf_cannot_replace_published_catalog(content_settings: Settings):
    data, root = content_settings.data_dir, content_settings.content_dir
    before = (root / "catalog.json").read_bytes()
    source = data / "calculus/textbooks/primer.md"
    source.write_text(
        source.read_text(encoding="utf-8") + "\n内容变更\n", encoding="utf-8"
    )
    with pytest.raises(ValueError, match="PDF or page index is outdated"):
        publish(data, root)
    assert (root / "catalog.json").read_bytes() == before


def test_retired_question_versions_are_removed_from_catalog_and_disk(content_settings):
    import shutil

    from solvemate_server.repository import ContentNotFound

    root = content_settings.content_dir
    original = ContentRepository(root).catalog().courses[0]
    retired = "f" * 64
    folder = root / "courses" / original.course.id / retired
    shutil.copytree(
        root / "courses" / original.course.id / original.latest_version, folder
    )
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    manifest["files"].append({"kind": "questions", "path": "questions/questions.json"})
    (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    catalog = json.loads((root / "catalog.json").read_text(encoding="utf-8"))
    catalog["courses"][0]["versions"].append(retired)
    catalog["courses"][0]["publication_dates"][retired] = {"questions": "2026-11-28"}
    (root / "catalog.json").write_text(json.dumps(catalog), encoding="utf-8")
    result = publish(content_settings.data_dir, root)
    assert retired not in result.courses[0].versions
    assert not folder.exists()
    with pytest.raises(ContentNotFound):
        ContentRepository(root).release(result.courses[0], retired)
    ContentRepository(root).validate()

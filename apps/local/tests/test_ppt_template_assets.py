"""预置课件模板首次安装、重复启动和写入失败的行为。"""

from concurrent.futures import ThreadPoolExecutor
from zipfile import ZipFile

import pytest

from solvemate_local import workspace_templates as templates


def test_install_and_preserve_user_template(tmp_path):
    templates.install_workspace_templates(tmp_path)
    target = tmp_path / templates.PPT_TEMPLATE
    assert target.read_bytes() == templates.PPT_TEMPLATE_SOURCE.read_bytes()
    with ZipFile(target) as archive:
        assert archive.testzip() is None
        assert "ppt/presentation.xml" in archive.namelist()
        slides = [
            name
            for name in archive.namelist()
            if name.startswith("ppt/slides/slide") and name.endswith(".xml")
        ]
        assert len(slides) == 8
        text = "".join(archive.read(name).decode("utf-8") for name in slides)
        assert "SVM" in text
    target.write_bytes(b"user edited template")
    templates.install_workspace_templates(tmp_path)
    assert target.read_bytes() == b"user edited template"


def test_concurrent_install_publishes_one_complete_file(tmp_path):
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(templates.install_workspace_templates, [tmp_path, tmp_path]))
    target = tmp_path / templates.PPT_TEMPLATE
    assert target.read_bytes() == templates.PPT_TEMPLATE_SOURCE.read_bytes()
    assert list(target.parent.iterdir()) == [target]


def test_failed_publication_leaves_no_partial_template(tmp_path, monkeypatch):
    def fail(*args):
        raise OSError("Template publication failed")

    monkeypatch.setattr(templates.os, "link", fail)
    with pytest.raises(OSError, match="publication failed"):
        templates.install_workspace_templates(tmp_path)
    target = tmp_path / templates.PPT_TEMPLATE
    assert not target.exists()
    assert list(target.parent.iterdir()) == []

"""安装随软件提供的课件模板；内容不同的用户文件保留原名。"""

import hashlib
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

PPT_TEMPLATE = Path("templates") / "ppt" / "classroom.pptx"
PPT_TEMPLATE_SOURCE = Path(__file__).parent / "assets" / "ppt" / "classroom.pptx"


def workspace_template_path(workspace: Path) -> Path:
    content = PPT_TEMPLATE_SOURCE.read_bytes()
    version = hashlib.sha256(content).hexdigest()[:12]
    candidate = PPT_TEMPLATE
    # 同名且内容不同则为新文件选择名称；不覆盖用户手动修改过的任何版本。
    for index in range(100):
        target = workspace / candidate
        if not target.exists() or (target.is_file() and target.read_bytes() == content):
            return candidate
        suffix = f"-{index}" if index else ""
        candidate = PPT_TEMPLATE.with_name(f"classroom-{version}{suffix}.pptx")
    raise OSError("Could not allocate a distinct built-in template filename")


def install_workspace_templates(workspace: Path) -> Path:
    content = PPT_TEMPLATE_SOURCE.read_bytes()
    for _ in range(3):
        relative = workspace_template_path(workspace)
        destination = workspace / relative
        if destination.is_file() and destination.read_bytes() == content:
            return relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with NamedTemporaryFile(dir=destination.parent, delete=False) as handle:
                temporary = Path(handle.name)
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            try:
                os.link(temporary, destination)
            except FileExistsError:
                continue
            return relative
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    raise OSError(
        "Template installation changed repeatedly; retry after closing other writers"
    )

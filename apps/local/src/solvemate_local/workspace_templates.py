"""将随软件提供的模板放入 Harness 工作区，保留用户已有文件。"""

import os
from pathlib import Path
from tempfile import NamedTemporaryFile

PPT_TEMPLATE = Path("templates") / "ppt" / "classroom.pptx"
PPT_TEMPLATE_SOURCE = Path(__file__).parent / "assets" / "ppt" / "classroom.pptx"


def install_workspace_templates(workspace: Path) -> None:
    destination = workspace / PPT_TEMPLATE
    if destination.is_file():
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    # 先完整写入临时文件，再独占发布；并发启动和后续升级都不覆盖已有模板。
    temporary = None
    try:
        with NamedTemporaryFile(dir=destination.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(PPT_TEMPLATE_SOURCE.read_bytes())
            handle.flush()
            os.fsync(handle.fileno())
        try:
            os.link(temporary, destination)
        except FileExistsError:
            if not destination.is_file():
                raise
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)

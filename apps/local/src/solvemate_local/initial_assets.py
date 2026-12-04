"""为首次安装准备示例笔记图片，随后按普通用户图片保存与备份。"""

from pathlib import Path

from .note_images import save_image

NOTE_IMAGE = Path(__file__).parent / "assets" / "notes" / "svm-margin.png"


def install_initial_note_images(directory: Path) -> None:
    # 先复制图片，前端才可写入引用它的初始笔记；失败时不进入初始化页面。
    save_image(directory, bytearray(NOTE_IMAGE.read_bytes()))

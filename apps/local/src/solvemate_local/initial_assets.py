"""随软件提供的笔记配图；首次安装和内容升级共用同一文件校验。"""

import hashlib
from pathlib import Path

NOTE_IMAGE = Path(__file__).parent / "assets" / "notes" / "svm-margin.png"
IMAGE_NAME = hashlib.sha256(NOTE_IMAGE.read_bytes()).hexdigest() + ".png"
IMAGE_REFERENCE = "uploads/note-images/" + IMAGE_NAME


def note_image_available(directory: Path) -> bool:
    target = directory / IMAGE_NAME
    return target.is_file() and target.read_bytes() == NOTE_IMAGE.read_bytes()


def install_initial_note_images(directory: Path) -> None:
    from .user_data import atomic_write

    if not note_image_available(directory):
        # 先完整保存图片，再允许写入引用；内容哈希相同的损坏文件也可从安装包修复。
        atomic_write(directory / IMAGE_NAME, NOTE_IMAGE.read_bytes())

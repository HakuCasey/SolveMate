"""生成 e2e 测试样本。

在仓库根目录执行：
    python3 -m venv /tmp/solvemate-fixtures
    /tmp/solvemate-fixtures/bin/pip install python-pptx
    /tmp/solvemate-fixtures/bin/python e2e/fixtures/generate.py

除 lesson.pptx 需要 python-pptx 外，其余样本只用标准库。
超过 100 MiB 的文件不入库，由测试在运行时生成。
"""

import json
import zipfile
from pathlib import Path

root = Path(__file__).parent


def write(name, data):
    path = root / name
    path.write_bytes(data if isinstance(data, bytes) else data.encode())
    print("wrote", path.relative_to(root.parent.parent))


def pdf(pages):
    """生成每页一行文字的最小 PDF，供查找和页码用例使用。"""
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", None]
    kids = []
    for index, text in enumerate(pages):
        page_id = len(objects) + 1
        content_id = page_id + 1
        font_id = 3 + 2 * len(pages)
        kids.append(f"{page_id} 0 R")
        stream = f"BT /F1 24 Tf 72 720 Td ({text}) Tj ET"
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {content_id} 0 R >>"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    objects[1] = f"<< /Type /Pages /Kids [{' '.join(kids)}] /Count {len(pages)} >>"
    objects.append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{offset:010d} 00000 n \n" for offset in offsets).encode()
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref}\n%%EOF\n"
    ).encode()
    return out


robot = {
    "aiDefaults": None,
    "courseMemory": True,
    "description": "用于导入测试的机器人",
    "icon": "graduation-cap",
    "id": "fixture-robot",
    "memoryEnabled": True,
    "name": "导入样本教师",
    "prompt": "你是一位耐心的教师。",
    "revision": 1,
    "schemaVersion": 3,
    "skills": ["textbooks", "notes"],
    "specialty": "测试",
    "temperature": 0.4,
}


def robot_file(**changes):
    file = {"format": "solvemate.robot", "version": 1, "robot": robot}
    file.update(changes)
    return json.dumps(file, ensure_ascii=False, indent=2) + "\n"


write("pages-5.pdf", pdf([f"Fixture page {n} keyword-{n}" for n in range(1, 6)]))
write("corrupt.pdf", "%PDF-1.4\nthis is not a real pdf body\n")
write("empty.pdf", b"")
write("not-material.txt", "这不是 PDF 或 PPTX。\n")
write("fake.pptx", "plain text renamed to pptx\n")
write("robot-valid.json", robot_file())
write("robot-invalid.json", "{不是 JSON\n")
write("robot-foreign.json", json.dumps({"hello": "world"}) + "\n")
write("robot-future-version.json", robot_file(version=2))
write("robot-incomplete.json", robot_file(robot={**robot, "prompt": "   "}))
write("backup-invalid.zip", "not a zip archive\n")
with zipfile.ZipFile(root / "backup-foreign.zip", "w") as archive:
    archive.writestr("readme.txt", "不是 SolveMate 备份")
print("wrote e2e/fixtures/backup-foreign.zip")
with zipfile.ZipFile(root / "backup-future-version.zip", "w") as archive:
    archive.writestr(
        "manifest.json",
        json.dumps(
            {
                "format": "solvemate-backup",
                "version": 2,
                "createdAt": "2030-01-01T00:00:00+00:00",
                "files": {},
            }
        ),
    )
print("wrote e2e/fixtures/backup-future-version.zip")

try:
    from pptx import Presentation
    from pptx.util import Inches, Pt
except ImportError:
    print("skip lesson.pptx: python-pptx is not installed")
else:
    deck = Presentation()
    for number in range(1, 4):
        slide = deck.slides.add_slide(deck.slide_layouts[5])
        slide.shapes.title.text = f"课件第 {number} 页"
        box = slide.shapes.add_textbox(Inches(1), Inches(2), Inches(8), Inches(1))
        box.text_frame.text = f"Fixture slide {number}"
        box.text_frame.paragraphs[0].runs[0].font.size = Pt(28)
    deck.core_properties.modified = deck.core_properties.created
    deck.save(root / "lesson.pptx")
    print("wrote e2e/fixtures/lesson.pptx")

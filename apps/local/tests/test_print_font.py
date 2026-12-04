"""可选真机打印验证：SOLVEMATE_TEST_PDF_BROWSER=1 时启动本机打印程序。"""

import asyncio
import base64
import io
import os
from pathlib import Path

import pytest
from pypdf import PdfReader

from solvemate_local.pdf_export import render_pdf


@pytest.mark.skipif(
    os.environ.get("SOLVEMATE_TEST_PDF_BROWSER") != "1",
    reason="Requires explicit local browser verification",
)
def test_pdf_keeps_hanzi_and_actual_radicals_distinct():
    root = Path(__file__).resolve().parents[3]
    font = base64.b64encode(
        (root / "apps/web/src/assets/fonts/solvemate-print.woff2").read_bytes()
    ).decode()
    text = "正文 页面 一二三 使用文字 汉字和部首：文⽂ 页⻚ 一⼀ 用⽤ 中文 English 123"
    html = f"<style>@font-face{{font-family:Print;src:url(data:font/woff2;base64,{font})}}body{{font:20px Print}}</style><h1>中文笔记导出</h1><p>{text}</p><p><b>{text}</b></p>"
    document = asyncio.run(render_pdf(html))
    extracted = "\n".join(
        page.extract_text() for page in PdfReader(io.BytesIO(document)).pages
    )
    assert extracted.count(text) == 2

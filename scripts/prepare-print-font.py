"""从 Noto Sans SC 生成可离线打印且字符映射无歧义的字体。需 fonttools[woff]。"""

import argparse
from pathlib import Path

from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


def prepare(source: Path, destination: Path):
    font = instantiateVariableFont(TTFont(source), {"wght": 400}, inplace=True)
    mapping = font.getBestCmap()
    seen = set()
    order = list(font.getGlyphOrder())
    # 相同形状仍须对应不同字形编号，否则 PDF 的反向字符映射会混淆汉字和部首。
    for code, name in sorted(mapping.items()):
        if name not in seen:
            seen.add(name)
            continue
        unique = f"print.u{code:06X}"
        pen = TTGlyphPen(font.getGlyphSet())
        pen.addComponent(name, (1, 0, 0, 1, 0, 0))
        font["glyf"][unique] = pen.glyph()
        font["hmtx"][unique] = font["hmtx"][name]
        if "vmtx" in font:
            font["vmtx"][unique] = font["vmtx"][name]
        order.append(unique)
        for table in font["cmap"].tables:
            if table.isUnicode() and code in table.cmap:
                table.cmap[code] = unique
    font.setGlyphOrder(order)
    # 衍生字体改名，保留版权和 OFL 许可证信息。
    names = {
        1: "SolveMate Print",
        2: "Regular",
        3: "SolveMate Print Regular 1.0",
        4: "SolveMate Print Regular",
        6: "SolveMatePrint-Regular",
        16: "SolveMate Print",
        17: "Regular",
    }
    for record in font["name"].names:
        if record.nameID in names:
            record.string = names[record.nameID].encode(record.getEncoding())
    font.flavor = "woff2"
    destination.parent.mkdir(parents=True, exist_ok=True)
    font.save(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    prepare(args.source, args.destination)

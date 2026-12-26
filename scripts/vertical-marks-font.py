"""Draws src/features/reader/fonts/vertical-marks.ttf, Komori's own font of the marks that run
along a vertical line: the dashes, the ellipsis and the two-dot leader.

Japanese and Western fonts draw these off the line's center, apart from one another, or lying
across the line. Here each fills its em on the em box's center, turned (text-orientation: mixed)
or by its `vert` form (upright). The font also comes first in a vertical section's stack, so its
space and its metrics, an 88/12 em box, set the line's center whatever fonts are chosen.

Usage: python scripts/vertical-marks-font.py  (needs `pip install fonttools`)
"""

from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen

OUT = Path(__file__).parent.parent / "src/features/reader/fonts/vertical-marks.ttf"
UPM, ASCENT, DESCENT = 1000, 880, -120
MIDDLE = (ASCENT + DESCENT) // 2
LINE, HEAVY, DOT = 46, 110, 75
# Two dashes in a row overlap a little, so no seam shows between them.
OVERLAP = 10


def bar(thickness, vertical):
    half = thickness // 2
    x0, y0, x1, y1 = (
        (UPM // 2 - half, DESCENT - OVERLAP, UPM // 2 + half, ASCENT + OVERLAP)
        if vertical
        else (-OVERLAP, MIDDLE - half, UPM + OVERLAP, MIDDLE + half)
    )
    pen = TTGlyphPen(None)
    pen.moveTo((x0, y0))
    for point in ((x0, y1), (x1, y1), (x1, y0)):
        pen.lineTo(point)
    pen.closePath()
    return pen.glyph()


def dots(count, vertical):
    glyph = TTGlyphPen(None)
    pen = Cu2QuPen(glyph, 1, reverse_direction=True)
    r, k = DOT, 0.5523 * DOT
    for i in range(count):
        along = UPM * (2 * i + 1) / (2 * count)
        x, y = (UPM / 2, ASCENT - along) if vertical else (along, MIDDLE)
        pen.moveTo((x + r, y))
        pen.curveTo((x + r, y + k), (x + k, y + r), (x, y + r))
        pen.curveTo((x - k, y + r), (x - r, y + k), (x - r, y))
        pen.curveTo((x - r, y - k), (x - k, y - r), (x, y - r))
        pen.curveTo((x + k, y - r), (x + r, y - k), (x + r, y))
        pen.closePath()
    return glyph.glyph()


empty = TTGlyphPen(None).glyph
glyphs = {".notdef": empty(), "space": empty()}
for name, draw in {
    "dash": lambda v: bar(LINE, v),
    "heavy": lambda v: bar(HEAVY, v),
    "ellipsis": lambda v: dots(3, v),
    "leader": lambda v: dots(2, v),
}.items():
    glyphs[name] = draw(False)
    glyphs[f"{name}.vert"] = draw(True)

font = FontBuilder(UPM, isTTF=True)
font.setupGlyphOrder(list(glyphs))
font.setupCharacterMap(
    {
        0x20: "space",
        0x2014: "dash",
        0x2015: "dash",
        0x2025: "leader",
        0x2026: "ellipsis",
        0x2500: "dash",
        0x2501: "heavy",
    }
)
font.setupGlyf(glyphs)
drawn = font.font["glyf"]
font.setupHorizontalMetrics(
    {n: (250 if n == "space" else UPM, getattr(drawn[n], "xMin", 0) or 0) for n in glyphs}
)
font.setupHorizontalHeader(ascent=ASCENT, descent=DESCENT)
font.setupVerticalMetrics(
    {n: (UPM, ASCENT - (getattr(drawn[n], "yMax", ASCENT) or ASCENT)) for n in glyphs}
)
font.setupVerticalHeader(ascent=UPM // 2, descent=-UPM // 2)
font.setupNameTable({"familyName": "Komori Vertical Marks", "styleName": "Regular"})
font.setupOS2(
    version=4,
    sTypoAscender=ASCENT,
    sTypoDescender=DESCENT,
    sTypoLineGap=0,
    usWinAscent=ASCENT,
    usWinDescent=-DESCENT,
    fsSelection=0xC0,
)
font.setupPost()
font.addOpenTypeFeatures(
    "languagesystem DFLT dflt; languagesystem kana dflt; languagesystem hani dflt; feature vert {"
    + " ".join(f"sub {n} by {n}.vert;" for n in ("dash", "heavy", "ellipsis", "leader"))
    + "} vert;"
)
# The same file every time it is drawn.
font.font.recalcTimestamp = False
font.font["head"].created = font.font["head"].modified = 0
OUT.parent.mkdir(exist_ok=True)
font.save(OUT)

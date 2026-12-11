"""PDF builders for the Nursery QR project (Punjab Forest Department).

Two documents are produced:

* the plant information sheet (A4 portrait) that visitors open from the QR code;
* the signboard (A4 / A5 / A6 landscape) that is printed and placed beside the plant.

Punjabi (Gurmukhi) text is shaped with HarfBuzz (fpdf2 + uharfbuzz), so vowel
signs such as sihari (ਿ) land in the right place. English text uses Noto Sans,
Punjabi text uses Noto Sans Gurmukhi, and each falls back to the other for any
character it lacks (for example the danda "।" or Latin letters).
"""
from __future__ import annotations

import io
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

import segno
from fpdf import FPDF
from PIL import Image, ImageOps

FONT_DIR = Path(__file__).parent / "fonts"
logging.getLogger("fontTools").setLevel(logging.WARNING)

# Colours (RGB)
GREEN = (28, 77, 46)
LEAF = (92, 148, 74)
PALE = (238, 244, 233)
INK = (30, 34, 32)
MUTED = (92, 102, 96)
QR_INK = (16, 22, 18)
WHITE = (255, 255, 255)

PT = 0.352778  # millimetres per point

# Labels printed on the documents. Edit here if you want different wording.
PLANT_TYPES = {
    "tree": ("Tree", "ਰੁੱਖ"),
    "shrub": ("Shrub", "ਝਾੜੀ"),
    "herb": ("Herb", "ਬੂਟੀ"),
    "climber": ("Climber", "ਵੇਲ"),
    "grass": ("Grass / Bamboo", "ਘਾਹ / ਬਾਂਸ"),
    "palm": ("Palm", "ਪਾਮ"),
    "other": ("Other", "ਹੋਰ"),
}
LABELS = {
    "about_pa": "ਪੌਦੇ ਬਾਰੇ ਜਾਣਕਾਰੀ",
    "about_en": "About this plant",
    "family": ("Family", "ਪਰਿਵਾਰ"),
    "type": ("Type", "ਕਿਸਮ"),
    "scan_pa": "ਹੋਰ ਜਾਣਕਾਰੀ ਲਈ ਸਕੈਨ ਕਰੋ",
    "scan_en": "Scan for more information",
}

SIGN_SIZES = {  # landscape width x height, millimetres
    "A4": (297.0, 210.0),
    "A5": (210.0, 148.0),
    "A6": (148.0, 105.0),
}

IST = timezone(timedelta(hours=5, minutes=30))


# --------------------------------------------------------------------------- #
# Base document
# --------------------------------------------------------------------------- #
class _Doc(FPDF):
    """FPDF with the project fonts registered and HarfBuzz shaping on."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.footer_text = ""
        fonts = [
            ("NotoSans", "", "NotoSans-Regular.ttf"),
            ("NotoSans", "B", "NotoSans-Bold.ttf"),
            ("NotoSans", "I", "NotoSans-Italic.ttf"),
            ("Gurmukhi", "", "NotoSansGurmukhi-Regular.ttf"),
            ("Gurmukhi", "B", "NotoSansGurmukhi-Bold.ttf"),
            ("NotoSerif", "", "NotoSerif-Regular.ttf"),
            ("NotoSerif", "B", "NotoSerif-Bold.ttf"),
            ("NotoSerif", "I", "NotoSerif-Italic.ttf"),
            ("SerifGurmukhi", "", "NotoSerifGurmukhi-Regular.ttf"),
            ("SerifGurmukhi", "B", "NotoSerifGurmukhi-Bold.ttf"),
        ]
        for family, style, file in fonts:
            self.add_font(family, style, str(FONT_DIR / file))
        self.set_text_shaping(True)
        self.set_creator("Nursery QR Signboards, Punjab Forest Department")

    # Font helpers -------------------------------------------------------- #
    def en(self, size: float, style: str = "") -> None:
        self.set_fallback_fonts(["Gurmukhi"], exact_match=False)
        self.set_font("NotoSans", style, size)

    def pa(self, size: float, style: str = "") -> None:
        self.set_fallback_fonts(["NotoSans"], exact_match=False)
        self.set_font("Gurmukhi", style.replace("I", ""), size)

    def footer(self) -> None:  # called automatically by fpdf2
        if not self.footer_text:
            return
        self.set_draw_color(*LEAF)
        self.set_line_width(0.3)
        y = self.h - 13
        self.line(self.l_margin, y, self.w - self.r_margin, y)
        self.set_xy(self.l_margin, y + 1.5)
        self.en(8)
        self.set_text_color(*MUTED)
        self.cell(self.epw, 5, self.footer_text, align="L")


def _set_font(pdf: _Doc, lang: str, size: float, style: str = "", face: str = "sans") -> None:
    if face == "serif":
        if lang == "pa":
            pdf.set_fallback_fonts(["NotoSerif"], exact_match=False)
            pdf.set_font("SerifGurmukhi", style.replace("I", ""), size)
        else:
            pdf.set_fallback_fonts(["SerifGurmukhi"], exact_match=False)
            pdf.set_font("NotoSerif", style, size)
        return
    (pdf.pa if lang == "pa" else pdf.en)(size, style)


def _line_h(lang: str, size_pt: float, factor: float | None = None) -> float:
    """Line height in mm. Gurmukhi needs extra room for vowel signs."""
    if factor is None:
        factor = 1.55 if lang == "pa" else 1.3
    return size_pt * PT * factor


def _count_lines(pdf: _Doc, text: str, width: float, h: float) -> int:
    lines = pdf.multi_cell(width, h, text, dry_run=True, output="LINES", align="L")
    return max(1, len(lines))


def _fit(pdf: _Doc, text: str, lang: str, style: str, width: float,
         max_pt: float, min_pt: float, max_lines: int = 2, face: str = "sans") -> tuple[float, int]:
    """Largest font size that fits `text` in `width`.

    First tries to keep the text on one line (down to 60% of the maximum
    size); if that is not possible, allows up to `max_lines` lines.
    Returns (size_pt, line_count) and leaves that font selected.
    """
    def lines_at(pt: float) -> int:
        _set_font(pdf, lang, pt, style, face)
        return _count_lines(pdf, text, width, _line_h(lang, pt))

    pt = max_pt
    while pt >= max(min_pt, max_pt * 0.6):
        if lines_at(pt) == 1:
            return pt, 1
        pt -= 0.5
    pt = max_pt * 0.85
    while pt >= min_pt:
        n = lines_at(pt)
        if n <= max_lines:
            return pt, n
        pt -= 0.5
    return min_pt, lines_at(min_pt)


def _clean(s: str | None) -> str:
    return (s or "").replace("\r\n", "\n").replace("\r", "\n").strip()


def _type_label(t: str | None) -> tuple[str, str] | None:
    return PLANT_TYPES.get((t or "").strip().lower())


# --------------------------------------------------------------------------- #
# Photo
# --------------------------------------------------------------------------- #
def prepare_photo(data: bytes, max_px: int = 1800) -> tuple[io.BytesIO, int, int]:
    """Fix EXIF rotation, cap the size and re-encode as JPEG for the PDF."""
    with Image.open(io.BytesIO(data)) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode not in ("RGB", "L"):
            bg = Image.new("RGB", im.size, WHITE)
            im = im.convert("RGBA")
            bg.paste(im, mask=im.split()[-1])
            im = bg
        im = im.convert("RGB")
        im.thumbnail((max_px, max_px), Image.LANCZOS)
        out = io.BytesIO()
        im.save(out, "JPEG", quality=85, optimize=True, progressive=False)
        out.seek(0)
        return out, im.width, im.height


# --------------------------------------------------------------------------- #
# QR code (drawn as vector rectangles: crisp at any print size)
# --------------------------------------------------------------------------- #
def draw_qr(pdf: FPDF, data: str, x: float, y: float, size: float,
            quiet: int = 4, color=QR_INK) -> None:
    qr = segno.make(data, error="q", micro=False)
    rows = [list(r) for r in qr.matrix]
    n = len(rows)
    m = size / (n + 2 * quiet)
    pdf.set_fill_color(*WHITE)
    pdf.rect(x, y, size, size, style="F")
    pdf.set_fill_color(*color)
    eps = min(0.02, m * 0.05)  # tiny overlap so no hairlines show between modules
    for r, row in enumerate(rows):
        c = 0
        while c < n:
            if row[c]:
                start = c
                while c < n and row[c]:
                    c += 1
                pdf.rect(x + (quiet + start) * m, y + (quiet + r) * m,
                         (c - start) * m + eps, m + eps, style="F")
            else:
                c += 1


# --------------------------------------------------------------------------- #
# Plant information sheet (what visitors see)
# --------------------------------------------------------------------------- #
def _paragraphs(pdf: _Doc, text: str, lang: str, size: float, width: float) -> None:
    h = _line_h(lang, size, 1.6 if lang == "pa" else 1.45)
    for raw in text.split("\n"):
        line = raw.strip()
        if not line:
            pdf.ln(h * 0.45)
            continue
        _set_font(pdf, lang, size)
        pdf.set_text_color(*INK)
        bullet = line[:1] in ("-", "*", "•") and len(line) > 1
        if bullet:
            body = line[1:].strip()
            x0 = pdf.l_margin
            pdf.set_x(x0)
            pdf.en(size)
            pdf.cell(5, h, "•")
            _set_font(pdf, lang, size)
            pdf.multi_cell(width - 5, h, body, new_x="LMARGIN", new_y="NEXT", align="L")
        else:
            pdf.set_x(pdf.l_margin)
            pdf.multi_cell(width, h, line, new_x="LMARGIN", new_y="NEXT", align="L")
        pdf.ln(h * 0.25)


def _section_heading(pdf: _Doc, text: str, lang: str) -> None:
    size = 14 if lang == "pa" else 13
    h = _line_h(lang, size, 1.5)
    if pdf.get_y() + h + 18 > pdf.page_break_trigger:
        pdf.add_page()
    y = pdf.get_y() + 2
    pdf.set_fill_color(*LEAF)
    pdf.rect(pdf.l_margin, y + h * 0.2, 1.6, h * 0.6, style="F")
    pdf.set_xy(pdf.l_margin + 4, y)
    _set_font(pdf, lang, size, "B")
    pdf.set_text_color(*GREEN)
    pdf.cell(0, h, text, new_x="LMARGIN", new_y="NEXT")
    pdf.ln(1)


def build_info_pdf(plant: dict, settings: dict, photo: bytes | None) -> bytes:
    name_en = _clean(plant.get("name_en"))
    name_pa = _clean(plant.get("name_pa"))
    sci = _clean(plant.get("scientific"))
    family = _clean(plant.get("family"))
    ptype = _type_label(plant.get("type"))
    desc_pa = _clean(plant.get("desc_pa"))
    desc_en = _clean(plant.get("desc_en"))
    # Plant numbers are not printed: they would leave gaps when plants are deleted.

    org_en = _clean(settings.get("org_en"))
    org_pa = _clean(settings.get("org_pa"))
    nur_en = _clean(settings.get("nursery_en"))
    nur_pa = _clean(settings.get("nursery_pa"))

    pdf = _Doc(orientation="P", unit="mm", format="A4")
    title = " - ".join(p for p in (name_en, name_pa) if p) or "Plant"
    pdf.set_title(title)
    pdf.set_subject(sci or title)
    if org_en:
        pdf.set_author(org_en)
    pdf.set_margins(16, 16, 16)
    pdf.set_auto_page_break(True, margin=18)
    today = datetime.now(IST).strftime("%d %b %Y")
    foot = " · ".join(p for p in (nur_en, org_en) if p)
    pdf.footer_text = f"{foot}   |   Updated {today}" if foot else f"Updated {today}"
    pdf.add_page()
    W = pdf.epw

    # Header band ---------------------------------------------------------
    band_h = 21
    pdf.set_fill_color(*GREEN)
    pdf.rect(0, 0, pdf.w, band_h, style="F")
    head_w = W
    line1 = " · ".join(p for p in (org_pa, nur_pa) if p)
    line2 = " · ".join(p for p in (org_en, nur_en) if p)
    pdf.set_text_color(*WHITE)
    if line1:
        pdf.set_xy(pdf.l_margin, 3.2)
        pdf.pa(11.5, "B")
        pdf.cell(head_w, 8, line1)
    if line2:
        pdf.set_xy(pdf.l_margin, 11.2 if line1 else 7)
        pdf.en(9.5)
        pdf.cell(head_w, 6, line2)
    pdf.set_y(band_h + 8)

    # Names ---------------------------------------------------------------
    if name_pa:
        pt, _ = _fit(pdf, name_pa, "pa", "B", W, 30, 18)
        pdf.set_text_color(*GREEN)
        pdf.multi_cell(W, _line_h("pa", pt, 1.4), name_pa, new_x="LMARGIN", new_y="NEXT", align="L")
    if name_en:
        pt, _ = _fit(pdf, name_en, "en", "B", W, 22 if name_pa else 28, 14)
        pdf.set_text_color(*INK)
        pdf.multi_cell(W, _line_h("en", pt, 1.25), name_en, new_x="LMARGIN", new_y="NEXT", align="L")
    if sci:
        pdf.en(13, "I")
        pdf.set_text_color(*MUTED)
        pdf.multi_cell(W, _line_h("en", 13, 1.35), sci, new_x="LMARGIN", new_y="NEXT", align="L")

    # Facts chips ---------------------------------------------------------
    chips = []
    if family:
        chips.append(f"{LABELS['family'][0]} / {LABELS['family'][1]}: {family}")
    if ptype:
        chips.append(f"{LABELS['type'][0]} / {LABELS['type'][1]}: {ptype[0]} · {ptype[1]}")
    if chips:
        pdf.ln(2)
        x = pdf.l_margin
        y = pdf.get_y()
        ch = 8
        for chip in chips:
            pdf.en(9.5)
            w = pdf.get_string_width(chip) + 8
            if x + w > pdf.l_margin + W:
                x = pdf.l_margin
                y += ch + 2
            pdf.set_fill_color(*PALE)
            pdf.rect(x, y, w, ch, style="F", round_corners=True, corner_radius=2)
            pdf.set_text_color(*GREEN)
            pdf.set_xy(x, y)
            pdf.cell(w, ch, chip, align="C")
            x += w + 3
        pdf.set_xy(pdf.l_margin, y + ch)

    # Photo ---------------------------------------------------------------
    if photo:
        buf, iw, ih = prepare_photo(photo)
        pdf.ln(5)
        max_w, max_h = W, 108
        scale = min(max_w / iw, max_h / ih)
        w, h = iw * scale, ih * scale
        if pdf.get_y() + h > pdf.page_break_trigger:
            pdf.add_page()
        x = pdf.l_margin + (W - w) / 2
        y = pdf.get_y()
        pdf.image(buf, x=x, y=y, w=w, h=h)
        pdf.set_draw_color(*PALE)
        pdf.set_line_width(0.6)
        pdf.rect(x, y, w, h)
        pdf.set_y(y + h + 4)
    else:
        pdf.ln(4)

    # Descriptions ----------------------------------------------------------
    if desc_pa:
        _section_heading(pdf, LABELS["about_pa"], "pa")
        _paragraphs(pdf, desc_pa, "pa", 12, W)
        pdf.ln(2)
    if desc_en:
        _section_heading(pdf, LABELS["about_en"], "en")
        _paragraphs(pdf, desc_en, "en", 11, W)

    return bytes(pdf.output())


# --------------------------------------------------------------------------- #
# Signboards (what gets printed and fixed beside the plant)
# --------------------------------------------------------------------------- #
SARSON = (232, 185, 15)
CREAM = (247, 243, 228)

# The five signboard designs the admin can choose from (Settings > Signboard design).
TEMPLATES = {
    "classic": ("Classic green", "ਕਲਾਸਿਕ ਹਰਾ"),
    "forest": ("Deep forest", "ਗੂੜ੍ਹਾ ਹਰਾ"),
    "sarson": ("Sarson yellow", "ਸਰ੍ਹੋਂ ਪੀਲਾ"),
    "herbarium": ("Herbarium label", "ਹਰਬੇਰੀਅਮ ਲੇਬਲ"),
    "bigqr": ("Big QR", "ਵੱਡਾ QR"),
}


def _board_data(item: dict, settings: dict) -> dict:
    ptype = _type_label(item.get("type"))
    org_en, org_pa = _clean(settings.get("org_en")), _clean(settings.get("org_pa"))
    nur_en, nur_pa = _clean(settings.get("nursery_en")), _clean(settings.get("nursery_pa"))
    family = _clean(item.get("family"))
    return {
        "name_en": _clean(item.get("name_en")),
        "name_pa": _clean(item.get("name_pa")),
        "sci": _clean(item.get("scientific")),
        "family": family,
        "ptype": ptype,
        "meta": " · ".join(p for p in (family, *(ptype or ())) if p),
        "url": _clean(item.get("url")),
        "head_pa": " · ".join(p for p in (org_pa, nur_pa) if p),
        "head_en": " · ".join(p for p in (org_en, nur_en) if p),
    }


def _header(pdf, d, x, y, w, k, c1, c2, face="sans", align="L", s1=11.5, s2=9):
    """Department / nursery lines. Returns the height used."""
    used = 0
    if d["head_pa"]:
        pdf.set_text_color(*c1)
        _fit(pdf, d["head_pa"], "pa", "B", w, s1 * k, 6, max_lines=1, face=face)
        pdf.set_xy(x, y)
        pdf.cell(w, 7.6 * k, d["head_pa"], align=align)
        used += 7.6 * k
    if d["head_en"]:
        pdf.set_text_color(*c2)
        _fit(pdf, d["head_en"], "en", "", w, s2 * k, 5, max_lines=1, face=face)
        pdf.set_xy(x, y + used)
        pdf.cell(w, 5.8 * k, d["head_en"], align=align)
        used += 5.8 * k
    return used


def _scan_caption(pdf, x, y, w, k, c1, c2, face="sans"):
    pdf.set_text_color(*c1)
    _fit(pdf, LABELS["scan_pa"], "pa", "B", w, 11 * k, 6, max_lines=1, face=face)
    pdf.set_xy(x, y)
    pdf.cell(w, 7.5 * k, LABELS["scan_pa"], align="C")
    pdf.set_text_color(*c2)
    _fit(pdf, LABELS["scan_en"], "en", "", w, 9 * k, 5, max_lines=1, face=face)
    pdf.set_xy(x, y + 7.3 * k)
    pdf.cell(w, 5.5 * k, LABELS["scan_en"], align="C")


def _names(pdf, d, x, top, bottom, col_w, k, *, colors, face="sans", align="L",
           max_pa=46, max_en=28, max_sci=17, rule=True, meta=True):
    """Punjabi name, English name, scientific name and family/type, centred vertically."""
    c_pa, c_en, c_sci, c_meta, c_rule = colors
    blocks = []  # (lang, style, pt, line_h, text, colour, gap_after)
    if d["name_pa"]:
        pt, _ = _fit(pdf, d["name_pa"], "pa", "B", col_w, max_pa * k, 16 * k, face=face)
        blocks.append(("pa", "B", pt, _line_h("pa", pt, 1.35), d["name_pa"], c_pa, 1.5 * k))
    if d["name_en"]:
        pt, _ = _fit(pdf, d["name_en"], "en", "B", col_w, (max_en if d["name_pa"] else max_en * 1.4) * k, 12 * k, face=face)
        blocks.append(("en", "B", pt, _line_h("en", pt, 1.2), d["name_en"], c_en, 2 * k))
    if d["sci"]:
        pt, _ = _fit(pdf, d["sci"], "en", "I", col_w, max_sci * k, 9 * k, face=face)
        blocks.append(("en", "I", pt, _line_h("en", pt, 1.3), d["sci"], c_sci, 0))
    show_meta = meta and d["meta"]
    rule_gap = 6 * k if show_meta else 0
    if show_meta:
        pt, _ = _fit(pdf, d["meta"], "en", "", col_w, 12 * k, 7 * k, face=face)
        blocks.append(("en", "", pt, _line_h("en", pt, 1.35), d["meta"], c_meta, 0))
    heights = []
    for lang, style, pt, lh, text, _, gap in blocks:
        _set_font(pdf, lang, pt, style, face)
        heights.append(_count_lines(pdf, text, col_w, lh) * lh + gap)
    y = top + max(0, (bottom - top - sum(heights) - rule_gap) / 2)
    for i, (lang, style, pt, lh, text, colour, gap) in enumerate(blocks):
        if show_meta and i == len(blocks) - 1:
            if rule:
                pdf.set_draw_color(*c_rule)
                pdf.set_line_width(1.2 * k)
                yy = y + rule_gap / 2
                x0 = x + (col_w - 26 * k) / 2 if align == "C" else x
                pdf.line(x0, yy, x0 + 26 * k, yy)
            y += rule_gap
        _set_font(pdf, lang, pt, style, face)
        pdf.set_text_color(*colour)
        pdf.set_xy(x, y)
        pdf.multi_cell(col_w, lh, text, new_x="LMARGIN", new_y="NEXT", align=align)
        y += heights[i]


def _tile(pdf, x, y, size, radius, fill=WHITE):
    pdf.set_fill_color(*fill)
    pdf.rect(x, y, size, size, style="F", round_corners=True, corner_radius=radius)


# --- 1. Classic green: green header band, rounded green frame --------------
def _tpl_classic(pdf, d, W, H, k):
    m, r, band, pad = 5 * k, 5 * k, 17 * k, 7 * k
    pdf.set_fill_color(*WHITE)
    pdf.rect(0, 0, W, H, style="F")
    pdf.set_fill_color(*GREEN)
    pdf.rect(m, m, W - 2 * m, band + r, style="F", round_corners=True, corner_radius=r)
    pdf.set_fill_color(*WHITE)
    pdf.rect(m, m + band, W - 2 * m, r + 0.2, style="F")
    pdf.set_draw_color(*GREEN)
    pdf.set_line_width(1.4 * k)
    pdf.rect(m, m, W - 2 * m, H - 2 * m, style="D", round_corners=True, corner_radius=r)
    hw = W - 2 * m - 2 * pad
    hh = (7.6 if d["head_pa"] else 0) + (5.8 if d["head_en"] else 0)
    _header(pdf, d, m + pad - 2 * k, m + (band - hh * k) / 2, hw, k, WHITE, (220, 232, 214))

    top, bottom = m + band + pad, H - m - pad
    cap = 15 * k
    qr = min(bottom - top - cap, 0.43 * W)
    qx, qy = W - m - pad - qr, top + (bottom - top - cap - qr) / 2
    if d["url"]:
        draw_qr(pdf, d["url"], qx, qy, qr)
    _scan_caption(pdf, qx - 4 * k, qy + qr + 0.5 * k, qr + 8 * k, k, GREEN, MUTED)
    lx = m + pad
    _names(pdf, d, lx, top, bottom, qx - lx - 6 * k, k, colors=(GREEN, INK, MUTED, MUTED, LEAF))


# --- 2. Deep forest: dark green board, white text, QR on a white tile --------
def _tpl_forest(pdf, d, W, H, k):
    m, pad = 5 * k, 8 * k
    pdf.set_fill_color(*GREEN)
    pdf.rect(0, 0, W, H, style="F")
    pdf.set_draw_color(*SARSON)
    pdf.set_line_width(0.7 * k)
    pdf.rect(m, m, W - 2 * m, H - 2 * m, style="D", round_corners=True, corner_radius=4 * k)
    used = _header(pdf, d, m + pad, m + 5 * k, W - 2 * m - 2 * pad, k, SARSON, (214, 228, 206))
    ry = m + 5 * k + used + 3 * k
    pdf.set_draw_color(*SARSON)
    pdf.set_line_width(0.5 * k)
    pdf.line(m + pad, ry, W - m - pad, ry)

    top, bottom = ry + 6 * k, H - m - pad
    cap, tp = 14 * k, 3 * k
    tile = min(bottom - top - cap, 0.43 * W)
    tx, ty = W - m - pad - tile, top + (bottom - top - cap - tile) / 2
    _tile(pdf, tx, ty, tile, 3 * k)
    if d["url"]:
        draw_qr(pdf, d["url"], tx + tp, ty + tp, tile - 2 * tp)
    _scan_caption(pdf, tx - 4 * k, ty + tile + 1 * k, tile + 8 * k, k, SARSON, (214, 228, 206))
    lx = m + pad
    _names(pdf, d, lx, top, bottom, tx - lx - 7 * k, k,
           colors=(WHITE, (234, 242, 227), (190, 212, 184), (205, 222, 198), SARSON))


# --- 3. Sarson yellow: mustard top band, green foot strip, square edges ----
def _tpl_sarson(pdf, d, W, H, k):
    band, foot, pad = 20 * k, 6 * k, 9 * k
    pdf.set_fill_color(*WHITE)
    pdf.rect(0, 0, W, H, style="F")
    pdf.set_fill_color(*SARSON)
    pdf.rect(0, 0, W, band, style="F")
    pdf.set_fill_color(*GREEN)
    pdf.rect(0, H - foot, W, foot, style="F")
    hh = (7.6 if d["head_pa"] else 0) + (5.8 if d["head_en"] else 0)
    _header(pdf, d, pad, (band - hh * k) / 2, W - 2 * pad, k, GREEN, (60, 72, 50), s1=12.5, s2=9.5)

    top, bottom = band + 6 * k, H - foot - 6 * k
    cap = 15 * k
    qr = min(bottom - top - cap, 0.42 * W)
    qx, qy = W - pad - qr, top + (bottom - top - cap - qr) / 2
    pdf.set_draw_color(*GREEN)
    pdf.set_line_width(0.8 * k)
    pdf.rect(qx - 1.5 * k, qy - 1.5 * k, qr + 3 * k, qr + 3 * k, style="D")
    if d["url"]:
        draw_qr(pdf, d["url"], qx, qy, qr)
    _scan_caption(pdf, qx - 4 * k, qy + qr + 2 * k, qr + 8 * k, k, GREEN, MUTED)
    _names(pdf, d, pad, top, bottom, qx - pad - 9 * k, k, colors=(GREEN, INK, MUTED, MUTED, SARSON))


# --- 4. Herbarium label: cream paper, double rule, serif type, label rows ---
def _tpl_herbarium(pdf, d, W, H, k):
    m = 6 * k
    pdf.set_fill_color(*CREAM)
    pdf.rect(0, 0, W, H, style="F")
    pdf.set_draw_color(*GREEN)
    pdf.set_line_width(1.0 * k)
    pdf.rect(m, m, W - 2 * m, H - 2 * m, style="D")
    pdf.set_line_width(0.35 * k)
    pdf.rect(m + 2.2 * k, m + 2.2 * k, W - 2 * m - 4.4 * k, H - 2 * m - 4.4 * k, style="D")
    inner = m + 2.2 * k
    pad = 8 * k
    used = _header(pdf, d, inner + pad, inner + 4 * k, W - 2 * inner - 2 * pad, k, GREEN, MUTED,
                   face="serif", align="C", s1=11, s2=8.5)
    ry = inner + 4 * k + used + 2.5 * k
    pdf.set_draw_color(*GREEN)
    pdf.set_line_width(0.35 * k)
    pdf.line(W / 2 - 30 * k, ry, W / 2 + 30 * k, ry)

    top, bottom = ry + 5 * k, H - inner - pad + 2 * k
    cap = 14 * k
    qr = min(bottom - top - cap, 0.4 * W)
    qx, qy = W - inner - pad - qr, top + (bottom - top - cap - qr) / 2
    pdf.set_fill_color(*WHITE)
    pdf.rect(qx - 2 * k, qy - 2 * k, qr + 4 * k, qr + 4 * k, style="FD")
    if d["url"]:
        draw_qr(pdf, d["url"], qx, qy, qr)
    _scan_caption(pdf, qx - 4 * k, qy + qr + 3 * k, qr + 8 * k, k, GREEN, MUTED, face="serif")

    lx = inner + pad
    col_w = qx - lx - 9 * k
    rows = []
    if d["family"]:
        rows.append((f"{LABELS['family'][0]} / {LABELS['family'][1]}", d["family"]))
    if d["ptype"]:
        rows.append((f"{LABELS['type'][0]} / {LABELS['type'][1]}", f"{d['ptype'][0]} · {d['ptype'][1]}"))
    rows_h = len(rows) * 7.5 * k + (3 * k if rows else 0)
    _names(pdf, d, lx, top, bottom - rows_h, col_w, k, face="serif",
           colors=(GREEN, INK, MUTED, MUTED, LEAF), max_pa=40, max_en=24, meta=False)
    y = bottom - rows_h + 3 * k
    for label, value in rows:
        pdf.set_draw_color(*GREEN)
        pdf.set_line_width(0.25 * k)
        pdf.set_dash_pattern(dash=0.6 * k, gap=0.9 * k)
        pdf.line(lx, y + 6.4 * k, lx + col_w, y + 6.4 * k)
        pdf.set_dash_pattern()
        _set_font(pdf, "en", 8 * k, "", "serif")
        pdf.set_text_color(*MUTED)
        pdf.set_xy(lx, y)
        lw = min(col_w * 0.48, pdf.get_string_width(label) + 4 * k)
        pdf.cell(lw, 7 * k, label)
        _set_font(pdf, "en", 10 * k, "", "serif")
        pdf.set_text_color(*INK)
        pdf.set_xy(lx + lw, y)
        pdf.cell(col_w - lw, 7 * k, value)
        y += 7.5 * k


# --- 5. Big QR: green panel with a large QR on the left, names on the right -
def _tpl_bigqr(pdf, d, W, H, k):
    m, r, pad = 5 * k, 5 * k, 7 * k
    pdf.set_fill_color(*WHITE)
    pdf.rect(0, 0, W, H, style="F")
    cap, tp = 14 * k, 3 * k
    tile = min(H - 2 * m - 2 * pad - cap, 0.5 * W)
    panel_w = tile + 2 * pad
    pdf.set_fill_color(*GREEN)
    pdf.rect(m, m, panel_w + r, H - 2 * m, style="F", round_corners=True, corner_radius=r)
    pdf.set_fill_color(*WHITE)
    pdf.rect(m + panel_w, m, r + 0.2, H - 2 * m, style="F")
    pdf.set_draw_color(*GREEN)
    pdf.set_line_width(1.4 * k)
    pdf.rect(m, m, W - 2 * m, H - 2 * m, style="D", round_corners=True, corner_radius=r)
    tx = m + pad
    ty = m + (H - 2 * m - tile - cap) / 2
    _tile(pdf, tx, ty, tile, 3 * k)
    if d["url"]:
        draw_qr(pdf, d["url"], tx + tp, ty + tp, tile - 2 * tp)
    _scan_caption(pdf, tx - 3 * k, ty + tile + 1.5 * k, tile + 6 * k, k, SARSON, (214, 228, 206))

    lx = m + panel_w + pad + 1 * k
    col_w = W - m - pad - lx
    used = _header(pdf, d, lx, m + pad - 2 * k, col_w, k, GREEN, MUTED, s1=10, s2=8)
    _names(pdf, d, lx, m + pad + used + 2 * k, H - m - pad, col_w, k,
           colors=(GREEN, INK, MUTED, MUTED, LEAF), max_pa=40, max_en=24)


_TEMPLATE_FUNCS = {
    "classic": _tpl_classic,
    "forest": _tpl_forest,
    "sarson": _tpl_sarson,
    "herbarium": _tpl_herbarium,
    "bigqr": _tpl_bigqr,
}


def _signboard_page(pdf: _Doc, item: dict, settings: dict, W: float, H: float, template: str) -> None:
    pdf.add_page()
    _TEMPLATE_FUNCS.get(template, _tpl_classic)(pdf, _board_data(item, settings), W, H, H / 148.0)


def build_signboards_pdf(items: list[dict], settings: dict, size: str = "A5", template: str = "classic") -> bytes:
    W, H = SIGN_SIZES.get(size, SIGN_SIZES["A5"])
    pdf = _Doc(orientation="P", unit="mm", format=(W, H))
    pdf.set_auto_page_break(False)
    pdf.set_margins(0, 0, 0)
    pdf.set_title("Nursery signboards" if len(items) > 1 else
                  (_clean(items[0].get("name_en")) or "Signboard"))
    for item in items:
        _signboard_page(pdf, item, settings, W, H, template)
    return bytes(pdf.output())

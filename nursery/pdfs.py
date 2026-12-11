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
    "no": "No.",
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


def _set_font(pdf: _Doc, lang: str, size: float, style: str = "") -> None:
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
         max_pt: float, min_pt: float, max_lines: int = 2) -> tuple[float, int]:
    """Largest font size that fits `text` in `width`.

    First tries to keep the text on one line (down to 60% of the maximum
    size); if that is not possible, allows up to `max_lines` lines.
    Returns (size_pt, line_count) and leaves that font selected.
    """
    def lines_at(pt: float) -> int:
        _set_font(pdf, lang, pt, style)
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


def _num(n) -> str:
    try:
        return f"{int(n):03d}"
    except (TypeError, ValueError):
        return ""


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
    number = _num(plant.get("number"))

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
    right_w = 0
    if number:
        pdf.en(10, "B")
        label = f"{LABELS['no']} {number}"
        right_w = pdf.get_string_width(label) + 8
        bx = pdf.w - pdf.r_margin - right_w
        pdf.set_fill_color(*LEAF)
        pdf.rect(bx, 6, right_w, 9, style="F", round_corners=True, corner_radius=2)
        pdf.set_text_color(*WHITE)
        pdf.set_xy(bx, 6)
        pdf.cell(right_w, 9, label, align="C")
    head_w = W - right_w - 4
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
def _signboard_page(pdf: _Doc, item: dict, settings: dict, W: float, H: float) -> None:
    k = H / 148.0  # scale relative to A5
    pdf.add_page()

    name_en = _clean(item.get("name_en"))
    name_pa = _clean(item.get("name_pa"))
    sci = _clean(item.get("scientific"))
    family = _clean(item.get("family"))
    ptype = _type_label(item.get("type"))
    number = _num(item.get("number"))
    url = _clean(item.get("url"))

    org_en = _clean(settings.get("org_en"))
    org_pa = _clean(settings.get("org_pa"))
    nur_en = _clean(settings.get("nursery_en"))
    nur_pa = _clean(settings.get("nursery_pa"))

    m = 5 * k            # outer margin (also bleed-safe area)
    r = 5 * k            # corner radius
    band = 17 * k        # header band height
    pad = 7 * k          # inner padding

    # Frame and header band
    pdf.set_fill_color(*WHITE)
    pdf.rect(0, 0, W, H, style="F")
    pdf.set_fill_color(*GREEN)
    pdf.rect(m, m, W - 2 * m, band + r, style="F", round_corners=True, corner_radius=r)
    pdf.set_fill_color(*WHITE)
    pdf.rect(m, m + band, W - 2 * m, r + 0.2, style="F")
    pdf.set_draw_color(*GREEN)
    pdf.set_line_width(1.4 * k)
    pdf.rect(m, m, W - 2 * m, H - 2 * m, style="D", round_corners=True, corner_radius=r)

    # Header text
    num_w = 0
    if number:
        pdf.en(11 * k, "B")
        label = f"{LABELS['no']} {number}"
        num_w = pdf.get_string_width(label) + 8 * k
        bx = W - m - pad - num_w + 3 * k
        by = m + (band - 9 * k) / 2
        pdf.set_fill_color(*LEAF)
        pdf.rect(bx, by, num_w, 9 * k, style="F", round_corners=True, corner_radius=2 * k)
        pdf.set_text_color(*WHITE)
        pdf.set_xy(bx, by)
        pdf.cell(num_w, 9 * k, label, align="C")
    head_w = W - 2 * m - 2 * pad - num_w
    line1 = " · ".join(p for p in (org_pa, nur_pa) if p)
    line2 = " · ".join(p for p in (org_en, nur_en) if p)
    pdf.set_text_color(*WHITE)
    if line1 and line2:
        pdf.set_xy(m + pad - 2 * k, m + 1.6 * k)
        _fit(pdf, line1, "pa", "B", head_w, 11.5 * k, 6, max_lines=1)
        pdf.cell(head_w, 8 * k, line1)
        pdf.set_xy(m + pad - 2 * k, m + 9.2 * k)
        _fit(pdf, line2, "en", "", head_w, 9 * k, 5, max_lines=1)
        pdf.cell(head_w, 6 * k, line2)
    elif line1 or line2:
        only = line1 or line2
        lang = "pa" if line1 else "en"
        pdf.set_xy(m + pad - 2 * k, m)
        _fit(pdf, only, lang, "B", head_w, 12 * k, 6, max_lines=1)
        pdf.cell(head_w, band, only)

    # QR block on the right
    top = m + band + pad
    bottom = H - m - pad
    cap_h = 15 * k
    qr = min(bottom - top - cap_h, 0.43 * W)
    qx = W - m - pad - qr
    qy = top + (bottom - top - cap_h - qr) / 2
    if url:
        draw_qr(pdf, url, qx, qy, qr)
    pdf.set_text_color(*GREEN)
    pdf.set_xy(qx - 4 * k, qy + qr + 0.5 * k)
    _fit(pdf, LABELS["scan_pa"], "pa", "B", qr + 8 * k, 11 * k, 6, max_lines=1)
    pdf.cell(qr + 8 * k, 7.5 * k, LABELS["scan_pa"], align="C")
    pdf.set_xy(qx - 4 * k, qy + qr + 7.8 * k)
    pdf.set_text_color(*MUTED)
    _fit(pdf, LABELS["scan_en"], "en", "", qr + 8 * k, 9 * k, 5, max_lines=1)
    pdf.cell(qr + 8 * k, 5.5 * k, LABELS["scan_en"], align="C")

    # Names on the left, vertically centred
    lx = m + pad
    col_w = qx - lx - 6 * k
    blocks = []  # (lang, style, pt, line_h, text, colour, gap_after)
    if name_pa:
        pt, _ = _fit(pdf, name_pa, "pa", "B", col_w, 46 * k, 16 * k)
        blocks.append(("pa", "B", pt, _line_h("pa", pt, 1.35), name_pa, GREEN, 1.5 * k))
    if name_en:
        pt, _ = _fit(pdf, name_en, "en", "B", col_w, (28 if name_pa else 40) * k, 12 * k)
        blocks.append(("en", "B", pt, _line_h("en", pt, 1.2), name_en, INK, 2 * k))
    if sci:
        pt, _ = _fit(pdf, sci, "en", "I", col_w, 17 * k, 9 * k)
        blocks.append(("en", "I", pt, _line_h("en", pt, 1.3), sci, MUTED, 0))
    meta = " · ".join(p for p in (family, *(ptype or ())) if p)
    rule_gap = 6 * k if meta else 0
    if meta:
        pt, _ = _fit(pdf, meta, "en", "", col_w, 12 * k, 7 * k)
        blocks.append(("en", "", pt, _line_h("en", pt, 1.35), meta, MUTED, 0))

    heights = []
    for lang, style, pt, lh, text, _, gap in blocks:
        _set_font(pdf, lang, pt, style)
        heights.append(_count_lines(pdf, text, col_w, lh) * lh + gap)
    total = sum(heights) + rule_gap
    y = top + max(0, (bottom - top - total) / 2)
    for i, (lang, style, pt, lh, text, colour, gap) in enumerate(blocks):
        is_meta = meta and i == len(blocks) - 1
        if is_meta:
            pdf.set_draw_color(*LEAF)
            pdf.set_line_width(1.2 * k)
            yy = y + rule_gap / 2
            pdf.line(lx, yy, lx + 26 * k, yy)
            y += rule_gap
        _set_font(pdf, lang, pt, style)
        pdf.set_text_color(*colour)
        pdf.set_xy(lx, y)
        pdf.multi_cell(col_w, lh, text, new_x="LMARGIN", new_y="NEXT", align="L")
        y += heights[i]


def build_signboards_pdf(items: list[dict], settings: dict, size: str = "A5") -> bytes:
    W, H = SIGN_SIZES.get(size, SIGN_SIZES["A5"])
    pdf = _Doc(orientation="P", unit="mm", format=(W, H))
    pdf.set_auto_page_break(False)
    pdf.set_margins(0, 0, 0)
    pdf.set_title("Nursery signboards" if len(items) > 1 else
                  (_clean(items[0].get("name_en")) or "Signboard"))
    for item in items:
        _signboard_page(pdf, item, settings, W, H)
    return bytes(pdf.output())

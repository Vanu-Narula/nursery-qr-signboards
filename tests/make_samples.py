"""Render sample PDFs locally (no Google account needed).

    python tests/make_samples.py            -> writes samples/ next to this repo

Uses a generated placeholder image instead of a real photo.
"""
import io
import sys
import time
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from nursery.pdfs import TEMPLATES, build_info_pdf, build_signboards_pdf  # noqa: E402

OUT = ROOT / "samples"
OUT.mkdir(exist_ok=True)

SETTINGS = {
    "org_en": "Punjab Forest Department",
    "org_pa": "ਪੰਜਾਬ ਜੰਗਲਾਤ ਵਿਭਾਗ",
    "nursery_en": "Forest Nursery",
    "nursery_pa": "ਜੰਗਲਾਤ ਨਰਸਰੀ",
}

NEEM = {
    "number": 17,
    "name_en": "Neem",
    "name_pa": "ਨਿੰਮ",
    "scientific": "Azadirachta indica",
    "family": "Meliaceae",
    "type": "tree",
    "uses": ["herbal", "timber"],
    "desc_pa": (
        "ਨਿੰਮ ਇੱਕ ਤੇਜ਼ੀ ਨਾਲ ਵਧਣ ਵਾਲਾ ਸਦਾਬਹਾਰ ਰੁੱਖ ਹੈ ਜੋ ਗਰਮੀ ਅਤੇ ਸੋਕਾ ਚੰਗੀ ਤਰ੍ਹਾਂ ਸਹਿ ਲੈਂਦਾ ਹੈ।\n"
        "- ਇਸ ਦੀ ਛਾਂ ਸੰਘਣੀ ਹੁੰਦੀ ਹੈ ਅਤੇ ਇਹ ਸੜਕਾਂ ਦੇ ਕਿਨਾਰੇ ਲਗਾਉਣ ਲਈ ਵਧੀਆ ਹੈ।\n"
        "- ਪੱਤੇ, ਸੱਕ ਅਤੇ ਬੀਜ ਰਵਾਇਤੀ ਤੌਰ 'ਤੇ ਦਵਾਈਆਂ ਅਤੇ ਕੀਟਨਾਸ਼ਕਾਂ ਵਿੱਚ ਵਰਤੇ ਜਾਂਦੇ ਹਨ।\n"
        "- ਫੁੱਲ ਮਾਰਚ ਤੋਂ ਮਈ ਤੱਕ ਆਉਂਦੇ ਹਨ।"
    ),
    "desc_en": (
        "Neem is a fast-growing evergreen tree that tolerates heat and drought well.\n"
        "- Gives dense shade and is well suited to roadside planting.\n"
        "- Leaves, bark and seeds are traditionally used in medicines and natural pesticides.\n"
        "- Flowers from March to May."
    ),
}

MORE = [
    {"number": 18, "name_en": "Indian Rosewood (Shisham)", "name_pa": "ਟਾਹਲੀ",
     "scientific": "Dalbergia sissoo", "family": "Fabaceae", "type": "tree"},
    {"number": 19, "name_en": "Sacred Fig", "name_pa": "ਪਿੱਪਲ",
     "scientific": "Ficus religiosa", "family": "Moraceae", "type": "tree"},
    {"number": 120, "name_en": "Bougainvillea", "name_pa": "ਬੋਗਨਵਿਲੀਆ (ਕਾਗਜ਼ੀ ਫੁੱਲ)",
     "scientific": "Bougainvillea glabra", "family": "Nyctaginaceae", "type": "climber"},
]


def fake_photo() -> bytes:
    im = Image.new("RGB", (1600, 1200), (196, 222, 186))
    d = ImageDraw.Draw(im)
    for i in range(0, 1200, 6):
        d.line([(0, i), (1600, i)], fill=(150 + i // 20, 200 - i // 30, 140))
    d.rectangle([760, 560, 840, 1200], fill=(105, 78, 52))
    for cx, cy, rr in [(800, 420, 330), (560, 560, 220), (1040, 560, 220), (800, 250, 220)]:
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=(46, 112, 58))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=85)
    return buf.getvalue()


if __name__ == "__main__":
    url = "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456/view"
    t = time.time()
    (OUT / "sample-plant-info.pdf").write_bytes(build_info_pdf(NEEM, SETTINGS, fake_photo()))
    print("info sheet", round(time.time() - t, 2), "s")
    items = [dict(NEEM, url=url)] + [dict(p, url=url) for p in MORE]
    for size in ("A5", "A4", "A6"):
        t = time.time()
        (OUT / f"sample-signboards-{size}.pdf").write_bytes(build_signboards_pdf(items, SETTINGS, size))
        print("signboards", size, round(time.time() - t, 2), "s")
    for tpl in TEMPLATES:
        (OUT / f"sample-design-{tpl}.pdf").write_bytes(build_signboards_pdf(items[:2], SETTINGS, "A5", tpl))
    print("designs:", ", ".join(TEMPLATES))
    t = time.time()
    big = build_signboards_pdf([dict(MORE[i % 3], number=i, url=url) for i in range(200)], SETTINGS, "A5", "herbarium")
    print("200 signboards (herbarium):", round(time.time() - t, 2), "s,", round(len(big) / 1e6, 2), "MB")

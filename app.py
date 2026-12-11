"""Nursery QR Signboards for the Punjab Forest Department: backend (FastAPI on Vercel).

The browser does the Google Drive work with the admin's own Google sign-in.
This server only turns plant details into PDFs:

    GET  /api/config       -> Google client ID for the sign-in button
    POST /api/plant-pdf    -> the plant information PDF (A4)
    POST /api/signboards   -> one or many printable signboards with QR codes

Every POST must carry the admin's Google access token
(`Authorization: Bearer ...`). The token is checked with Google and must have
been issued to this app's OAuth client, so only people allowed to sign in to
the app can use it. Set ALLOWED_EMAILS to narrow that further.

Environment variables
    GOOGLE_CLIENT_ID   required  OAuth "Web application" client ID
    ALLOWED_EMAILS     optional  comma-separated Google accounts allowed to use the app
    DISABLE_API_AUTH   optional  "1" only for local testing without Google
"""
from __future__ import annotations

import base64
import binascii
import io
import json
import logging
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Literal, Optional

import segno
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse, Response
from pydantic import BaseModel, Field, field_validator

from nursery.pdfs import SIGN_SIZES, TEMPLATES, build_info_pdf, build_signboards_pdf

app = FastAPI(title="Nursery QR Signboards", docs_url=None, redoc_url=None, openapi_url=None)

# fontTools logs every font-subsetting step at INFO; keep Vercel's logs readable.
logging.getLogger("fontTools").setLevel(logging.WARNING)

MAX_PHOTO_BYTES = 3_200_000  # Vercel caps request bodies at 4.5 MB; base64 adds ~33%


# --------------------------------------------------------------------------- #
# Request models
# --------------------------------------------------------------------------- #
class Settings(BaseModel):
    org_en: str = Field("Punjab Forest Department", max_length=90)
    org_pa: str = Field("ਪੰਜਾਬ ਜੰਗਲਾਤ ਵਿਭਾਗ", max_length=90)
    nursery_en: str = Field("Forest Nursery", max_length=90)
    nursery_pa: str = Field("ਜੰਗਲਾਤ ਨਰਸਰੀ", max_length=90)


class Plant(BaseModel):
    number: Optional[int] = Field(None, ge=0, le=99999)
    name_en: str = Field(..., min_length=1, max_length=120)
    name_pa: str = Field("", max_length=120)
    scientific: str = Field("", max_length=120)
    family: str = Field("", max_length=80)
    type: str = Field("", max_length=20)
    uses: list[Literal["herbal", "ornamental", "timber"]] = Field(default_factory=list, max_length=3)
    photo_credit: str = Field("", max_length=300)
    desc_en: str = Field("", max_length=8000)
    desc_pa: str = Field("", max_length=8000)

    @field_validator("name_en")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("English name is required")
        return v


class PlantPdfRequest(BaseModel):
    plant: Plant
    settings: Settings = Settings()
    photo: Optional[str] = Field(None, description="JPEG/PNG as a data URL or plain base64")


class SignItem(Plant):
    url: str = Field(..., min_length=10, max_length=400)

    @field_validator("url")
    @classmethod
    def _https(cls, v: str) -> str:
        if not v.startswith("https://"):
            raise ValueError("QR link must start with https://")
        return v


class ClientLog(BaseModel):
    where: str = Field("", max_length=120)
    message: str = Field("", max_length=1000)
    status: Optional[int] = None
    detail: str = Field("", max_length=2000)
    ua: str = Field("", max_length=300)
    online: Optional[bool] = None
    visible: str = Field("", max_length=20)
    plant: str = Field("", max_length=80)
    count: Optional[int] = None


class SignboardRequest(BaseModel):
    plants: list[SignItem] = Field(..., min_length=1, max_length=500)
    settings: Settings = Settings()
    size: Literal["A4", "A5", "A6"] = "A5"
    template: Literal["classic", "sarson", "herbarium", "minimal", "leaf",
                      "forest", "bigqr", "phulkari", "wood", "slate"] = "classic"


# --------------------------------------------------------------------------- #
# Sign-in check
# --------------------------------------------------------------------------- #
_token_cache: dict[str, tuple[float, str]] = {}


def require_admin(request: Request) -> str:
    if os.environ.get("DISABLE_API_AUTH") == "1":
        return "local-test"
    client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    if not client_id:
        raise HTTPException(500, "GOOGLE_CLIENT_ID is not set on the server (Vercel > Settings > Environment Variables).")

    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        raise HTTPException(401, "Please sign in with Google first.")
    token = header[7:].strip()

    now = time.time()
    cached = _token_cache.get(token)
    if cached and cached[0] > now:
        return cached[1]

    data = urllib.parse.urlencode({"access_token": token}).encode()
    try:
        with urllib.request.urlopen("https://oauth2.googleapis.com/tokeninfo", data=data, timeout=8) as r:
            info = json.load(r)
    except urllib.error.HTTPError:
        raise HTTPException(401, "Your Google sign-in has expired. Please sign in again.")
    except Exception:
        raise HTTPException(502, "Could not check the Google sign-in just now. Please try again.")

    if client_id not in (info.get("aud"), info.get("azp")):
        raise HTTPException(401, "This sign-in was not made through this app.")
    email = (info.get("email") or "").lower()
    allowed = [e.strip().lower() for e in os.environ.get("ALLOWED_EMAILS", "").split(",") if e.strip()]
    if allowed and email not in allowed:
        raise HTTPException(403, f"{email or 'This account'} is not allowed to use this app.")

    if len(_token_cache) > 500:
        _token_cache.clear()
    try:
        ttl = min(300, int(info.get("expires_in", 300)))
    except (TypeError, ValueError):
        ttl = 300
    _token_cache[token] = (now + ttl, email)
    return email


def _decode_photo(value: str) -> bytes:
    if value.startswith("data:"):
        value = value.split(",", 1)[-1]
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(400, "The photo could not be read. Please take it again.")
    if len(raw) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "The photo is too large. Please use a smaller photo.")
    return raw


def _pdf(content: bytes) -> Response:
    return Response(content, media_type="application/pdf", headers={"Cache-Control": "no-store"})


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #
@app.get("/api/config")
def config() -> dict:
    return {
        "googleClientId": os.environ.get("GOOGLE_CLIENT_ID", "").strip(),
        "signSizes": list(SIGN_SIZES),
        "templates": {k: {"en": v[0], "pa": v[1], "theme": v[2]} for k, v in TEMPLATES.items()},
    }


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}


@app.post("/api/plant-pdf")
def plant_pdf(req: PlantPdfRequest, _user: str = Depends(require_admin)) -> Response:
    photo = _decode_photo(req.photo) if req.photo else None
    try:
        content = build_info_pdf(req.plant.model_dump(), req.settings.model_dump(), photo)
    except OSError:
        raise HTTPException(400, "The photo could not be opened. Please use a JPEG or PNG photo.")
    return _pdf(content)


@app.post("/api/signboards")
def signboards(req: SignboardRequest, _user: str = Depends(require_admin)) -> Response:
    items = [p.model_dump() for p in req.plants]
    return _pdf(build_signboards_pdf(items, req.settings.model_dump(), req.size, req.template))


@app.post("/api/client-log", status_code=204)
def client_log(entry: ClientLog, user: str = Depends(require_admin)) -> Response:
    """Errors from the admin app on the phone, written to the server log (Vercel > Logs)."""
    record = {"event": "app-error", "user": user, **entry.model_dump(exclude_none=True)}
    print(json.dumps(record, ensure_ascii=False), file=sys.stderr, flush=True)
    return Response(status_code=204)


@app.get("/api/qr.svg")
def qr_svg(u: str) -> Response:
    """QR code (SVG) for a plant's Drive link, shown in the app so it can be scanned on screen."""
    if not u.startswith("https://drive.google.com/") or len(u) > 300:
        raise HTTPException(400, "Only Google Drive links can be turned into QR codes here.")
    qr = segno.make(u, error="q", micro=False)
    buf = io.BytesIO()
    qr.save(buf, kind="svg", scale=1, border=4, dark="#16231b", light="#ffffff",
            xmldecl=False, omitsize=True)
    return Response(buf.getvalue(), media_type="image/svg+xml",
                    headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.get("/", include_in_schema=False)
def home() -> RedirectResponse:
    # On Vercel, public/index.html is normally served before this runs.
    return RedirectResponse("/index.html", status_code=307)

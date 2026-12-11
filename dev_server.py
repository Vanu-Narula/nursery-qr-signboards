"""Local preview: serves the API and the public/ folder together.

    pip install -r requirements.txt uvicorn
    GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com uvicorn dev_server:app --port 8000

Then open http://localhost:8000 (add that address to the OAuth client's
"Authorized JavaScript origins" first). Vercel does not use this file.
"""
from fastapi.staticfiles import StaticFiles

from app import app

app.mount("/", StaticFiles(directory="public", html=True), name="public")

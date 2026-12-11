# Nursery QR Signboards

A small web app for **Punjab Forest Department** nurseries. For each plant species you:

1. take a photo on your phone and type the Punjabi and English names and a description;
2. the app makes a **plant information PDF** (Punjabi + English, with the photo),
   saves it in **your Google Drive** and makes it viewable by anyone with the link;
3. the app makes a **printable signboard** (A4, A5 or A6, in one of ten designs) with the
   plant's names and a **QR code** that opens that PDF.

Visitors scan the QR code with any phone camera and the PDF opens. No app or login is needed.

When you edit a plant later, the PDF is replaced **in the same Drive file**, so the
link and the printed QR code keep working.

---

## How it is built

| Part | What it does | Where it runs |
|---|---|---|
| `public/` | The admin web page: Google sign-in, camera, form, plant list | Vercel CDN (static) |
| `app.py` + `nursery/pdfs.py` | Turns plant details into PDFs (FastAPI + fpdf2 + HarfBuzz for Gurmukhi) | Vercel Function (Python) |
| Google Drive | Stores PDFs, signboards, photos and the plant list | Your Google account |

For working without signal, `public/sw.js` (a service worker) keeps the page's own files on the
phone. The app keeps a copy of the plant list (localStorage), small photos (Cache Storage) and
plants saved without signal (IndexedDB, the "outbox"), and uploads the outbox when signal returns.

The browser talks to Google Drive directly using your sign-in, with the
`drive.file` permission, which means **the app can only see files it created**, not the
rest of your Drive. The server stores nothing.

Files in Drive:

```
Nursery QR Signboards/
  nursery-catalog.json            the plant list and settings (don't edit by hand)
  Plant PDFs (public via QR)/     Neem - ਨਿੰਮ.pdf   ← the QR codes open these
  Signboards (for printing)/      Neem - ਨਿੰਮ - signboard.pdf
  Photos/                         Neem - ਨਿੰਮ.jpg
```

---

## One-time setup (about 20 minutes)

### 1. Put the code on GitHub and deploy it on Vercel

1. Create a GitHub repository (private is fine) and push this folder to it.
2. On [vercel.com/new](https://vercel.com/new), import the repository. Vercel detects
   FastAPI by itself; keep the default settings and click **Deploy**.
3. Note your site address, for example `https://nursery-qr-signboards.vercel.app`.
   Until step 3 below is done, the site shows "Almost ready".

### 2. Create the Google sign-in (OAuth client)

In [Google Cloud Console](https://console.cloud.google.com/), signed in with the Google
account whose Drive should hold the files:

1. **Create a project**, for example "Nursery QR".
2. **APIs & Services → Library →** search **Google Drive API → Enable**.
3. **Google Auth Platform** (also shown as "OAuth consent screen") → **Get started**:
   - App name: `Nursery QR Signboards`; support email: your email.
   - Audience: **External**.
   - Contact email: your email → **Create**.
4. **Data Access → Add or remove scopes**: tick
   `.../auth/drive.file` and `.../auth/userinfo.email` → **Update → Save**.
5. **Audience → Test users → Add users**: add your Gmail address and the address of every
   staff member who will use the app.
6. **Clients → Create client**:
   - Application type: **Web application**.
   - Authorized JavaScript origins: your Vercel address from step 1
     (e.g. `https://nursery-qr-signboards.vercel.app`). Add `http://localhost:8000` too if
     you want to test on your computer.
   - No redirect URI is needed → **Create**, and copy the **Client ID**
     (it ends in `.apps.googleusercontent.com`).

> While the app is in "Testing" mode only the test users can sign in, which is what you
> want. Google asks test users to approve access again about once a week; that is normal.
> The screen will say "Google hasn't verified this app". Tap **Continue**, because
> it is your own app.

### 3. Tell Vercel the Client ID

Vercel → your project → **Settings → Environment Variables**:

| Name | Value |
|---|---|
| `GOOGLE_CLIENT_ID` | the Client ID from step 2 |
| `ALLOWED_EMAILS` | *(optional)* comma-separated Google accounts allowed to use the app |

Then **Deployments → ⋯ → Redeploy**. Open the site, tap **Sign in with Google**, and
allow access to Google Drive.

---

## Daily use

1. Open the site on your phone. **Add to Home screen** makes it open like an app.
2. Tap **Add plant** (the yellow button), then **Take photo**, and fill in the names
   (Punjabi keyboard: Gboard → Languages → Punjabi) and the descriptions. The signboard
   preview updates as you type. Start a line with `-` to make a bullet point in the PDF.
   Tick **Used as** (Herbal, Ornamental, Timber; as many as apply): they show as coloured tags on
   the signboard and in the PDF, and the plant list can be filtered by them.
   To try the app quickly, tap **Try it with an example plant: Areca palm**.
   **Writing the descriptions with AI (free):** type the plant's name, then tap **Ask ChatGPT**
   or **Ask Claude**. Your own ChatGPT or Claude opens in a new tab with a question about the
   plant already typed in (it is also copied, in case the box is empty). When the answer is
   ready, copy it, come back, paste it in the box and tap **Fill the descriptions**: the
   Punjabi and English parts go into their boxes. Read them before saving; AI can get facts
   wrong. Free ChatGPT and Claude accounts work, and no AI account or key is connected to the
   app, so nothing is paid for.
3. **Save and make PDF**. After a few seconds the plant's card opens with its QR code:
   scan it with another phone to see exactly what visitors will see. From the card you can
   open the PDF, download the signboard, share the link or edit the plant.
4. The **plant register** shows every plant as a tag with its photo. Search by name, filter by
   type, and sort by newest, oldest or A to Z. Tap a tag to open its card. Plants are not
   numbered, so deleting one never leaves a gap.
5. **Deleting:** open a plant's card and tap **Delete this plant**, or tap **Select** on the
   register, tick several plants and tap **Delete**. You always get a confirmation first. The
   plant's PDF, signboard and photo go to Google Drive trash (restorable for 30 days); a printed
   QR code for a deleted plant stops working.
6. **Print signboards** gives one PDF with every board (or only those matching your search or
   filter, or the ones you selected), one board per page at actual size, for the print shop.
7. **Settings** (tap the round initial at the top right) sets the department and nursery names
   printed on every page, the **signboard design** and the board size. There are ten designs in
   two groups, each shown with a real plant: **light boards** (Classic green, Sarson yellow,
   Herbarium label, Simple white, Leaf) and **dark boards** (Deep forest, Big QR, Phulkari,
   Wooden board, Slate). After choosing a new design or size, the register shows **Update them**, which
   remakes only the signboards (quick, no photos involved). After changing the names,
   **Rebuild all files** updates every PDF and board. Links and QR codes stay the same either
   way, so boards already printed keep working. **Clean up leftover files** moves files
   from interrupted saves (not used by any plant) to Drive trash.
8. **Export list** downloads a spreadsheet (CSV) of all plants with their descriptions and links.
   **Settings → Add plants from a spreadsheet** does the reverse: choose a CSV with the same
   columns (English name is the only required one) and every new plant gets its PDF, QR link and
   signboard. Plants already in the register (same scientific name) are skipped, so the same file
   can be chosen again to finish an interrupted import. The *Photo link* column can be a Wikipedia
   article (its main photo is used), a Wikimedia Commons file page, or a direct image link; for
   Wikipedia and Commons the photographer and licence are looked up and printed under the photo.
   Taking your own photo of a plant later replaces the downloaded one and its credit.
9. The phone's back button closes the plant card or the form, like in any app.
10. **Staying signed in:** Google's sign-in lasts one hour at a time (Google sets this; apps can't
    change it). The app remembers the sign-in on the phone, so reloading the page or reopening the
    app within that hour doesn't ask again. While you are working, the app renews the sign-in on
    your next tap once it has under 10 minutes left (a Google window may flash for a moment). After
    a longer break, one tap on **Sign in with Google** brings you back. Whatever you were typing
    in the plant form, including the photo, is kept until you save or discard it, even if the page
    reloads. **Sign out** removes all of this from the phone.
11. **Working without signal (in the nursery):** open the app once with internet on the phone you
    take to the nursery. After that it opens without signal and shows the plant list with photos.
    - **Add or edit plants as usual.** The button reads **Save on this phone**. The plant appears
      in the list marked **Waiting to upload**, and stays there even if the phone restarts.
    - **When the phone has signal again**, the app uploads them by itself: photo, PDF, QR link,
      signboard. If the Google sign-in has run out meanwhile, tap **Upload now** on the bar above
      the list. If the signal drops in the middle of a save, the plant is kept on the phone; tap
      **Try again** when the signal is back. Nothing gets saved twice.
    - **Needs signal:** printing signboards, downloading a signboard, deleting a plant that is
      already uploaded, settings, spreadsheet import and cleaning up Drive. The app says so if you
      try. A plant that is still waiting can be deleted without signal.
    - Keep the app open (or reopen it) after reaching signal, so it can upload. Waiting plants are
      not lost if you sign out; they upload the next time the same account signs in.

### Printing tips for outdoor boards

- A5 boards with an ~88 mm QR code scan comfortably from about 1 m away.
- Print on sunboard or ACP with UV lamination. A matte finish avoids glare that can stop scanning.
- Scan a printed sample with two or three different phones before printing all 200.

### Things to know

- **Don't delete or move files out of the Drive folder by hand.** If a plant PDF is
  deleted, its printed QR code stops working. (If it is only in Drive trash, saving the
  plant again restores it.)
- Deleting a plant in the app moves its files to Drive trash (recoverable for 30 days).
- If you sign in with an **office Google Workspace account**, its administrator may block
  "anyone with the link" sharing. The app tells you if that happens; a regular Gmail
  account avoids it.
- Vercel's free (Hobby) plan is enough for this. Photos are resized on the phone, so each save
  sends well under Vercel's 4.5 MB request limit.

---

## Changing the wording on the PDFs

Labels such as "ਹੋਰ ਜਾਣਕਾਰੀ ਲਈ ਸਕੈਨ ਕਰੋ / Scan for more information" and the plant
types are in `nursery/pdfs.py` (`LABELS` and `PLANT_TYPES`). Edit them, push to GitHub,
and Vercel redeploys automatically. Then use **Settings → Rebuild all**.

Colours are at the top of the same file. Each signboard design is a `_tpl_<name>` function
in the same file (`TEMPLATES` lists them); the app's preview of each design is the matching
`.tpl-<name>` block in `public/style.css`. `samples/sample-design-*.pdf` shows every design.

---

## Run it on your computer (optional)

```bash
python -m venv .venv
.venv\Scripts\activate            # Windows  (macOS/Linux: source .venv/bin/activate)
pip install -r requirements.txt uvicorn

# make sample PDFs without Google (written to samples/)
python tests/make_samples.py

# run the full app (add http://localhost:8000 to the OAuth client's JavaScript origins)
set GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com      # PowerShell: $env:GOOGLE_CLIENT_ID="..."
uvicorn dev_server:app --port 8000
```

## API (used by the web page)

All `POST` requests need `Authorization: Bearer <Google access token>` from the app's sign-in.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/config` | | `{ googleClientId, signSizes, templates }` |
| POST | `/api/plant-pdf` | `{ plant, settings, photo }` (photo = JPEG data URL) | A4 PDF |
| POST | `/api/signboards` | `{ plants: [{...plant, url}], settings, size: "A4"\|"A5"\|"A6", template: "classic"\|"forest"\|"sarson"\|"herbarium"\|"bigqr" }` | PDF, one board per page |

## Credits

Fonts: Noto Sans, Noto Sans Gurmukhi, Noto Serif and Noto Serif Gurmukhi, SIL Open Font License (`nursery/fonts/OFL.txt`).

# My Audiobook

Turn a book, article or document into a real-sounding audiobook. Pick who reads it, or make it a **full-cast drama** where every character has their own voice, with emotion, pacing and pauses.

- **Input:** PDF, EPUB, DOCX, TXT, HTML, a link to a web article, or pasted text
- **Three styles:**
  - 📖 **Classic narrator**: one voice, natural pauses between paragraphs and chapters.
  - 🎭 **Performed reading**: one narrator who acts out every character, like a professional audiobook.
  - 🎬 **Full-cast drama**: an AI director (Claude or OpenAI) reads the book, works out who says each line and how they feel, and gives every character a different voice. You can change any voice before recording.
- **8 narrator personas** (Grace, Arthur, Maya, Marcus, Thandi, Ollie, Eleanor, Sam), each with a ▶ sample
- **Voice services:** Google Gemini (default, 30 voices), OpenAI (13 voices, no daily limit, retired by OpenAI on 6 Jan 2027) or ElevenLabs (most human-sounding). You can add more later in `server/src/tts/`.
- **Output:** one MP3 per chapter plus one full-book MP3 with chapter markers, evened out to audiobook loudness.

---

## 1. First-time setup (Windows)

You need **Node.js 20 or newer** ([download the LTS version](https://nodejs.org/en/download)) and **VS Code**.

1. Unzip `my-audiobook-v1.0.x.zip` somewhere easy, e.g. `Documents\my-audiobook`.
2. Double-click **`Setup_My_Audiobook.bat`**.
   It installs everything, opens `server\.env` in Notepad for your keys, then starts the app.
3. Your browser opens **http://localhost:5180**.

Next time, just double-click **`Start_My_Audiobook.bat`**.

### Doing it by hand in the VS Code terminal (PowerShell)

```powershell
cd $HOME\Documents\my-audiobook\server
npm install
Copy-Item .env.example .env
code .env          # paste your keys, save
npm run dev        # leave this running
```

Open a **second** terminal (the ➕ in the terminal panel):

```powershell
cd $HOME\Documents\my-audiobook\client
npm install
npm run dev        # opens http://localhost:5180
```

## 2. Your API keys (in `server\.env`)

| Key | What it does | Where to get it |
|---|---|---|
| `GEMINI_API_KEY` | Google's voices. **Start with this one.** | https://aistudio.google.com/apikey |
| `ELEVENLABS_API_KEY` | ElevenLabs voices, the most human, costs more | https://elevenlabs.io/app/settings/api-keys |
| `OPENAI_API_KEY` | OpenAI as the "director", and OpenAI voices too | https://platform.openai.com/api-keys |
| `ANTHROPIC_API_KEY` | Claude as the "director" (use this **or** OpenAI) | https://platform.claude.com/settings/keys |

You need at least one voice key. The director is optional: with both keys, `DIRECTOR_PROVIDER` picks which one (`auto` tries Claude first). The OpenAI director uses `gpt-6.1-terra` by default; set `OPENAI_DIRECTOR_MODEL=gpt-6-luna` for a cheaper one. Without any director key, Classic narrator works fully and the other two styles use a simpler built-in guesser to find who's talking.

After changing `.env`, restart the app: close the SERVER and CLIENT windows and run `Start_My_Audiobook.bat`. (If you are editing the server code, `npm run watch` in the server folder restarts it on every save.)

## 3. Making an audiobook

1. **+ New audiobook**, then drop in a file, paste a link or paste text.
2. Choose the **style**, the **narrator** (press ▶ to hear each one) and the **chapters**.
3. Leave **Quick sample first** on for your first try. It makes about 2 minutes so you can hear it before paying for a whole book.
4. In Full-cast mode, you'll **meet your cast** first: change any character's voice and press ▶ to hear it, then **Start recording**.
5. Listen in the app or download the chapters and the full book.

If anything stops halfway (the internet drops, the server restarts), open the book and press **Resume**. Finished chapters are kept.

**About cost:** you pay the voice service (and Claude, if used) for every character read. A full novel is a lot of text, so try a sample and a single chapter first, and check the prices on each service's website.

## 3b. Video voiceover (narrating a video)

Click **🎬 Video voiceover** in the sidebar. This page is separate from your audiobooks.

1. Paste your script (or **Open a .txt file**). Start each part with a heading like `Part 3 | 0:26`: the part number and the time in the video where that part should start.
2. The table shows each part's slot and a rough spoken length; orange means it's probably too long.
3. Pick the voice and narrator, type the video length (e.g. `8:42`) and press **Record**.
4. You get one MP3 per part (no "Part 3" read out, no silence at the start) and **one full track already lined up with the video**. In Canva, put the full track at 0:00 and mute the video.
5. A part too long for its slot is sped up a little (up to 12%). If it still runs over, the row turns orange: press **Edit**, shorten it and press **Save & record again**.

## 4. Updating to a new version

When Claude gives you a new `my-audiobook-v….zip`:

1. Save it to your **Downloads** folder (don't unzip it).
2. Double-click **`Update_My_Audiobook.bat`** in your my-audiobook folder.
3. Pick the number of the update (just Enter = newest).

The updater backs up every file it replaces into `backups\<date>`, stops the app (ports 8790 and 5180), copies the new files in, runs `npm install` only if the package list changed, and restarts the SERVER and CLIENT windows. It never touches your keys (`server\.env`), your books (`server\data`) or your Firebase project setting (`.firebaserc`).

## 5. Putting it online with Firebase

The website goes on **Firebase Hosting**; the server goes on **Cloud Run** (Firebase's server side, which can run long recordings); books and audio go in a **Cloud Storage** bucket.

One-time preparation:

1. Create a project at https://console.firebase.google.com and switch it to the **Blaze (pay as you go)** plan. Cloud Run needs it; small use usually stays inside the free allowance, but set a budget alert in Google Cloud to be safe.
2. Install the **Google Cloud CLI**: https://cloud.google.com/sdk/docs/install (restart VS Code afterwards).

Then double-click **`Deploy_To_Firebase.bat`**. It will:

- install the Firebase CLI if needed and sign you in,
- ask for your project ID (saved in `.firebaserc`),
- make you choose an **app password** (so strangers can't spend your credits),
- create the storage bucket, upload the server to Cloud Run, build the website and publish it.

Your app is then at `https://<your-project-id>.web.app`. Run the same file again after each update to publish the new version.

Good to know: online, keep the page open while a book records. Cloud Run can pause the server when nobody is using it; if that happens, press **Resume**.

The same steps in PowerShell, if you'd rather type them (run from the my-audiobook folder):

```powershell
npm install -g firebase-tools
firebase login
gcloud auth login
gcloud config set project YOUR-PROJECT-ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com storage.googleapis.com
gcloud storage buckets create gs://YOUR-PROJECT-ID-audiobooks --location=us-central1
# put your keys, APP_PASSWORD and STORAGE_BUCKET=YOUR-PROJECT-ID-audiobooks in a file env.yaml (KEY: "value" per line)
gcloud run deploy my-audiobook-api --source server --region us-central1 --allow-unauthenticated --env-vars-file env.yaml --memory 2Gi --cpu 2 --timeout 3600 --no-cpu-throttling --max-instances 1
cd client; npm run build; cd ..
firebase deploy --only hosting --project YOUR-PROJECT-ID
```

## 6. Troubleshooting

- **"Cannot reach the server"**: the SERVER window isn't running or showed an error. Run `Start_My_Audiobook.bat`.
- **"No voice service is set up"**: add a key to `server\.env` and save.
- **A PDF says "no readable text"**: it's a scanned image. Use an EPUB, DOCX or a text PDF.
- **Port already in use**: `Start_My_Audiobook.bat` frees ports 8790 and 5180 before starting.
- **Running scripts is disabled**: use the `.bat` files, they already allow the script for that one run.

## 7. For coding in VS Code

```
my-audiobook/
  client/                 React website (Vite), port 5180
    src/App.jsx           all the screens
    src/styles.css
  server/                 Node.js + Express API, port 8790
    src/index.js          the API routes
    src/parsers/          reads PDF, EPUB, DOCX, TXT, HTML, links
    src/script/           Claude "director" + built-in guesser
    src/tts/              voice services (gemini.js, elevenlabs.js) and narrator personas
    src/audio.js          joins clips with pauses, makes MP3s (ffmpeg)
    src/jobs.js           the work queue: script > cast > record
    src/storage/          saves to server/data, or a bucket online
  firebase.json           Firebase Hosting setup (sends /api to Cloud Run)
  *.bat / *.ps1           setup, start, update and deploy helpers
```

To add another voice service, copy `server/src/tts/gemini.js`, make it return 24 kHz mono 16-bit PCM, and add it to `PROVIDERS` in `server/src/tts/index.js`.

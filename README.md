# 🎤 Karaoke Night

A small karaoke app for your local Wi-Fi. One laptop runs the server and plays videos on the big screen. Guests use their phones to search YouTube and add songs to a shared queue.

- **Guests** open `http://<LAPTOP_IP>:8000/` to search for songs and add them to the queue.
- **The host** opens `http://localhost:8000/host`. This page plays the YouTube videos fullscreen and has the queue controls.
- **Optional mics:** plug a **wired mic** into the host laptop (section 15), and/or let the current singer use their **phone's microphone** (section 16). Either way, the voice plays through the host's speakers.

It is built with Python, FastAPI, Jinja2 templates, plain HTML/CSS/JavaScript and Bootstrap served from this folder. It does not use Node.js, npm or any database.

> [!NOTE]
> **Not every YouTube video can be played.** The app plays videos through YouTube's official embedded player, so it can only play videos whose creators allow embedding on other websites. Many official music videos and some karaoke channels turn embedding off, often because of record-label rules. Those videos only play on youtube.com. The app hides or refuses them when it can, and asks guests to pick another version. There are usually plenty of karaoke versions that do work. See [section 13](#13-youtube-autoplay-limitations) for details.

![The host screen during a song: the video with guests' emoji reactions, the singer's name, the QR code and the Up Next queue](docs/screenshots/host-playing.png)

---

## How to use it (quick tour)

This is what a karaoke night looks like once the app is running. To install and start it, follow the setup steps from [section 1](#1-requirements) onwards.

### Step 1: Open the host screen on the TV

Open `http://localhost:8000/host` on the laptop that's connected to the TV or projector. In HTTPS mode, open `https://localhost:8000/host` instead and click **Advanced → Proceed** past the browser warning the first time (see the tip in Step 2). Click **▶ START KARAOKE** once, because browsers only play video with sound after a click. Then press **Fullscreen**.

The **QR code** in the top-right corner is how guests join. Leave it on screen.

![The host screen before starting, with the START KARAOKE button and the QR code](docs/screenshots/host-start.png)

### Step 2: Guests scan the QR code and pick a song

Each guest scans the QR code with their phone camera. They don't need an app or an account.

> [!TIP]
> **Browser warning the first time.** If you started the server in HTTPS mode (needed for the phone mic, [section 16](#16-singing-into-a-phone-microphone-optional)), every browser shows a warning like *"Your connection is not private"* the first time it opens the page. This is expected and safe: the app uses its own certificate, made on your laptop, instead of one from a public authority. Just continue:
> - **Chrome / Android:** tap **Advanced → Proceed to 192.168.x.x (unsafe)**
> - **Safari / iPhone:** tap **Show Details → visit this website → Visit Website**
>
> Each phone only has to do this once. In plain `http://` mode there's no warning.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/guest-home.png" width="240" alt="Guest page with name and search boxes"></td>
    <td align="center" width="33%"><img src="docs/screenshots/guest-favorites.png" width="240" alt="Party favorites list grouped by category"></td>
    <td align="center" width="33%"><img src="docs/screenshots/guest-search.png" width="240" alt="Search results with Add to Queue buttons"></td>
  </tr>
  <tr>
    <td><b>1.</b> Type your name once. The phone remembers it.</td>
    <td><b>2.</b> Not sure what to sing? Open <b>💡 Party favorites</b> and tap a song.</td>
    <td><b>3.</b> Search for a song and tap <b>Add to Queue</b>. The app adds "karaoke" to your search for you.</td>
  </tr>
</table>

Songs play in the order they were added. Every phone and the TV update live.

If a guest picks a video whose creator doesn't allow embedding, the button changes to **Only plays on YouTube** and the song isn't added. They can pick another version from the list.

### Step 3: Get ready, it's your turn

Before each song, the TV counts down with the next singer's name so they have time to grab the mic. The singer's phone shows **🎤 It's your turn!** and an **I'm ready, start now** button that ends the countdown early. The host can also press **▶ Start now**.

<table>
  <tr>
    <td width="68%"><img src="docs/screenshots/host-countdown.png" alt="TV countdown: Get ready, Sarah, 16 seconds"></td>
    <td width="32%" align="center"><img src="docs/screenshots/guest-your-turn.png" width="240" alt="Singer's phone: It's your turn!"></td>
  </tr>
</table>

### Step 4: Sing, cheer and manage the queue

While a song plays, everyone gets a **reaction bar** (👏 🔥 😂 ❤️ 🎉) at the bottom of their phone. Reactions float over the video on the TV with the sender's name, as in the screenshot at the top of this page.

<table>
  <tr>
    <td width="32%" align="center"><img src="docs/screenshots/guest-queue.png" width="240" alt="Guest's queue with a 'You' badge and Remove button"></td>
    <td>
      <b>Guests</b> see their own songs marked <b>You</b>. They can <b>Remove</b> a song that hasn't started yet, or <b>⏭ Skip my song</b> while it plays, for example if they picked the wrong version.<br><br>
      <b>The host</b> can move any song <b>↑ / ↓</b>, remove it with <b>✕</b>, <b>Skip</b> the current song, or <b>Clear Queue</b>. The break between songs (Off to 20 s) is set at the bottom of the Up Next panel.
    </td>
  </tr>
</table>

### Step 5 (optional): Add a microphone and effects

> [!IMPORTANT]
> **For the best experience, use a real speaker with a real mic.** A karaoke speaker, PA or amplifier with its own microphone (wired or wireless) sounds best. The mic plugs straight into the speaker, so your voice comes out instantly with no delay, and the speaker's own echo and volume controls are made for singing. Connect the laptop's audio to the same speaker (an audio cable or HDMI is best; Bluetooth can put the music slightly out of sync with the lyrics). The app then just plays the music and shows the lyrics.
>
> The wired-mic and phone-mic features below are handy when you don't have that equipment. Because the voice goes through the computer, there's always some delay (very little with a wired mic, about 0.1–0.3 s with a phone mic), and feedback is more likely.

Plug a USB or wired mic into the host laptop and turn on **Wired mic** ([section 15](#15-wired-mic-on-the-host-computer-optional)). You can also let the singer use their phone as a mic ([section 16](#16-singing-into-a-phone-microphone-optional)). **🎛 Effects** opens presets (Natural, Karaoke, Hall, Stadium) and echo, reverb, bass and treble controls.

![The Mics & effects panel next to the countdown](docs/screenshots/host-effects.png)

---

## 1. Requirements

- **Python 3.10 or newer.** Check with `python --version` (or `python3 --version`).
- An **internet connection on the host laptop**. YouTube search and playback need it, but the app's own pages load without it.
- A **YouTube Data API v3 key**. It is free, and section 7 shows how to get one.
- Phones and the laptop on the **same Wi-Fi / LAN**.

## 2. Python installation

- **Windows:** install from [python.org](https://www.python.org/downloads/) and tick **"Add Python to PATH"** during setup.
- **macOS:** `brew install python`, or use the python.org installer.
- **Linux:** usually already installed. On Debian/Ubuntu you may also need `sudo apt install python3-venv`.

## 3. Create a virtual environment

From inside this project folder:

```bash
python -m venv .venv
```

Activate it:

```bash
# Windows (Command Prompt / PowerShell)
.venv\Scripts\activate

# Linux / macOS
source .venv/bin/activate
```

## 4. Install dependencies

```bash
pip install -r requirements.txt
```

This installs `fastapi`, `uvicorn[standard]`, `jinja2`, `python-multipart`, `httpx`, `python-dotenv`, `qrcode`, `pillow` and `cryptography`. `cryptography` is only used to create the HTTPS certificate for the phone-mic feature.

The versions are pinned to the ones the app was tested with, on Python 3.10, so a future release of a library can't break your install. To try newer versions, run `pip install -U <package>`. If something breaks, `pip install -r requirements.txt` puts the tested versions back.

## 5. Bootstrap (already included)

Bootstrap 5.3.3 is already in the project, so the app never loads it from a CDN:

```text
static/css/bootstrap.min.css
static/js/bootstrap.bundle.min.js
```

If you ever need to download it again:

1. Download the "Compiled CSS and JS" zip from <https://getbootstrap.com/docs/5.3/getting-started/download/>.
2. Copy `css/bootstrap.min.css` from the zip to `static/css/bootstrap.min.css`.
3. Copy `js/bootstrap.bundle.min.js` from the zip to `static/js/bootstrap.bundle.min.js`.

Or download both files from the command line on Linux/macOS:

```bash
curl -L -o static/css/bootstrap.min.css https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css
curl -L -o static/js/bootstrap.bundle.min.js https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js
```

The CDN is only used for this one-time download. The app itself only ever loads Bootstrap from `/static/`.

## 6. Project layout

```text
karaoke_web/
├── main.py              # FastAPI app: pages, API routes, WebSocket, QR code, LAN IP
├── state.py             # KaraokeState: the in-memory queue (all queue logic lives here)
├── youtube.py           # YouTube Data API search + 10-minute in-memory cache
├── https_cert.py        # creates a self-signed HTTPS certificate (phone mic)
├── songs.json           # "Party favorites" suggestions shown to guests (edit freely)
├── requirements.txt
├── LICENSE              # PolyForm Noncommercial 1.0.0 (personal use, no selling)
├── CONTRIBUTING.md      # rules for pull requests
├── .env.example         # copy to .env and add your key
├── certs/               # created by --https mode (not committed)
├── docs/screenshots/    # images used in this README
├── templates/
│   ├── base.html
│   ├── index.html       # guest page  (/)
│   └── host.html        # host screen (/host)
└── static/
    ├── css/  bootstrap.min.css, app.css
    ├── js/   bootstrap.bundle.min.js, common.js, guest.js, host.js
    └── images/favicon.svg
```

## 7. Get a YouTube Data API v3 key

1. Go to <https://console.cloud.google.com/> and sign in.
2. Create a project, or pick an existing one.
3. Open **APIs & Services → Library**, search for **"YouTube Data API v3"** and click **Enable**.
4. Open **APIs & Services → Credentials → Create credentials → API key**.
5. Copy the key. Optionally click **Edit API key → API restrictions** and restrict it to *YouTube Data API v3*.

**Quota:** the free daily quota is 10,000 units. Each search costs about 101 units, which is roughly 95–100 searches a day. Identical searches are cached for 10 minutes and don't use any quota.

**Use your own key.** This project doesn't include an API key, and you shouldn't share yours. Anyone who runs the app needs their own key and has to follow the [YouTube API Services Terms of Service](https://developers.google.com/youtube/terms/api-services-terms-of-service). The app only uses the official API for search and the official YouTube embedded player for playback. It never downloads, saves or re-streams YouTube videos, so YouTube's normal playback rules (ads, region blocks, videos that only play on youtube.com) still apply.

## 8. Create `.env`

Copy the example file:

```bash
# Linux / macOS
cp .env.example .env

# Windows
copy .env.example .env
```

Then edit `.env`:

```text
YOUTUBE_API_KEY=paste_your_real_key_here
PORT=8000
```

- `YOUTUBE_API_KEY` is your key from step 7. Only the Python backend reads it. It is never sent to browsers or written to the logs.
- `PORT` is only used by `python main.py` and the startup message. When you run `uvicorn ... --port N`, the `--port` value wins.
- `HTTPS=true` makes `python main.py` serve HTTPS, the same as `python main.py --https`. You need this for the phone mic (section 16); a wired mic doesn't need it.
- `YOUTUBE_REGION` (optional) is your two-letter country code, e.g. `PH` or `US`. Search then hides videos blocked in your country and favors local results.
- `.env` is listed in `.gitignore`, so **never commit it**.
- A `YOUTUBE_API_KEY` already set in your shell environment takes priority over the value in `.env`.

## 9. Start the server

```bash
uvicorn main:app --host 0.0.0.0 --port 8000
```

`--host 0.0.0.0` lets other devices on your network connect. You can also run `python main.py`, which uses `PORT` from `.env`.

At startup the server prints something like:

```text
====================================================
  Karaoke server started.

  Host screen:
    http://localhost:8000/host

  Guest page (phones on the same Wi-Fi):
    http://192.168.1.25:8000/
====================================================
```

## 10. Open the host screen

On the laptop that is connected to the TV or projector, open:

```text
http://localhost:8000/host
```

1. Click **▶ START KARAOKE** once. Browsers only allow videos to play with sound after you click something (see section 13).
2. Press **Fullscreen** to fill the screen. The video, the singer's name, the QR code and the queue all stay visible.
3. The host controls are **Play/Pause, Restart, Skip, Fullscreen**, plus **↑ / ↓ / ✕** on each queued song and **Clear Queue**. Clear Queue asks for confirmation and only stops the current song if you tick the box.
4. **🎵 Music volume.** The slider next to the controls sets the karaoke video's volume, separately from the singer's phone mic, so you can balance voice against music. It's remembered in this browser.
5. **Break between songs.** This is at the bottom of the Up Next panel: Off, 5, 10, 15 or 20 s, default 10 s. Before each song the TV shows **"Get ready… 🎤 Sarah"** with a countdown, so the next singer has time to grab the mic. **▶ Start now** (or Play/Pause) ends the break early. In the last 30 seconds of a song, the TV shows **"Next up: Sarah, get ready!"**.
6. **Reactions.** Guests' emoji taps float up over the video with their name, and a running count shows next to the singer's name. **Reaction sounds** (applause for 👏, a soft pop for the others) can be turned off at the bottom of the Up Next panel.

## 11. Connect phones over Wi-Fi

1. Connect the phones to **the same Wi-Fi network** as the laptop.
2. Scan the **QR code** on the host screen, or type the guest URL shown under it, e.g. `http://192.168.1.25:8000/`.
3. Guests enter their name (the phone remembers it), search for a song, and tap **Add to Queue**.

Songs play in the order they were added. The host and every phone update live without refreshing.

### Party favorites (`songs.json`)

Under the search box, guests can open **💡 Need ideas? Party favorites**: song suggestions grouped into categories like Party Starters, Power Ballads, Duets and OPM Favorites. Tapping a song searches YouTube for its karaoke versions, so the guest can pick one.

The list lives in **`songs.json`** in the project folder. Edit it any time; phones get the new list the next time they open the section, with no restart needed:

```json
{
  "categories": [
    {
      "name": "Party Starters",
      "emoji": "🎉",
      "songs": [
        { "title": "Dancing Queen", "artist": "ABBA" },
        { "title": "My Way", "artist": "Frank Sinatra", "video_id": "c7qAHxBt-z4" }
      ]
    }
  ]
}
```

- `title` is required; `artist` and the category `emoji` are optional.
- `video_id` is optional: the 11 characters after `watch?v=` in a YouTube link. With it, tapping the song shows that exact video instantly, without a search, which also saves search quota. Add IDs for versions you know play well.
- If the file has a mistake, such as broken JSON, the app keeps using the last good version and logs the error. Entries that don't make sense are skipped.

While a song is on, guests get a **reaction bar** at the bottom of the screen (👏 🔥 😂 ❤️ 🎉). Their taps show up on the TV.

When a guest's song is next, their phone shows **🔜 You're next!**. When it's their turn, it shows **🎤 It's your turn!** with the countdown and an **I'm ready, start now** button. Android phones also vibrate; iPhones don't support that.

Guests can manage **their own** songs (marked **You** in the queue):

- **Remove:** take back one of your songs that's still waiting.
- **⏭ Skip my song:** end your song while it's playing, for example if you picked the wrong version.

Both need two taps (**Tap again** to confirm) so a stray tap can't lose a song. Only the phone that added a song can change it. The server checks a secret token it gave that phone when the song was added. The host can still remove or skip any song. If a phone loses Wi-Fi, it shows **Reconnecting…** and catches up automatically when it comes back.

If the server couldn't detect the LAN IP, find it yourself:

- Windows: `ipconfig`, then look for "IPv4 Address".
- macOS: `ipconfig getifaddr en0`.
- Linux: `hostname -I`.

## 12. Firewall troubleshooting

If the host page works on the laptop but phones can't open the guest page:

- **Windows:** when the "Windows Defender Firewall has blocked some features" prompt appears, allow Python on **Private networks**. Also set your Wi-Fi network profile to *Private*. To add a rule manually, run this in an admin PowerShell:
  `New-NetFirewallRule -DisplayName "Karaoke 8000" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private`
- **macOS:** System Settings → Network → Firewall → Options. Allow incoming connections for Python.
- **Linux (ufw):** `sudo ufw allow 8000/tcp`
- **Guest Wi-Fi / hotel / office networks** often enable "client isolation", which stops devices from talking to each other. Use a home network or a phone hotspot instead.
- Check that the phone is on Wi-Fi, not mobile data, and that the URL starts with `http://`, not `https://`.
- **WSL / VMs / Docker-style virtual adapters** can make the server detect the wrong IP. Use the laptop's real Wi-Fi IP instead.

## 13. YouTube autoplay limitations

- Browsers block video with sound until the user has interacted with the page. That's why the host page starts with a **START KARAOKE** button. After that one click, later songs normally start automatically.
- Kiosk setups can skip the button: open `/host?autostart=1` in a browser started with `--autoplay-policy=no-user-gesture-required` (Chromium), as KingsOS does. In a normal browser the button is still needed.
- If a browser still blocks a video, the host screen shows a big **▶ Resume Playback** button instead of a frozen screen. Click it to continue.
- **"Video unavailable – Watch on YouTube."** Some videos are only allowed to play on youtube.com, often because a record label owns the music. YouTube's search API doesn't say which ones, so the app guards against this in three layers:
  1. **Search filtering (server).** Results that YouTube's own data marks as non-embeddable, private, age-restricted, or blocked in your country (set `YOUTUBE_REGION`) are left out.
  2. **Check before adding (guest's phone).** When a guest taps **Add to Queue**, the phone first loads the video in a hidden YouTube player, without playing or downloading it. Blocked videos report an error in about 0.1 s. The guest sees **"Only plays on YouTube"** and can pick another version, and the song never enters the queue. If the check can't run, for example because the phone can't reach YouTube, the song is added anyway.
  3. **Safety net (host).** If a video still fails when its turn comes, the host shows a message and **automatically skips** it after 3 seconds.

  Any video found unplayable in step 2 or 3 is remembered for the rest of the session: it disappears from everyone's search results and can't be added again.
- The app never downloads, converts or proxies YouTube content. Playback uses the official YouTube embedded player, so YouTube ads may appear.
- The host screen tells the server a song is finished only when the YouTube player reports `ENDED`. It never guesses from timers.
- Keep the host tab visible. Some browsers pause media in background tabs.

## 14. Queue state disappears after a restart

There is **no database**. The queue, the current song and the requester names live only in the server's memory, so stopping or restarting the server starts a **brand-new, empty karaoke session**. This is intentional. Open pages reconnect on their own and show the new, empty queue.

## 15. Wired mic on the host computer (optional)

> **Recommended instead:** a real speaker with its own mic plugged into it. It has no delay and sounds better. The wired-mic and phone-mic features (sections 15 and 16) are for when you don't have one. See [Step 5 of the quick tour](#step-5-optional-add-a-microphone-and-effects).

You can plug a real microphone into the host laptop (a USB mic, or one on the mic/headset jack) and turn on **Wired mic** in the host sidebar. Its sound is mixed with the music and played through the same speakers.

- **No HTTPS needed.** It works on `http://localhost:8000/host`, because browsers trust `localhost` for mic access. It doesn't work if the host page was opened through the LAN IP over plain `http://`.
- **Much lower delay than a phone mic**, because there's no Wi-Fi involved. The status shows an estimate, e.g. **On · ≈ 30 ms**. The exact number depends on your computer and speakers.
- **Volume, Mute and a level meter** are in the sidebar.
- **🎛 Effects → Wired mic** has:
  - a **microphone picker**, if several are plugged in;
  - **Echo cancellation**, **Noise suppression** and **Auto volume** switches, all off by default. If the speakers howl, try **Echo cancellation** first. Because this computer plays the music, it often works better here than on phones (Chrome does this best).
- **The effects** (echo, reverb, bass/treble, smooth volume) apply to the wired mic and the phone mic alike.
- **The wired mic and a phone mic can be on at the same time**, which is good for duets.
- **Settings are saved** in this browser. If the wired mic was on, it turns back on when you press **START KARAOKE**. If the saved microphone isn't plugged in, the default one is used. If the mic is unplugged while on, it switches off and tells you.

## 16. Singing into a phone microphone (optional)

The guest whose song is playing can use their phone as a microphone. The voice goes straight from the phone to the host screen over Wi-Fi using WebRTC (built into browsers), and plays through the laptop's or TV's speakers. The audio never passes through the Python server.

### Start the server with HTTPS

Phone browsers only allow the microphone on `https://` pages, so start the server like this:

```bash
python main.py --https
```

Or set `HTTPS=true` in `.env` and run `python main.py`. Note: `HTTPS=true` has **no effect on the `uvicorn main:app ...` command**, which stays plain HTTP. In that case the startup message says so.

The first run creates a self-signed certificate in `certs/`. If the laptop's LAN IP changes, a new one is created automatically. The startup message, the QR code and the guest URL all switch to `https://`, for example:

```text
Host screen: https://localhost:8000/host
Guest page:  https://192.168.1.25:8000/
```

Because the certificate is self-signed, **every browser shows a security warning the first time**:

- **Chrome / Android:** tap **Advanced → Proceed to 192.168.x.x (unsafe)**.
- **Safari / iPhone:** tap **Show Details → visit this website → Visit Website**.
- **Host laptop:** do the same for `https://localhost:8000/host`.

The warning only means the certificate wasn't issued by a public authority. The connection is still encrypted.

If you prefer running uvicorn yourself:

```bash
python https_cert.py
uvicorn main:app --host 0.0.0.0 --port 8000 --ssl-keyfile certs/key.pem --ssl-certfile certs/cert.pem
```

In HTTPS mode, plain `http://` links no longer work. Use the `https://` link from the QR code.

### Using it

1. On the host screen, click **START KARAOKE** and turn on the **Phone mic** switch in the sidebar.
2. When a guest's song comes up, that guest (and only that guest) sees **🎤 Sing with your phone** on their phone. They tap it and allow microphone access.
3. The host sidebar shows **🎤 *Name* is live**, a **volume slider (0–300%)** and a **Mute** button. The singer's phone shows **● LIVE** and a level meter.
4. The mic closes automatically when the song ends or is skipped, when the singer taps **Stop mic**, or when the host turns the switch off.

### Phone mic settings (fixing echo / feedback on some phones)

The singer's mic panel has a **⚙ Mic settings** section with three switches. They're **saved on each phone** in its localStorage, so each phone keeps its own setup:

- **Echo cancellation**
- **Noise suppression**
- **Auto volume** (automatic gain)

All three are **off by default**, because phone call processing makes singing sound less natural. If a phone causes echo or howling, turn on **Echo cancellation** and **Noise suppression** on that phone. Many phones then switch to a close-talking voice mode that picks up much less of the speakers. Other phones can keep them off.

You can change them while singing: the mic switches over in place without reconnecting. A switch shows "not available on this phone" if that phone's browser doesn't support it.

Other things that reduce feedback: lower the mic volume on the host, use the **Natural** effects preset (echo and reverb make feedback worse), and keep the singer away from the speakers.

### Measuring the delay

While a singer's mic is live, the host sidebar shows two delay readings. Each is colored by quality: green under 80 ms, yellow under 150 ms, pink above that.

- **Delay ≈ N ms (estimate).** This updates every second from the browser's connection statistics and shows a breakdown: the phone mic (if the phone reports it), audio packets, network, jitter buffer and this computer's audio output. It costs nothing, but it **can't see Bluetooth or TV delay**.
- **⏱ Measure (real test).** This plays 3 short beeps through the speakers. The singer's phone mic picks them up, and the host times how long each beep takes to come back. Both timestamps come from the host's own audio clock, so the result is the full delay a singer hears, including Bluetooth/TV, the phone, Wi-Fi and buffering. Hold the phone near the speakers and keep the room quiet. The video pauses and the mic is muted for about 5 seconds, then both resume.

Use **Measure** to compare setups, for example the laptop's speakers vs. a Bluetooth speaker, or 2.4 GHz vs. 5 GHz Wi-Fi.

### Mic effects

Click **🎛 Effects** in the host sidebar to open the effects panel. The video stays visible, so you can adjust while someone sings:

- **Presets:** Natural (no effects), Karaoke (light echo), Hall (big reverb) and Stadium (strong echo and reverb).
- **Echo** amount and **Echo time** (50–800 ms between repeats).
- **Reverb**, which makes the voice sound like it's in a large room.
- **Bass** and **Treble**, each −12 to +12 dB.
- **Smooth volume**, a compressor that evens out loud and quiet singing. It's on by default.

The effects run in the host browser using Web Audio, so they need no extra software. Echo and reverb are mixed in alongside the voice, so they add no delay to the dry voice. Settings are saved in that browser and come back after a reload. Echo, reverb and extra treble make feedback more likely. If the speakers start to howl, turn them down.

Only the phone that added the song can use the mic. When a guest adds a song, the server gives that phone a secret token, and the token is never shared with anyone else.

### Limitations (please read)

- **Delay.** Expect roughly **0.1–0.3 seconds** between singing and hearing it from the speakers, from Wi-Fi, audio encoding and buffering. Many singers find that distracting. A wired or wireless karaoke mic plugged into the laptop or speaker has almost no delay and will always sound better. Treat the phone mic as a fun extra.
- **Feedback.** If the phone is close to the speakers, the mic picks up its own output and can **howl**. Keep the volume moderate and the singer away from the speakers.
- **Sound quality** depends on the phone. The app turns off the phone's call processing (echo cancellation, noise suppression, auto-gain), which sounds better for singing, so adjust the level with the host's volume slider.
- Keep the singer's screen on. The page asks the phone not to sleep, but some phones cut the mic when the screen locks.
- Wi-Fi networks with "client isolation" (hotel, guest and some office networks) block the direct phone-to-laptop connection.

---

## How it works (short version)

- **The server is the source of truth.** `state.py` holds `current_song` and a plain Python list `queue`. Every change happens inside an `asyncio.Lock`, so simultaneous requests can't corrupt the queue or create duplicates.
- **Full-state broadcasts.** After every change, the server sends the whole state (`{"type": "state", "now_playing": ..., "queue": [...]}`) to every page over the `/ws` WebSocket. Pages simply redraw from it. While a page is disconnected, it polls `GET /api/state` instead.
- **Queue advancement.** When a video ends, the host page sends `POST /api/player/ended` with that song's ID. The server checks that it is still the current song, so duplicate events are ignored. It then moves the next queued song to "now playing" and broadcasts. The host page sees the new `now_playing` and loads that video.

### API

| Method | Route | Purpose |
| ------ | ----- | ------- |
| GET | `/api/state` | Current state (now playing + queue) |
| GET | `/api/favorites` | The "Party favorites" list from `songs.json` |
| GET | `/api/search?q=...` | Search YouTube videos (adds "karaoke" to the search unless it already has a word like karaoke/instrumental/minus one) |
| POST | `/api/queue` | Add a song: `{video_id, title, channel, requested_by}` |
| DELETE | `/api/queue/{song_id}` | Remove a queued song |
| POST | `/api/queue/{song_id}/move-up` | Move a song up one place |
| POST | `/api/queue/{song_id}/move-down` | Move a song down one place |
| POST | `/api/queue/clear` | Clear the upcoming queue: `{stop_current: false}` |
| POST | `/api/videos/{video_id}/unplayable` | A phone or the host screen reports a video that won't play embedded: `{code}`. Hidden from search and refused in the queue for the session |
| POST | `/api/queue/{song_id}/withdraw` | Guest takes back **their own** song: removed if queued, skipped if playing. `{owner_token}` |
| POST | `/api/player/skip` | Skip the current song: `{song_id}` |
| POST | `/api/player/ended` | Report that the current song finished: `{song_id}` |
| POST | `/api/player/start-now` | End the break before the current song early ("I'm ready" / "Start now"): `{song_id}` |
| POST | `/api/settings/gap` | Set the break between songs: `{gap_seconds}` (0–60) |
| POST | `/api/reactions` | Send an emoji reaction to the host screen: `{emoji, name}` |
| POST | `/api/mic/enabled` | Host turns phone mics on/off: `{enabled}` |
| POST | `/api/mic/offer` | Singer's phone asks to connect its mic: `{song_id, owner_token, sdp}`. Returns the host's answer |
| POST | `/api/mic/answer` | Host screen's reply to a mic offer: `{session_id, sdp}` or `{session_id, error}` |
| POST | `/api/mic/stop` | Singer turned their mic off: `{song_id, owner_token}` |
| WS | `/ws` | Live state updates (`/ws?role=host` for the host screen, which also receives mic requests) |

### Safeguards

- Names are limited to 30 characters, searches to 100 and titles to 200. Video IDs must be valid 11-character YouTube IDs.
- The same video can't be added twice while it is playing or queued, and Add buttons are disabled while a request is in flight.
- Simple per-IP rate limits apply: 10 searches per 30 seconds and 6 song additions per 30 seconds.
- All user text is rendered with `textContent`, so it is never treated as HTML.
- There is **no login**. Anyone on the network who knows the `/host` URL can use the host controls. That's fine for a home party, but don't expose this server to the internet.

---

## License

This project is released under the [PolyForm Noncommercial License 1.0.0](LICENSE). **It's free for personal, non-commercial use only.**

- ✅ **Allowed:** using it for your own parties and at home, studying the code, changing it for yourself, and sharing it (including your changes) for free, as long as you include the `LICENSE` file and its `Required Notice` line. Schools, charities and other non-profit organizations can use it too.
- ❌ **Not allowed without a commercial license:** selling it or any modified version, charging for it as a product or service (for example a paid karaoke rental or a hosted app), or using it to make money in any other way.

### Commercial use

Want to sell this, offer it as a paid service, or use it in a business? A **commercial license** is available for a **5% royalty on the revenue** (gross income, before costs) of any product or service that uses this software or a modified version of it.

To set one up, [open a GitHub issue](https://github.com/KingsDevs/karaoke_web/issues) titled **"Commercial license request"** and briefly describe how you plan to use it. The terms are agreed in writing before you start. Using this software commercially without a signed commercial license isn't allowed.

### Contributing

Bug reports, ideas and pull requests are welcome. **By submitting a pull request, you agree that your contribution may be licensed under both the PolyForm Noncommercial License and the commercial license**, and you confirm that the code is your own work and you have the right to submit it. See [CONTRIBUTING.md](CONTRIBUTING.md).

It includes [Bootstrap](https://getbootstrap.com/) 5.3.3, which is also MIT-licensed (its notice is at the top of the files in `static/`). YouTube videos and search results belong to their creators and are subject to YouTube's own terms (see [section 7](#7-get-a-youtube-data-api-v3-key)).

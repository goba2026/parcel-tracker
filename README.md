# Parcel Tracker

![Parcel Tracker showing three sample packages](docs/screenshot.png)

**[Try the demo](https://goba2026.github.io/parcel-tracker/)** in your browser. It uses made-up
packages and invented delivery updates, so there is nothing to sign up for. To track real
packages, [set up your own copy](#putting-it-online-free).

A free, ad-free, personal package tracker that works like an app on your phone.

Paste a tracking number from an email or text, optionally give it a nickname
("Headphones"), and the app works out which carrier it belongs to (UPS, FedEx,
USPS, DHL, Amazon, OnTrac, Evri, Royal Mail, Canada Post and others). Each
package has a **Refresh status** button that shows where it is, a progress bar,
the event history, and a bright **Needs you** banner when you have to do
something (pay duties, collect it, sign for it, fix the address...).

The `parcel-tracker` Cloudflare Worker serves both the app and its status service.
See [Putting it online](#putting-it-online-free) to set up your own copy.

## Privacy

- Your list is saved **only on your device** (your browser's local storage), and
  carrier detection happens on your device.
- There is no account, no analytics, no ads, no trackers, and no outside fonts or scripts.
- **Tapping "Refresh status" sends that tracking number to your own status
  service** (the Worker you deploy), which asks DHL or Ship24 about it. Nothing
  is sent unless you tap Refresh.
- **Tapping "Open official tracking page" sends the number to the carrier's
  website.** For carriers we can't link to directly, the link reads
  "Search Google (shares this number with Google)" and sends the number to Google.
- **The Worker keeps a temporary copy of tracking results** (events, status,
  estimated delivery) in Cloudflare KV, in your own Cloudflare account: for up
  to 2 hours, or 7 days once a package is delivered. It is not shared with anyone else.
- Your **passphrase** (see Settings) is saved on your device only and is sent
  only to your own status service. It is stored as **ordinary, readable site
  data** in your browser (not encrypted, not in a keychain), so anyone who can
  use or inspect this browser on your device can read it. It is a shared password
  that stops strangers from using your Worker (and your free quota); it is not an
  account login. **Clearing this site's data removes it** (and your list).
- If your browser can't save (for example some private modes), the app shows a
  warning that your list will be lost when you close the page.
- To remove your saved list, clear this site's data in your browser (or
  uninstall the app from your home screen). That deletes the list and the passphrase for good.

## Using it

1. **Paste tracking number(s).** Copy numbers or text from an email and tap the
   button at the top. For one number, you can give it a nickname and tap **Add**.
   Multiple numbers are added immediately, up to 25 distinct numbers per paste,
   skipping any already saved. If your phone blocks clipboard access, long-press
   the box and choose **Paste**. Use **Rename** on a card to change its nickname
   or save an empty name to clear it.
2. **Settings (the gear).** Enter your passphrase once. Leave the address empty
   when the app and status service live on the same website (the setup below).
   **Test connection** checks both without asking any courier.
3. **Refresh status** on a package, or **Refresh all** (one at a time; it skips
   delivered packages and ones checked in the last 30 minutes). An individual
   card reuses the last result for 10 minutes.
4. When something needs you, a yellow **Needs you** banner appears on the package,
   and a strip at the top says "N packages need you". Tap it to jump to the package.

The progress bar shows *Label created → In transit → Out for delivery → Delivered*.
Problems (exception, returned to sender, ready for pickup) show as a coloured
label, and the bar stays at the last step the app can tell.

## Get the code

Everything below starts with a copy of this project on your computer. Either:

- **Without Git:** click the green **Code** button at the top of this GitHub page,
  choose **Download ZIP**, and unzip it. Then open a terminal in the unzipped
  folder (on a Mac: type `cd ` with a space, drag the folder into the Terminal
  window, and press Enter).
- **With Git:** run

  ```
  git clone https://github.com/goba2026/parcel-tracker.git
  cd parcel-tracker
  ```

## Putting it online (free)

You do this once, from a computer. The app and the status service are **one
free Cloudflare Worker**: the same web address serves the app and answers
`/track`, so no extra settings are needed on your phone besides the passphrase.

**What you need**

- A free [Cloudflare account](https://dash.cloudflare.com/sign-up).
- [Node.js](https://nodejs.org) 22 or newer on your computer.
- Your API keys: a DHL developer key (DHL "Shipment Tracking - Unified"), and a
  [Ship24](https://www.ship24.com) key. **The Ship24 plan must be
  "Tracking API → Per-call → Free"** (100 calls a month); pick that exact plan so
  you can never be charged. DHL numbers use the DHL key;
  everything else uses Ship24. (A new DHL key may take a while to be activated;
  until then the app says so.)
- To let the computer deploy for you, either run `npx wrangler login` once (a
  browser window opens), **or** create a Cloudflare API token with the
  permissions **Workers Scripts: Edit** and **Workers KV Storage: Edit** and make it
  available as the `CLOUDFLARE_API_TOKEN` environment variable.

**Steps** (in a terminal inside this folder)

```
npm install                  # app tools
npm --prefix worker install  # Worker tools

(cd worker && npx wrangler login)   # skip if you use an API token

# 1. Create a small free store for cached results
(cd worker && npx wrangler kv namespace create CACHE)
#    Copy the id it prints into worker/wrangler.toml, replacing PASTE_YOUR_KV_NAMESPACE_ID_HERE

# 2. Build and deploy the app and Worker
npm run deploy

# 3. THEN add the three secrets (each command asks you to paste the value)
cd worker
npx wrangler secret put DHL_API_KEY
npx wrangler secret put SHIP24_API_KEY
npx wrangler secret put APP_PASSPHRASE
cd ..
```

The order matters: a secret can only be added to a Worker that already exists,
so the first `npm run deploy` comes first, then the three `secret put` commands.
Until the secrets are in, the app answers "not set up correctly"; it works as
soon as they are added (no second deploy needed). Your secrets are stored by
Cloudflare, never in this folder or on GitHub.

**Picking a passphrase.** Make up a long phrase that you don't use anywhere
else (for example four random words). Anyone who knows it can use your Worker,
so don't share it. If you ever think it leaked, run `wrangler secret put
APP_PASSPHRASE` again with a new one and update the Settings on your phone.

Wrangler prints your address (something like `https://parcel-tracker.<your-name>.workers.dev`).
Open it on your phone and open **Settings** (the gear) to enter the passphrase.

**Hosting the app somewhere else?** Set `ALLOWED_ORIGIN` in `worker/wrangler.toml`
to the exact address of the app (for example `https://parcels.example.com`, no
slash at the end), and enter the Worker's address in Settings on your phone.

**The limits that matter (all free)**

- **Ship24 free plan ("Tracking API → Per-call → Free"): 100 live checks a month.**
  The Worker counts live Ship24 checks against `SHIP24_MONTHLY_LIMIT` (**90**, a safety
  margin). When it reaches the limit, the app says live checks are paused until next month.
  DHL checks and cached answers are not counted.
- **That counter is approximate, not exact.** It is a best-effort count kept in
  KV, which is eventually consistent (two checks at the very same moment can both
  slip through, and a count that fails to save is simply skipped instead of
  breaking your lookup). It counts the calendar month in UTC, which may not match
  Ship24's own billing period. **The Ship24 dashboard is the source of truth.**
- **Results are remembered (in Cloudflare KV) for 2 hours** (15 minutes when the courier has no data
  yet or Ship24 doesn't know the number yet, 7 days once delivered), so tapping Refresh repeatedly costs nothing.
  Refresh within 10 minutes of the last check just shows what's already known.
- Cloudflare's free plan allows 100,000 Worker requests a day, far more than you will use.

**Add it to your iPhone Home Screen**

1. Open the web address in **Safari**.
2. Tap the **Share** button, then **Add to Home Screen**. Leave **Open as Web App** on.
3. Open "Parcels" from the Home Screen. It opens full-screen, and the list
   works offline (status refresh needs a connection).
4. Tap the gear and enter your passphrase. (The Home Screen app keeps its own
   list and settings, separate from Safari's.)

**Android (Chrome):** tap the ⋮ menu, then **Install app**.

## Run it on a computer

You need [Node.js](https://nodejs.org) version 22 or newer. Then, in a terminal
inside this folder:

```
npm install        # one time: downloads the tools
npm run dev        # starts the app at the address it prints (usually http://localhost:5173)
```

The dev app has no status service behind it, so Refresh will report that it
can't reach one. To try the whole thing locally: copy `worker/.dev.vars.example`
to `worker/.dev.vars` (fill in fake or real values), run `npm run build`, then
`npm --prefix worker run dev` and open the address it prints.

To try the offline behaviour on your own computer, the offline files only exist
in the finished app, not in `npm run dev`:

```
npm run build      # creates the finished app in the dist folder
npm run preview    # serves it; open the address it prints, then go offline
```

| Command                             | What it does                                             |
| ----------------------------------- | -------------------------------------------------------- |
| `npm test`                          | runs the automated tests of the app                      |
| `npm run typecheck`                 | checks the app code for mistakes                         |
| `npm run build`                     | creates the finished app in the `dist` folder            |
| `npm run build:all`                 | builds the app and type-checks the Worker                |
| `npm run dev:demo`                  | runs the demo (sample packages) on your computer         |
| `npm run build:demo`                | creates the demo in the `dist-demo` folder               |
| `npm run deploy`                    | builds, then deploys the Worker + app (needs Cloudflare) |
| `npm --prefix worker test`          | runs the Worker's tests (no network, no real keys)       |
| `npm --prefix worker run typecheck` | checks the Worker code for mistakes                      |
| `npm run icons`                     | re-creates the app icons in `public/` (rarely needed)    |

## Roadmap

Done: list + carrier detection (v1); live status through a Cloudflare Worker with
DHL's official API and Ship24, caching and a monthly quota guard; "Needs you" banners;
phone-first layout and a one-host deploy setup.

Not built yet:

1. **Status read from shipping emails**, by a Google Apps Script that posts
   what it finds to the Worker.
2. **Automatic background refresh** and push notifications.

## For developers

Vite + TypeScript (strict), no UI framework, Vitest.

- `src/carriers/`: carrier detection and links (pure functions); `extract.ts` pulls tracking numbers out of clipboard text.
- `src/status/`: types shared with the Worker (`types.ts`), "Needs you" detection
  (`needsAction.ts`, pure), and validation of saved status (`sanitize.ts`).
- `src/model/`: data and storage. A saved `Package.status` is the Worker's answer
  as-is; old rows without it still load.
- `src/api/`: the Worker client (injected `fetch`, 60 s timeout, friendly errors) and Settings storage.
- `src/ui/`: the screen.
- `src/demo/`: the public demo: the same app with sample packages and a pretend status service.
  `.github/workflows/demo.yml` publishes it to GitHub Pages on every change to `main`.
- `worker/`: the Cloudflare Worker (`POST /track`, auth by `X-Passphrase`, DHL and
  Ship24 adapters, KV cache and quota guard). Its tests use a mocked `fetch` and a fake KV.
- `public/_headers`: cache rules and a strict Content-Security-Policy for the hosted app.

Tests use only made-up tracking numbers, fake keys such as `test-key`, and never
call a real service.

## License

[MIT](LICENSE)

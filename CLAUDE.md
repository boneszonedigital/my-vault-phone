# Rules for working on My Vault (read before changing anything)

## The person
- Not technical. Give short, exact, one-path steps. No option lists, no jargon.
- Don't ask for screenshots when you can test it yourself.
- Updates for the computer app: ONE zip file only (never split pieces).
- Never put their personal or financial data in code or in GitHub. Never commit vault files or spreadsheets.

## Their phone (Samsung, Chrome) — test like this before saying anything works
- They use LARGE TEXT. Every phone screen, menu and dialog must work on a short screen:
  test with Playwright `devices['Pixel 7']` AND a viewport of 412x480.
  Menus and dialogs must scroll and never run off the screen. Put the most important button at the TOP.
- Refreshing the page locks the vault on purpose (the key only lives in memory).
- After publishing to GitHub Pages it can take a few minutes to reach the phone.
  Tell them to wait 10 minutes, then pull down to refresh. Bump CACHE in sw.js on every change.
- Saves on the phone are delayed 500 ms: call flushSaves() before anything that leaves the page
  (sign-in redirects, reloads).

## Apps
- Phone app: repo root (GitHub Pages: boneszonedigital.github.io/my-vault-phone/).
- Computer app (Electron): desktop/ (build notes in desktop/BUILDING.md). Version in package.json and installer/installer.nsi.
- Shared files: planner.js and collection.js must be identical in the root and desktop/app/.
- OneDrive: Microsoft app (client) ID 826d9e64-e068-4a98-ba95-897f06dafe64.
  Redirect URIs: SPA https://boneszonedigital.github.io/my-vault-phone/redirect.html, and desktop http://localhost.
  Computer sync: desktop/app/sync.js (renderer) + od:* handlers in desktop/main.js. Personal Info and Money never sync.

## OneDrive rules (learned the hard way)
- Phone downloads must use the item's "@microsoft.graph.downloadUrl". Never fetch ".../content" from the
  browser: Microsoft answers with a redirect to another site and phone browsers block it.
- Test sync against tests/fake-onedrive.js (it redirects like Microsoft does) with tests/onedrive-route.js
  forwarding the phone's traffic. Start a fresh fake for each test.

## Before delivering
- Phone: run `node tests/phone-check.js` (with `python3 -m http.server 8765` running in the repo). It must say ✅.
- Never hide a button based on a remembered "mode" alone; check the real state (e.g. Connect OneDrive shows whenever the phone isn't signed in).
- Bump the "Version N" text in index.html together with CACHE in sw.js, so the person can tell which version they have.
- Run every test for both apps (phone + computer), including a phone-plus-computer sync test against a fake OneDrive.
- Look at screenshots of what you changed at phone size, with large text.

## Next up (agreed 2026-12-26)
- 🔔 "Remind me" button on each To-do: pick a date/time, then add it to the phone's calendar (Google Calendar
  link and/or .ics download) so the calendar alerts them. They're fine with the to-do text being in their calendar.
  Computer version: 1.10 (one zip). Phone: next Version number.
- They may rename the Compass areas to Health, Wealth, Relationships, Personal enrichment themselves (no code change).
- Rename "virtue" to "value" everywhere the person sees it (Compass, morning line, picker, guide text, feedback text). Keep the stored field name "virtue" so existing data still works.
- Rename "Compass" to "Area" everywhere the person sees it (menu button, page title, "My compass →" links, "Part of my compass", guide and feedback text). Keep the stored field name "compass" so existing data still works.

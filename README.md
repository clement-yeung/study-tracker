# Study Tracker

A small, local-only study tracker. Log completed 30-minute study blocks, see today's total and course breakdown, browse a four-week heatmap, and edit any recorded day.

## Run

From this folder:

```bash
./start
```

That serves the app at `http://localhost:8000` and opens it in your browser. Pass a different port with `./start 9000`. Stop it with `Ctrl+C`.

## Verify

Run the headless UI flow check:

```bash
node tests/ui-flow.mjs
```

It starts its own local server and Chrome, exercises the main flows, and exits non-zero if the UI, browser storage, or the mirrored data file breaks. Set `STUDY_TRACKER_PORT` or `CDP_PORT` to avoid port conflicts.

You can also open `index.html` directly, but serving avoids browsers that block `localStorage` for local files.

There is no build step or account. Data is stored in `localStorage` for that browser and URL, and can also be mirrored to a JSON file you choose.

## Features

- **Today** shows total time, total blocks, and a per-course ledger. Use `−30m` / `+30m` on a course to correct or add a block.
- **Dashboard** shows last-7-day totals, daily average, current streak, a 28-day heatmap, course breakdown with an Active/Archived filter, and full recorded history.
- **Day editor** opens when you click a recent day, a heatmap cell, or a history row. It has per-course steppers and a delete-day action.
- **Manage courses** supports adding, renaming, recolouring, reordering (drag or keyboard, with an A–Z view), archiving, restoring, and deleting courses with no recorded blocks. Archived courses keep their history but cannot receive new blocks.
- **Undo / redo** covers every data change during the current session with `⌘Z` / `Ctrl+Z` and `⌘⇧Z` / `Ctrl+Shift+Z`. Destructive actions ask for confirmation.
- **Backups** export and import JSON from the Manage courses dialog.
- **Data file** connects a JSON file from Manage courses. The current data is written immediately, then every change is mirrored to both the browser and the file. If the chosen file already contains study data, you choose whether to load it or overwrite it. Reopening the app reconnects when the browser still allows access; if permission was revoked or the file is unusable, sync pauses and offers reconnect. Disconnect returns to browser-only storage. Browsers without a file picker stay browser-only.

## Files

- `index.html` — page shell and dialogs.
- `styles.css` — all styling, including light and dark mode.
- `storage.js` — the single persistence boundary for browser storage and the connected data file.
- `app.js` — state, rendering, and interactions; it saves and loads through `storage.js`.
- `tests/ui-flow.mjs` — headless Chrome flow check for the real UI.
- `start` — local server launcher.
- `GLOSSARY.md` — shared domain language.
- `docs/adr/` — decisions behind storage, the data-file mirror, course archiving, undo, block shape, and course order.
- `prototype/` — earlier UI explorations; not part of the app.

## Notes

- A study day is the local calendar day and rolls over at local midnight.
- One study block is exactly 30 minutes and belongs to one course.
- `localStorage` is per browser and URL. Data saved via `./start` is separate from data saved by opening the file directly. Export a backup before clearing browser data or switching launch methods.

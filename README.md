# Study Tracker

A small, local-only study tracker. Log completed 30-minute study blocks, see today's total and course breakdown, browse a four-week heatmap, and edit any recorded day.

## Run

From this folder:

```bash
./start
```

That serves the app at `http://localhost:8000` and opens it in your browser. Pass a different port with `./start 9000`. Stop it with `Ctrl+C`.

You can also open `index.html` directly, but serving avoids browsers that block `localStorage` for local files.

There is no build step or account. Data is stored in `localStorage` for that browser and URL.

## Features

- **Today** shows total time, total blocks, and a per-course ledger. Use `−30m` / `+30m` on a course to correct or add a block.
- **Dashboard** shows last-7-day totals, daily average, current streak, a 28-day heatmap, course breakdown with an Active/Archived filter, and full recorded history.
- **Day editor** opens when you click a recent day, a heatmap cell, or a history row. It has per-course steppers and a delete-day action.
- **Manage courses** supports adding, renaming, recolouring, archiving, restoring, and deleting courses with no recorded blocks. Archived courses keep their history but cannot receive new blocks.
- **Undo / redo** covers every data change during the current session with `⌘Z` / `Ctrl+Z` and `⌘⇧Z` / `Ctrl+Shift+Z`. Destructive actions ask for confirmation.
- **Backups** export and import JSON from the Manage courses dialog.

## Files

- `index.html` — page shell and dialogs.
- `styles.css` — all styling, including light and dark mode.
- `app.js` — state, storage, rendering, and interactions.
- `start` — local server launcher.
- `GLOSSARY.md` — shared domain language.
- `docs/adr/` — decisions behind storage, course archiving, undo, and block shape.
- `prototype/` — earlier UI explorations; not part of the app.

## Notes

- A study day is the local calendar day and rolls over at local midnight.
- One study block is exactly 30 minutes and belongs to one course.
- `localStorage` is per browser and URL. Data saved via `./start` is separate from data saved by opening the file directly. Export a backup before clearing browser data or switching launch methods.

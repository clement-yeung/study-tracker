# Study Tracker UI prototype

Open `index.html` directly in a browser. Variant B is the current favourite and opens by default. Nothing is saved; reload to reset the sample data.

## Variants

Switch variants with the floating bar at the bottom, the left/right arrow keys, or the URL:

- `?variant=A` — **Focus panel**: one huge today total, one primary log button, course bars, and a calm single-column dashboard.
- `?variant=B` — **Course ledger**: a sidebar of courses with per-course `+30m` buttons, plus a dense table-first dashboard.
- `?variant=C` — **30-minute timeline**: a 48-slot day timeline; click an empty slot to log the selected course, click a filled slot to edit. The dashboard is a 28-day heatmap. This variant assumes each block stores a start time.

Add `&tab=dashboard` to open the dashboard tab. For example:

```
index.html?variant=B&tab=dashboard
```

## Past-day editing

Every variant has clickable history surfaces. Clicking a day opens a day editor with per-course `+` / `−` steppers and a delete-day action.

## Undo

Variant B now has per-course `−30m` and `+30m` buttons. Every data change is undoable with `⌘Z` / `Ctrl+Z`; redo is `⌘⇧Z` / `Ctrl+Shift+Z`. The toast in the bottom-left also offers Undo and Redo.

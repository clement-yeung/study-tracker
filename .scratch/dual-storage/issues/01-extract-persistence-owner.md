# 01: Extract a single persistence owner

**What to build:** All study data still lives only in the browser, but every read and write goes through one storage boundary loaded before the app. Nothing visible changes: courses, blocks, undo/redo, export/import, and reload persistence behave exactly as today. This makes dual storage a change in one place instead of two.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The app opens and renders existing study data with no console errors.
- [x] Adding, renaming, recolouring, archiving, restoring, and deleting courses behave as before.
- [x] Logging and removing blocks, editing a day, and clearing a day behave as before.
- [x] Undo and redo still cover every change for the session.
- [x] Export and import still produce and accept the same backup shape.
- [x] Reloading still restores every course and study day.
- [x] The storage-unavailable warning still appears when the browser rejects a write.
- [x] Exactly one part of the app reads and writes persisted study data; UI and state code no longer touch browser storage directly.
- [x] The existing headless UI flow harness passes unchanged.

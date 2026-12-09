# Dual storage: browser and project file

Status: ready for a build session
Labels: ready-for-agent
Tracker: none configured (repo is local-only; run `/setup-matt-pocock-skills` to publish this to an issue tracker)

## Problem Statement

Study data lives only in the browser's `localStorage`. That storage is tied to one browser and one URL, and it disappears when site data is cleared. The user wants the study data to also live in a JSON file in the project folder, so it is visible, editable, backed up by git, and safe from browser data loss. Keeping `localStorage` as a mirror means the app still opens instantly and still works when the file is unavailable.

## Solution

The app keeps saving to `localStorage` exactly as it does today, and additionally writes the same JSON to a user-chosen data file on disk. The user connects a file once from the Manage courses dialog. After that, every change is written to both places automatically. If the file cannot be written, the app keeps working on `localStorage`, shows a non-blocking warning, and offers to reconnect. The user can disconnect at any time and return to browser-only storage.

The app must still open and render synchronously from `localStorage`; connecting a file is progressive enhancement, never a startup requirement.

## User Stories

1. As the study tracker user, I want my study data saved to a JSON file I choose, so that my data survives clearing browser storage.
2. As the study tracker user, I want the data file to live in my project folder, so that git history captures my study record.
3. As the study tracker user, I want the app to keep working if the file is missing, moved, or unwritable, so that I never lose the ability to log a block.
4. As the study tracker user, I want to see whether my data is currently saved to a file or only in the browser, so that I know how safe it is.
5. As the study tracker user, I want to connect a data file from the Manage courses dialog, so that setup is discoverable and out of the way.
6. As the study tracker user, I want every block, course edit, archive, restore, delete, and import to be written to both `localStorage` and the file, so that the two stores never silently diverge.
7. As the study tracker user, I want undo and redo to keep working exactly as before, so that file syncing adds no new failure mode to correction.
8. As the study tracker user, I want rapid `+30m` / `−30m` clicks to produce a correct final file, so that concurrent writes never leave a stale value.
9. As the study tracker user, I want to reconnect after a file error with one click, so that recovery is obvious.
10. As the study tracker user, I want to disconnect from the data file, so that I can move the file or return to browser-only storage deliberately.
11. As the study tracker user, I want to be told when an existing file already contains study data and choose whether to keep it or overwrite it, so that connecting never destroys data silently.
12. As the study tracker user, I want a file that already contains a valid backup to be usable as my data file, so that I can adopt an exported backup directly.
13. As the study tracker user, I want reopening the app to restore the file connection when the browser still remembers permission, so that I do not reconnect every session.
14. As the study tracker user, I want the app to ask for file permission only after I click something, so that startup is never blocked by a permission prompt.
15. As the study tracker user, I want the app to fall back to `localStorage` if the file on disk is newer or unreadable, so that the app still opens with data rather than an error.
16. As the study tracker user, I want the footer status to name the connected file, so that I can confirm I connected the right one.
17. As the study tracker user, I want a visible warning if a file write fails, so that I do not assume my data is double-saved when it is not.
18. As the study tracker user, I want the export and import backup actions to keep working unchanged, so that manual backup remains available regardless of file mode.
19. As the study tracker user, I want the file to be pretty-printed JSON in the same shape as an exported backup, so that I can read and diff it.
20. As the study tracker user on a browser without the File System Access API, I want the app to behave exactly as it does today, so that unsupported browsers degrade cleanly.
21. As the study tracker user, I want connecting a file to write the current data immediately, so that the file is never left empty after setup.
22. As the study tracker user, I want a failed connection attempt to leave the app unchanged, so that cancelling the picker has no side effects.
23. As the study tracker user, I want the data file format to remain importable by the existing import action, so that the file doubles as a backup.
24. As the study tracker user, I want the app to avoid rewriting the file when nothing changed, so that git diffs stay meaningful.
25. As the study tracker user, I want the file path remembered across sessions, so that I do not have to find it again each time.

## Implementation Decisions

- Keep `app.js` a classic script. Do not convert the app to ES modules. The previous attempt failed partly because the module conversion changed load order and introduced a broken async startup.
- Keep startup synchronous: read `localStorage` and render before any file work begins. File restoration runs afterwards and re-renders only if it changes data.
- Introduce one storage module that owns all persistence. It exposes load, save, connect, disconnect, and status. `app.js` calls it instead of touching `localStorage` directly. One owner for persistence avoids two code paths drifting.
- The storage module is loaded before the app as a classic script and publishes a single global namespace. No imports.
- Persist the file handle in IndexedDB, not `localStorage`. File handles are structured-cloneable but not JSON-serializable.
- On startup, restore the stored handle and call `queryPermission` only; never `requestPermission`. A prompt requires a user gesture, so a returning user with revoked permission sees the paused state and reconnects with one click.
- Write path: `localStorage` is written synchronously first, then the file write is queued. The queue keeps only the newest pending payload and serializes writes, so rapid clicks cannot interleave or land out of order.
- Read path: `localStorage` first, always. If a stored handle exists and reads successfully, compare timestamps and adopt the newer valid document; otherwise keep `localStorage`.
- Data shape gains a top-level `savedAt` epoch-milliseconds field and a version bump. Sanitization must accept both old documents (no `savedAt`, `version: 1`) and new ones. An imported backup without `savedAt` is valid.
- Conflict decision: when two valid documents exist, the newer `savedAt` wins. When timestamps are equal or missing, the file wins only during an explicit connect, and `localStorage` wins during silent startup restore. This keeps startup from being surprised by stale files.
- Connecting a file uses the save-file picker, so the user can create a new file or replace an existing one in one gesture. If the chosen file already contains a valid study document, ask whether to load it or overwrite it; cancel leaves everything unchanged.
- Connecting writes the resolved document immediately, so a freshly created file is never empty.
- File mode is explicit state, not inferred per write. Status values: browser-only, file-connected, file-paused. The Manage dialog footer shows the status and the connected file's name.
- A failed file write sets `file-paused`, keeps `localStorage` writes working, and shows a non-blocking warning with a reconnect action. Reconnecting re-requests permission and resumes writes.
- Disconnect clears the IndexedDB handle and returns to browser-only mode without touching either data copy beyond the last successful write.
- Unsupported browsers (no `showSaveFilePicker`) hide the connect action and behave exactly as today.
- Export and import are unchanged in behavior and remain the manual backup path.
- The file is written as pretty-printed JSON in the exported backup shape, so the data file is itself a valid backup.
- Cross-tab and cross-device sync are explicitly not attempted; last write wins per store.
- Respect ADR 0002 by treating this as local-only storage with a manual sync target, not as an account or server. No network calls are introduced.
- Respect ADR 0003: undo stays in memory; file syncing must not persist the undo stack.
- Respect ADR 0004: no new per-block fields; `savedAt` is document-level metadata only.

## Testing Decisions

- Test observable behavior, not internals: footer status text, warning visibility, stored `localStorage` content, file content, and data surviving a reload. Do not assert on function names, call counts, or module shapes.
- One seam, at the storage boundary: the connect action resolves its picker through an overridable provider so a test can supply a fake file handle backed by memory. This is the highest seam and keeps the UI and storage module untouched by test-only branches in production paths.
- Drive the app through its real UI with the existing headless Chrome harness (Chrome DevTools Protocol, already proven against this app). Copy the harness into the repo as a test asset, parameterize the page URL, and run it against `./start` on localhost because the File System Access API is unavailable on `file://`.
- Cover: initial browser-only render; connect; status change; block logging reaching both stores; rapid double-click preserving the final count; reload restoring from `localStorage`; simulated write failure showing the paused warning and falling back; reconnect resuming writes; disconnect returning to browser-only; connecting an existing valid backup prompting for load-versus-overwrite; cancelling the picker leaving state unchanged; export and import unchanged.
- Prior art: the existing session's CDP harness already exercises practice flows (add course, log blocks, archive, day editor, dashboard, export, import, undo/redo, reload persistence). Reuse its snapshot helpers and assertion style.
- Keep the existing flow coverage green; this feature must not regress logging, archiving, undo, or import.

## Out of Scope

- Server-side file writes, changes to the `start` script, or any backend.
- Automatic multi-device sync, accounts, or cloud storage.
- Creating or locating the data file without a user gesture.
- Importing from the file on every read, or treating the file as the only store.
- A UI for browsing or merging two divergent histories beyond newest-wins and connect-time choice.
- Persisting undo/redo across sessions.
- Supporting browsers without the File System Access API; they keep today's behavior.
- Changing the study block model or introducing start times.

## Further Notes

- The previous attempt at this feature caused a blank screen. Root causes: the app was converted to ES modules, startup became async, and an init function called a nonexistent render function. The rollback then lost code because the folder had no git history. The repo now has a baseline commit; start from it.
- The File System Access API requires a secure context: `http://localhost` from `./start` works; opening `index.html` directly does not. The connect action must therefore be hidden or explained when unavailable.
- Permission can be revoked or the file moved between sessions. Treat that as a normal state (paused) rather than an error that blocks the app.
- Proposed seam for confirmation: a storage-namespace global whose picker can be overridden by a test hook. If the user prefers a different seam, decide before implementation.

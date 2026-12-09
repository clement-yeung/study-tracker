# 03: Restore the connection on reload and allow disconnect

**What to build:** After a reload the app quietly reconnects to the remembered data file when the browser still allows it, without showing a permission prompt. If the file has newer data than browser storage, the newer document wins. If permission was revoked or the file cannot be read, the app still renders from browser storage and shows a recoverable paused state. The user can disconnect and return to browser-only storage.

**Blocked by:** 02

**Status:** done

- [x] Reloading with a remembered file reconnects without a permission prompt.
- [x] Connected status and the file name are shown after a successful restore.
- [x] When both stores hold valid data, the newer saved-at timestamp wins and is rendered.
- [x] When permission is missing or revoked, the app renders browser storage and shows a file-paused state with a reconnect action.
- [x] When the remembered file is missing, unreadable, or invalid, browser storage is kept and the bad file is not overwritten silently.
- [x] Disconnecting returns the footer to browser-only status and stops further file writes.
- [x] After disconnecting, later changes still persist to browser storage, and the next reload does not reconnect.
- [x] The headless harness covers restore, permission-denied fallback, and disconnect.

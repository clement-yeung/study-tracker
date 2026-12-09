# 02: Connect a data file and mirror every change

**What to build:** From Manage courses the user connects a JSON data file. The app writes the current study data into it immediately, names the connected file in the footer, and from then on writes every change to both the file and browser storage. The file uses the same shape as an exported backup, so it doubles as one. Browsers without a file picker keep today's behaviour.

**Blocked by:** 01

**Status:** done

- [x] The connect action appears only when the browser supports choosing a local file; other browsers look and behave exactly as today.
- [x] Cancelling the file picker leaves data, status, and stored state unchanged.
- [x] Connecting creates or replaces the chosen file with pretty-printed current data in the exported-backup shape.
- [x] After connecting, the footer names the connected file; browser-only mode still reads as it does today.
- [x] Every change — logging and removing blocks, adding, renaming, recolouring, archiving, restoring and deleting courses, editing a day, clearing a day, and importing a backup — is reflected in both browser storage and the file.
- [x] The saved document carries a saved-at timestamp and a format version, and older timestamp-less backups still import successfully.
- [x] The data file can itself be imported through the existing import action.
- [x] A reload renders from browser storage and does not fail when a file connection existed.
- [x] The existing headless UI flow harness passes, with added checks for connect, cancel, and mirroring.

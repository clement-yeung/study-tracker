# Mirror study data to a user-chosen JSON file

`localStorage` remains the primary store and the source the app renders from at startup. The user can connect a JSON data file from Manage courses with one explicit gesture. After that, every change is written to both stores. This refines ADR 0002 rather than replacing it: storage is still local-only and single-user, with no account, server, or automatic multi-device sync. The file is a local sync target and backup that the user can keep in git or move with the filesystem.

The file uses the exported-backup shape and carries a top-level `savedAt` and `version`, so it can be imported through the existing backup action. Browser storage is written first, and the file write never blocks logging. Browsers without the File System Access API keep the browser-only behaviour.

The trade-off is a second local copy that can drift if a write fails or the file is moved between sessions. Keeping browser storage authoritative and surfacing file state separately is preferable to making the file a startup requirement or adding a server.

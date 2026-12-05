# Local-only storage with manual backup

All study data lives in the browser's `localStorage`; there is no account, server, or sync. The app provides JSON export and import so the user can back up or move the data manually. This keeps the app single-user and dependency-free, at the cost of no automatic multi-device sync and possible loss if browser storage is cleared without a backup.

# 05: Adopt an existing data file

**What to build:** When the user chooses a data file that already contains a valid study document, the app asks whether to load that file or overwrite it with the current data. Loading replaces the current data and is undoable, like an import. Overwriting keeps the current data. Cancelling changes nothing.

**Blocked by:** 02

**Status:** done

- [x] Choosing a file that already contains valid study data presents a load-versus-overwrite choice.
- [x] Loading the file replaces current data in both stores and can be undone.
- [x] Overwriting replaces the file's contents with the current data and leaves current data unchanged.
- [x] Cancelling the choice leaves both stores and the connection status unchanged.
- [x] Choosing a file that is not valid JSON shows a clear message and changes nothing.
- [x] A file produced by Export backup can be adopted directly.
- [x] The headless harness covers load, overwrite, cancel, and invalid-file paths.

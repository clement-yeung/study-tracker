# 04: Keep file writes correct under rapid changes and failures

**What to build:** Rapid block changes produce one correct final file instead of interleaved or truncated writes. When a file write fails, the app pauses file syncing, warns without blocking logging, keeps saving to browser storage, and lets the user reconnect and resume from the warning.

**Blocked by:** 03

**Status:** done

- [x] Several quick increments in a row leave the file with exactly the final count and valid JSON.
- [x] Pending writes are coalesced so only the newest state is written, never a partial document.
- [x] A failed write shows a warning, marks file sync as paused, and does not block the interface or browser-storage saves.
- [x] Reconnecting from the paused warning re-requests permission and writes the current data.
- [x] Repeated write failures do not produce unhandled rejections or console errors.
- [x] The headless harness covers rapid changes, a simulated write failure, and recovery.

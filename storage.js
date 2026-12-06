(function () {
  "use strict";

  const STORAGE_KEY = "study-tracker:v1";
  const DOCUMENT_VERSION = 2;
  const BROWSER_ONLY = "browser-only";
  const FILE_CONNECTED = "file-connected";

  let storageFailed = false;
  let mode = BROWSER_ONLY;
  let fileHandle = null;
  let lastSavedAt = null;
  let pendingWrite = null;
  let writing = false;

  function browserPickFile() {
    return window.showSaveFilePicker({
      suggestedName: "study-tracker.json",
      types: [{
        description: "Study Tracker data",
        accept: { "application/json": [".json"] }
      }]
    });
  }

  function isSupported() {
    return typeof window.StudyStorage.pickFile === "function";
  }

  function stamp(value, savedAt) {
    return {
      ...value,
      version: DOCUMENT_VERSION,
      savedAt: savedAt === undefined ? Date.now() : savedAt
    };
  }

  function serialize(savedDocument) {
    return JSON.stringify(savedDocument, null, 2);
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (error) {
      storageFailed = true;
      return null;
    }
  }

  function writeLocal(savedDocument) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(savedDocument));
      storageFailed = false;
      return true;
    } catch (error) {
      storageFailed = true;
      return false;
    }
  }

  function save(value) {
    const savedDocument = stamp(value);
    lastSavedAt = savedDocument.savedAt;
    writeLocal(savedDocument);
    if (mode === FILE_CONNECTED && fileHandle) {
      scheduleFileWrite(fileHandle, savedDocument);
    }
  }

  async function writeFile(handle, text) {
    const writable = await handle.createWritable();
    try {
      await writable.write(text);
    } finally {
      await writable.close();
    }
  }

  function scheduleFileWrite(handle, savedDocument) {
    pendingWrite = { handle, savedDocument };
    if (writing) return;
    writing = true;
    flushFileWrites();
  }

  async function flushFileWrites() {
    try {
      while (pendingWrite !== null) {
        const { handle, savedDocument } = pendingWrite;
        pendingWrite = null;
        await writeFile(handle, serialize(savedDocument));
      }
    } catch (error) {
      // Ticket 04 adds paused-state recovery. The next save retries the file.
    } finally {
      writing = false;
      if (pendingWrite !== null) {
        writing = true;
        flushFileWrites();
      }
    }
  }

  async function connect(value) {
    if (!isSupported()) return { ok: false, reason: "unsupported" };

    let handle;
    try {
      handle = await window.StudyStorage.pickFile();
    } catch (error) {
      if (error && error.name === "AbortError") {
        return { ok: false, reason: "cancelled" };
      }
      if (error && error.name === "NotAllowedError") {
        return { ok: false, reason: "failed", message: "File permission was not granted." };
      }
      return { ok: false, reason: "failed", message: "Could not open the file picker." };
    }

    if (!handle) return { ok: false, reason: "cancelled" };

    const savedDocument = stamp(value);
    try {
      await writeFile(handle, serialize(savedDocument));
    } catch (error) {
      return { ok: false, reason: "failed", message: "Could not write the data file." };
    }

    fileHandle = handle;
    lastSavedAt = savedDocument.savedAt;
    mode = FILE_CONNECTED;
    writeLocal(savedDocument);

    return { ok: true, fileName: handle.name || "data file" };
  }

  function exportDocument(value) {
    return stamp(value, lastSavedAt === null ? undefined : lastSavedAt);
  }

  function status() {
    return {
      mode,
      failed: storageFailed,
      supported: isSupported(),
      fileName: fileHandle ? fileHandle.name : null
    };
  }

  window.StudyStorage = {
    load,
    save,
    connect,
    exportDocument,
    status,
    isSupported,
    pickFile: typeof window.showSaveFilePicker === "function" ? browserPickFile : null
  };
})();

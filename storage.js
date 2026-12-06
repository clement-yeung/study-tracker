(function () {
  "use strict";

  const STORAGE_KEY = "study-tracker:v1";
  const DISCONNECTED_KEY = "study-tracker:file-disconnected";
  const DOCUMENT_VERSION = 2;
  const BROWSER_ONLY = "browser-only";
  const FILE_CONNECTED = "file-connected";
  const FILE_PAUSED = "file-paused";
  const PAUSED_PERMISSION = "permission";
  const PAUSED_INVALID = "invalid";
  const PAUSED_UNREADABLE = "unreadable";
  const PAUSED_WRITE = "write";
  const DATABASE_NAME = "study-tracker";
  const DATABASE_VERSION = 1;
  const HANDLE_STORE = "handles";
  const HANDLE_KEY = "data-file";

  let storageFailed = false;
  let mode = BROWSER_ONLY;
  let fileHandle = null;
  let lastSavedAt = null;
  let pausedReason = null;
  let pendingWrite = null;
  let writing = false;
  let restoring = false;
  let savedDuringRestore = false;
  let databasePromise = null;
  let writeFailureListener = null;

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
    return Boolean(window.StudyStorage) && typeof window.StudyStorage.pickFile === "function";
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

  function isDocument(value) {
    return Boolean(value)
      && typeof value === "object"
      && Array.isArray(value.courses)
      && Boolean(value.days)
      && typeof value.days === "object"
      && !Array.isArray(value.days);
  }

  function savedAtOf(document) {
    return document && typeof document === "object" && Number.isFinite(document.savedAt)
      ? document.savedAt
      : null;
  }

  async function readFileDocument(handle) {
    const file = await handle.getFile();
    const text = await file.text();
    return text.trim() === "" ? undefined : JSON.parse(text);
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

  function setDisconnected() {
    try {
      localStorage.setItem(DISCONNECTED_KEY, "1");
    } catch (error) {
      // The IndexedDB clear below is still the primary disconnect path.
    }
  }

  function clearDisconnected() {
    try {
      localStorage.removeItem(DISCONNECTED_KEY);
    } catch (error) {
      // The tombstone only matters when it can be read on a later load.
    }
  }

  function wasDisconnected() {
    try {
      return localStorage.getItem(DISCONNECTED_KEY) === "1";
    } catch (error) {
      return false;
    }
  }

  function save(value) {
    if (restoring) savedDuringRestore = true;
    const savedDocument = stamp(value);
    lastSavedAt = savedDocument.savedAt;
    writeLocal(savedDocument);
    if (mode === FILE_CONNECTED && fileHandle) {
      scheduleFileWrite(fileHandle, savedDocument);
    }
  }

  async function writeFile(handle, text) {
    let writable = null;
    try {
      writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
    } catch (error) {
      if (writable !== null) {
        try {
          await writable.abort();
        } catch (abortError) {
          // The original write failure is the useful one to report.
        }
      }
      throw error;
    }
  }

  function notifyWriteFailure() {
    if (writeFailureListener === null) return;
    try {
      writeFailureListener();
    } catch (error) {
      // A rendering listener must not stop persistence or recovery.
    }
  }

  function onWriteFailure(listener) {
    writeFailureListener = typeof listener === "function" ? listener : null;
  }

  function scheduleFileWrite(handle, savedDocument) {
    if (mode !== FILE_CONNECTED) return;
    pendingWrite = { handle, savedDocument };
    if (writing) return;
    writing = true;
    flushFileWrites();
  }

  async function flushFileWrites() {
    try {
      while (pendingWrite !== null) {
        if (mode !== FILE_CONNECTED) {
          pendingWrite = null;
          break;
        }
        const { handle, savedDocument } = pendingWrite;
        pendingWrite = null;
        await writeFile(handle, serialize(savedDocument));
      }
    } catch (error) {
      if (mode === FILE_CONNECTED) {
        pendingWrite = null;
        mode = FILE_PAUSED;
        pausedReason = PAUSED_WRITE;
        notifyWriteFailure();
      }
    } finally {
      writing = false;
      if (pendingWrite !== null && mode === FILE_CONNECTED) {
        writing = true;
        flushFileWrites();
      }
    }
  }

  async function openDatabaseNow() {
    if (!window.indexedDB) throw new Error("IndexedDB is not available.");

    return new Promise((resolve, reject) => {
      const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(HANDLE_STORE)) {
          database.createObjectStore(HANDLE_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open IndexedDB."));
    });
  }

  function openDatabase() {
    if (databasePromise === null) {
      databasePromise = openDatabaseNow().catch((error) => {
        databasePromise = null;
        throw error;
      });
    }
    return databasePromise;
  }

  function runHandleTransaction(transactionMode, operation) {
    return openDatabase().then((database) => new Promise((resolve, reject) => {
      const transaction = database.transaction(HANDLE_STORE, transactionMode);
      const request = operation(transaction.objectStore(HANDLE_STORE));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error || new Error("Could not update the stored file handle."));
      transaction.onabort = () => reject(transaction.error || new Error("Could not update the stored file handle."));
    }));
  }

  async function readStoredHandle() {
    const result = await runHandleTransaction("readonly", (store) => store.get(HANDLE_KEY));
    return result || null;
  }

  async function storeHandle(handle) {
    await runHandleTransaction("readwrite", (store) => store.put(handle, HANDLE_KEY));
  }

  async function clearStoredHandle() {
    await runHandleTransaction("readwrite", (store) => store.delete(HANDLE_KEY));
  }

  async function rememberConnection(handle, savedAt) {
    fileHandle = handle;
    lastSavedAt = savedAt;
    mode = FILE_CONNECTED;
    pausedReason = null;
    try {
      await storeHandle(handle);
      clearDisconnected();
    } catch (error) {
      // The connection still works for this session if the handle cannot be stored.
    }
  }

  async function activateConnection(handle, savedDocument) {
    writeLocal(savedDocument);
    await rememberConnection(handle, savedAtOf(savedDocument));
  }

  async function restore() {
    restoring = true;
    savedDuringRestore = false;
    try {
      if (wasDisconnected()) {
        try {
          await clearStoredHandle();
          clearDisconnected();
        } catch (error) {
          // Keep the tombstone so a stale handle cannot reconnect on a later load.
        }
        fileHandle = null;
        mode = BROWSER_ONLY;
        pausedReason = null;
        return { mode, fileName: null };
      }

      let handle = null;
      try {
        handle = await readStoredHandle();
      } catch (error) {
        handle = null;
      }

      if (!handle) {
        fileHandle = null;
        mode = BROWSER_ONLY;
        pausedReason = null;
        return { mode, fileName: null };
      }

      fileHandle = handle;
      const fileName = handle.name || "data file";

      let permission = "denied";
      try {
        permission = typeof handle.queryPermission === "function"
          ? await handle.queryPermission({ mode: "readwrite" })
          : "granted";
      } catch (error) {
        permission = "denied";
      }

      if (permission !== "granted") {
        mode = FILE_PAUSED;
        pausedReason = PAUSED_PERMISSION;
        return { mode, fileName };
      }

      let fileDocument = null;
      try {
        fileDocument = await readFileDocument(handle);
      } catch (error) {
        const unreadable = !(error instanceof SyntaxError);
        mode = FILE_PAUSED;
        pausedReason = unreadable ? PAUSED_UNREADABLE : PAUSED_INVALID;
        return { mode, fileName };
      }

      if (!isDocument(fileDocument)) {
        mode = FILE_PAUSED;
        pausedReason = PAUSED_INVALID;
        return { mode, fileName };
      }

      const localDocument = load();
      const localIsDocument = isDocument(localDocument);
      const fileSavedAt = savedAtOf(fileDocument);
      const localSavedAt = savedAtOf(localDocument);
      const fileIsNewer = !savedDuringRestore && (
        !localIsDocument
        || (fileSavedAt !== null && localSavedAt !== null && fileSavedAt > localSavedAt)
      );

      let adopted = false;
      if (fileIsNewer) {
        writeLocal(fileDocument);
        lastSavedAt = fileSavedAt;
        adopted = true;
      } else {
        lastSavedAt = localSavedAt;
      }

      mode = FILE_CONNECTED;
      pausedReason = null;
      return {
        mode,
        fileName,
        adopted,
        document: adopted ? fileDocument : null
      };
    } finally {
      restoring = false;
    }
  }

  async function connect(value, chooseExisting) {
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
    const fileName = handle.name || "data file";

    let fileDocument = null;
    try {
      const parsed = await readFileDocument(handle);
      if (parsed !== undefined && !isDocument(parsed)) {
        return { ok: false, reason: "invalid", message: "That file is not a Study Tracker data file. Choose one or an empty file." };
      }
      if (parsed !== undefined) fileDocument = parsed;
    } catch (error) {
      // A newly created file does not exist until it is first written.
      if (error instanceof SyntaxError) {
        return { ok: false, reason: "invalid", message: "That file is not valid JSON. Choose a Study Tracker file or an empty one." };
      }
      if (!error || error.name !== "NotFoundError") {
        return { ok: false, reason: "failed", message: "Could not read the data file." };
      }
    }

    if (fileDocument !== null) {
      const choice = typeof chooseExisting === "function"
        ? await chooseExisting({ fileName })
        : "cancel";
      if (choice === "cancel") return { ok: false, reason: "cancelled" };
      if (choice === "load") {
        await rememberConnection(handle, savedAtOf(fileDocument));
        return { ok: true, fileName, adopted: true, document: fileDocument };
      }
    }

    const savedDocument = stamp(value);
    try {
      await writeFile(handle, serialize(savedDocument));
    } catch (error) {
      return { ok: false, reason: "failed", message: "Could not write the data file." };
    }

    await activateConnection(handle, savedDocument);
    return { ok: true, fileName };
  }

  async function reconnect(value) {
    if (!fileHandle) {
      return { ok: false, reason: "missing", message: "No data file is remembered." };
    }

    let permission = "denied";
    try {
      permission = typeof fileHandle.requestPermission === "function"
        ? await fileHandle.requestPermission({ mode: "readwrite" })
        : "granted";
    } catch (error) {
      return { ok: false, reason: "failed", message: "Could not request file access." };
    }

    if (permission !== "granted") {
      mode = FILE_PAUSED;
      pausedReason = PAUSED_PERMISSION;
      return { ok: false, reason: "permission", message: "File permission was not granted." };
    }

    const savedDocument = stamp(value);
    try {
      await writeFile(fileHandle, serialize(savedDocument));
    } catch (error) {
      mode = FILE_PAUSED;
      pausedReason = PAUSED_WRITE;
      notifyWriteFailure();
      return { ok: false, reason: "failed", message: "Could not write the data file." };
    }

    await activateConnection(fileHandle, savedDocument);
    return { ok: true, fileName: fileHandle.name || "data file" };
  }

  async function disconnect() {
    pendingWrite = null;
    fileHandle = null;
    mode = BROWSER_ONLY;
    pausedReason = null;
    lastSavedAt = null;
    setDisconnected();
    try {
      await clearStoredHandle();
      clearDisconnected();
    } catch (error) {
      // Keep the tombstone so a later reload does not restore the stale handle.
    }
  }

  function exportDocument(value) {
    return stamp(value, lastSavedAt === null ? undefined : lastSavedAt);
  }

  function status() {
    return {
      mode,
      failed: storageFailed,
      supported: isSupported(),
      fileName: fileHandle ? fileHandle.name : null,
      pausedReason
    };
  }

  window.StudyStorage = {
    load,
    save,
    connect,
    reconnect,
    disconnect,
    restore,
    exportDocument,
    status,
    onWriteFailure,
    isSupported,
    pickFile: typeof window.showSaveFilePicker === "function" ? browserPickFile : null
  };
})();

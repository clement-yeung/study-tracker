import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const appPort = Number(process.env.STUDY_TRACKER_PORT || 8145);
const debugPort = Number(process.env.CDP_PORT || 9335);
const pageUrl = process.env.STUDY_TRACKER_URL || `http://127.0.0.1:${appPort}/`;
const chromePath = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function formatBlocks(blocks) {
  const minutes = blocks * 30;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  if (rest === 0) return `${hours}h`;
  return `${hours}h ${rest}m`;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(pageUrl);
      if (response.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`Study Tracker did not start at ${pageUrl}`);
}

const server = spawn(join(repoRoot, "start"), [String(appPort)], {
  cwd: repoRoot,
  env: { ...process.env, NO_OPEN: "1" },
  stdio: "ignore"
});

const profile = mkdtempSync(join(tmpdir(), "study-tracker-flow-"));
const downloadsDir = join(profile, "downloads");
mkdirSync(downloadsDir, { recursive: true });
let chrome;
let ws;

try {
  await waitForServer();

  chrome = spawn(chromePath, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    pageUrl
  ], { stdio: "ignore" });

  const targets = await (async () => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        const list = await response.json();
        const page = list.find((target) => target.type === "page");
        if (page) return page;
      } catch {}
      await sleep(100);
    }
    throw new Error("Chrome debugging target did not appear");
  })();

  ws = new WebSocket(targets.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const errors = [];
  const consoleErrors = [];

  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    if (message.method === "Runtime.exceptionThrown") {
      errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || "exception");
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      consoleErrors.push(message.params.args.map((arg) => arg.value || arg.description).join(" "));
    }
  });

  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "evaluation failed");
    }
    return result.result.value;
  }

  async function waitReady() {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const state = await evaluate("({ ready: document.readyState, href: location.href })");
      if (state.ready === "complete" && state.href.startsWith(pageUrl)) return;
      await sleep(100);
    }
    throw new Error("Page did not load");
  }

  async function waitFor(expression, label) {
    let last = null;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      try {
        last = await evaluate(expression);
        if (last) return last;
      } catch {}
      await sleep(50);
    }
    throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
  }

  async function reloadPage() {
    await evaluate("location.reload()");
    await sleep(250);
    await waitReady();
  }

  async function readDataFile() {
    return readNamedFile("study-data.json");
  }

  async function readNamedFile(name) {
    return evaluate(`(async () => {
      try {
        const root = await navigator.storage.getDirectory();
        const handle = await root.getFileHandle(${JSON.stringify(name)});
        return await (await handle.getFile()).text();
      } catch {
        return '';
      }
    })()`);
  }

  async function writeDataFile(text) {
    return writeNamedFile("study-data.json", text);
  }

  async function writeNamedFile(name, text) {
    await evaluate(`(async () => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(${JSON.stringify(name)}, { create: true });
      const writable = await handle.createWritable();
      await writable.write(${JSON.stringify(text)});
      await writable.close();
    })()`);
  }

  async function waitForExportDownload() {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const names = readdirSync(downloadsDir).filter((name) => name.endsWith(".json"));
      for (const name of names) {
        try {
          const text = readFileSync(join(downloadsDir, name), "utf8");
          JSON.parse(text);
          return text;
        } catch {}
      }
      await sleep(50);
    }
    throw new Error("Export download did not appear");
  }

  async function useFilePicker(name) {
    await evaluate(`(async () => {
      const root = await navigator.storage.getDirectory();
      window.__pickedFileHandle = await root.getFileHandle(${JSON.stringify(name)});
      window.StudyStorage.pickFile = () => Promise.resolve(window.__pickedFileHandle);
    })()`);
  }

  async function chooseAdoption(choice) {
    await waitFor("Boolean(document.querySelector('#adopt-dialog')?.open)", "adoption dialog");
    await evaluate(`document.querySelector('#adopt-dialog [data-choice="${choice}"]').click()`);
    await waitFor("!document.querySelector('#adopt-dialog')?.open", "adoption dialog close");
  }

  async function assertMirroredFile(name, label) {
    let state = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      state = await readMirror(name);
      if (state.local && state.file && state.same) break;
      await sleep(50);
    }
    assert(state.local, `${label}: browser storage has no study document`);
    assert(state.file, `${label}: ${name} has no study document`);
    assert(state.local.version === 2, `${label}: browser storage document version is ${state.local.version}`);
    assert(typeof state.local.savedAt === "number", `${label}: browser storage document has no savedAt`);
    assert(state.file.version === 2, `${label}: ${name} document version is ${state.file.version}`);
    assert(typeof state.file.savedAt === "number", `${label}: ${name} document has no savedAt`);
    assert(state.same, `${label}: browser storage and ${name} diverged`);
    return state;
  }

  await send("Runtime.enable");
  await send("Page.enable");
  // Keep exports out of the user's real Downloads folder; the profile is deleted at the end.
  await send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadsDir });
  await waitReady();

  // Start from empty browser storage so the flow is deterministic.
  await evaluate("localStorage.clear()");
  await reloadPage();

  const snapshot = `(() => ({
    total: document.querySelector('.summary strong')?.textContent.trim(),
    summarySub: document.querySelector('.summary-sub')?.textContent.trim(),
    empty: document.querySelector('.empty-state h2')?.textContent.trim(),
    activeRows: [...document.querySelectorAll('.ledger tbody tr:not(.ledger-total)')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
    sidebarRows: [...document.querySelectorAll('.sidebar .course-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
    toast: document.querySelector('.toast')?.textContent.replace(/\\s+/g, ' ').trim(),
    manageRows: [...document.querySelectorAll('.course-manage-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
    formError: document.querySelector('.form-error')?.textContent.trim(),
    dayTotal: document.querySelector('.day-total')?.textContent.replace(/\\s+/g, ' ').trim(),
    dayRows: [...document.querySelectorAll('.day-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
    storageWarning: document.querySelector('.storage-warning')?.textContent.trim(),
    dayDialogOpen: document.querySelector('#day-dialog')?.open,
    manageDialogOpen: document.querySelector('#manage-dialog')?.open,
    adoptDialogOpen: document.querySelector('#adopt-dialog')?.open,
    adoptText: document.querySelector('#adopt-dialog')?.textContent.replace(/\\s+/g, ' ').trim(),
    connectAction: Boolean(document.querySelector('[data-action="connect-file"]')),
    reconnectAction: Boolean(document.querySelector('[data-action="reconnect-file"]')),
    disconnectAction: Boolean(document.querySelector('[data-action="disconnect-file"]')),
    manageFooter: document.querySelector('.dialog-foot .muted')?.textContent.trim()
  }))()`;

  function mirrorExpression(name) {
    return `(async () => {
      let fileText = '';
      try {
        const root = await navigator.storage.getDirectory();
        const handle = await root.getFileHandle(${JSON.stringify(name)});
        fileText = await (await handle.getFile()).text();
      } catch {}
      let file = null;
      try { file = fileText ? JSON.parse(fileText) : null; } catch {}
      let local = null;
      try { local = window.StudyStorage.load(); } catch {}
      return {
        fileText,
        file,
        local,
        same: Boolean(file && local) && JSON.stringify(file) === JSON.stringify(local)
      };
    })()`;
  }

  async function readMirror(name) {
    return evaluate(mirrorExpression(name));
  }

  async function assertMirrored(label) {
    const state = await assertMirroredFile("study-data.json", label);
    return state;
  }

  const results = {};
  results.initial = await evaluate(snapshot);
  assert(results.initial.empty === "Start with a course", "App did not render the empty state");

  // Add a course.
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await evaluate(`(() => {
    const input = document.querySelector('[data-field="new-course-name"]');
    input.value = 'Mathematics';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form').querySelector('button[type="submit"]').click();
  })()`);
  await sleep(100);
  results.addedMath = await evaluate(snapshot);
  assert(results.addedMath.manageRows.some((row) => row.includes("Mathematics")), "Mathematics was not added");

  // Add a second course, reject a duplicate, then rename it.
  await evaluate(`(() => {
    document.querySelector('[data-action="pick-new-color"][data-color="#14b8a6"]').click();
    const input = document.querySelector('[data-field="new-course-name"]');
    input.value = 'Biology';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form').querySelector('button[type="submit"]').click();
  })()`);
  await sleep(100);
  await evaluate(`(() => {
    const input = document.querySelector('[data-field="new-course-name"]');
    input.value = 'mathematics';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form').querySelector('button[type="submit"]').click();
  })()`);
  await sleep(100);
  results.duplicateRejected = await evaluate(snapshot);
  assert(results.duplicateRejected.formError === "That course name is already used.", "Duplicate course name was not rejected");

  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.course-manage-row')];
    rows.find((row) => row.textContent.includes('Biology')).querySelector('[data-action="start-edit"]').click();
  })()`);
  await sleep(80);
  await evaluate(`(() => {
    document.querySelector('[data-action="pick-edit-color"][data-color="#f59e0b"]').click();
    const input = document.querySelector('[data-field="edit-course-name"]');
    input.value = 'Bio';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form').querySelector('button[type="submit"]').click();
  })()`);
  await sleep(100);
  results.renamed = await evaluate(snapshot);
  assert(results.renamed.manageRows.some((row) => row.includes("Bio")), "Course rename did not stick");

  // Add a third course, then verify manual/A–Z order, keyboard reorder, undo/redo, and reload persistence.
  await evaluate(`(() => {
    const input = document.querySelector('[data-field="new-course-name"]');
    input.value = 'Chemistry';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form').querySelector('button[type="submit"]').click();
  })()`);
  await sleep(100);

  const manageActiveNames = `(() => [...document.querySelectorAll('.course-manage-row')]
    .filter((row) => row.dataset.courseStatus === 'active')
    .map((row) => row.querySelector('.course-manage-name > span:nth-child(2)')?.textContent.trim()))()`;
  const sidebarNames = `(() => [...document.querySelectorAll('.sidebar .course-name span:last-child')]
    .map((span) => span.textContent.trim()))()`;
  const assertOrder = (actual, expected, message) => {
    assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${actual}`);
  };

  results.addedChemistry = await evaluate(manageActiveNames);
  assertOrder(results.addedChemistry, ["Mathematics", "Bio", "Chemistry"], "New course did not land at the end");

  await evaluate("document.querySelector('[data-action=\"manage-sort\"][data-sort=\"az\"]').click()");
  await sleep(80);
  results.manageAz = await evaluate(manageActiveNames);
  assertOrder(results.manageAz, ["Bio", "Chemistry", "Mathematics"], "A–Z order was wrong");

  await evaluate("document.querySelector('[data-action=\"manage-sort\"][data-sort=\"manual\"]').click()");
  await sleep(80);
  results.manageManual = await evaluate(manageActiveNames);
  assertOrder(results.manageManual, ["Mathematics", "Bio", "Chemistry"], "Manual order did not survive A–Z");

  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.course-manage-row')];
    const handle = rows.find((row) => row.textContent.includes('Chemistry')).querySelector('[data-reorder-handle]');
    const target = rows.find((row) => row.textContent.includes('Mathematics'));
    const data = new DataTransfer();
    handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }));
    const rect = target.getBoundingClientRect();
    const clientY = rect.top + rect.height * 0.25;
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data, clientY }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientY }));
  })()`);
  await sleep(100);
  results.dragged = await evaluate(manageActiveNames);
  assertOrder(results.dragged, ["Chemistry", "Mathematics", "Bio"], "Drag reorder failed");

  await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))");
  await sleep(100);
  results.dragUndone = await evaluate(manageActiveNames);
  assertOrder(results.dragUndone, ["Mathematics", "Bio", "Chemistry"], "Drag undo did not restore the order");

  // Regression: a keyboard lift must not survive undo or data replacement.
  await evaluate(`(() => {
    const input = document.querySelector('[data-field="new-course-name"]');
    input.value = 'Temp';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form').querySelector('button[type="submit"]').click();
  })()`);
  await sleep(100);
  await evaluate(`(() => {
    const key = (element, value) => element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
    let handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Temp'))
      .querySelector('[data-reorder-handle]');
    handle.focus();
    key(handle, ' ');
    handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Temp'))
      .querySelector('[data-reorder-handle]');
    key(handle, 'ArrowUp');
    handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Temp'))
      .querySelector('[data-reorder-handle]');
    key(handle, 'ArrowUp');
    handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Temp'))
      .querySelector('[data-reorder-handle]');
    key(handle, 'Enter');
  })()`);
  await sleep(100);
  results.tempReordered = await evaluate(manageActiveNames);
  assertOrder(results.tempReordered, ["Mathematics", "Temp", "Bio", "Chemistry"], "Temp was not moved to the middle");

  await evaluate("window.confirm = () => true");
  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Temp'))
      .querySelector('[data-action="delete-course"]').click();
  })()`);
  await sleep(100);
  results.tempDeleted = await evaluate(manageActiveNames);
  assertOrder(results.tempDeleted, ["Mathematics", "Bio", "Chemistry"], "Temp was not deleted");

  await evaluate(`(() => {
    const handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Mathematics'))
      .querySelector('[data-reorder-handle]');
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  })()`);
  await sleep(50);
  await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))");
  await sleep(100);
  results.staleLiftUndone = await evaluate(manageActiveNames);
  assertOrder(results.staleLiftUndone, ["Mathematics", "Temp", "Bio", "Chemistry"], "Undo did not restore Temp to its middle slot");

  await evaluate(`(() => {
    const handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Mathematics'))
      .querySelector('[data-reorder-handle]');
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await sleep(100);
  results.staleLiftAfterEnter = await evaluate(manageActiveNames);
  assertOrder(results.staleLiftAfterEnter, ["Mathematics", "Temp", "Bio", "Chemistry"], "A stale lift corrupted the order");

  await evaluate(`(() => {
    const handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Mathematics'))
      .querySelector('[data-reorder-handle]');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  })()`);
  await sleep(50);
  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Temp'))
      .querySelector('[data-action="delete-course"]').click();
  })()`);
  await sleep(100);
  results.tempCleaned = await evaluate(manageActiveNames);
  assertOrder(results.tempCleaned, ["Mathematics", "Bio", "Chemistry"], "Temp cleanup failed");

  await evaluate(`(() => {
    const key = (element, value) => element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
    let handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Chemistry'))
      .querySelector('[data-reorder-handle]');
    handle.focus();
    key(handle, ' ');
    handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Chemistry'))
      .querySelector('[data-reorder-handle]');
    key(handle, 'ArrowUp');
    handle = [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Chemistry'))
      .querySelector('[data-reorder-handle]');
    key(handle, 'Enter');
  })()`);
  await sleep(100);
  results.reordered = await evaluate(manageActiveNames);
  assertOrder(results.reordered, ["Mathematics", "Chemistry", "Bio"], "Keyboard reorder failed");
  results.reorderedSidebar = await evaluate(sidebarNames);
  assertOrder(results.reorderedSidebar, ["Mathematics", "Chemistry", "Bio"], "Sidebar did not follow reorder");
  results.reorderToast = await evaluate("document.querySelector('.toast')?.textContent.replace(/\\s+/g, ' ').trim()");
  assert(results.reorderToast?.includes("Course order updated"), "Reorder did not report success");

  await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))");
  await sleep(100);
  results.reorderUndone = await evaluate(manageActiveNames);
  assertOrder(results.reorderUndone, ["Mathematics", "Bio", "Chemistry"], "Undo did not restore the order");

  await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true }))");
  await sleep(100);
  results.reorderRedone = await evaluate(manageActiveNames);
  assertOrder(results.reorderRedone, ["Mathematics", "Chemistry", "Bio"], "Redo did not restore the order");

  await reloadPage();
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(100);
  results.reorderReloaded = await evaluate(manageActiveNames);
  assertOrder(results.reorderReloaded, ["Mathematics", "Chemistry", "Bio"], "Reload lost the order");

  await send("Emulation.setDeviceMetricsOverride", { width: 480, height: 900, deviceScaleFactor: 1, mobile: true });
  await sleep(100);
  results.mobileHandleDisplay = await evaluate("getComputedStyle(document.querySelector('[data-reorder-handle]')).display");
  assert(results.mobileHandleDisplay === "none", `Reorder handle was visible on mobile: ${results.mobileHandleDisplay}`);
  await send("Emulation.clearDeviceMetricsOverride");
  await sleep(100);

  results.mixedSeed = await evaluate(`(() => {
    const doc = sanitizeData({
      courses: [
        { id: 'alpha', name: 'Alpha', color: '#6366f1', status: 'active', createdAt: 300, sortOrder: 0 },
        { id: 'beta', name: 'Beta', color: '#14b8a6', status: 'active', createdAt: 100 },
        { id: 'gamma', name: 'Gamma', color: '#f59e0b', status: 'active', createdAt: 200, sortOrder: 1 }
      ],
      days: {}
    });
    return doc.courses.slice().sort((a, b) => a.sortOrder - b.sortOrder).map((course) => course.name);
  })()`);
  assertOrder(results.mixedSeed, ["Beta", "Alpha", "Gamma"], "Mixed order seeding did not place the missing course by createdAt");

  // Without a file picker the connect action stays hidden and the footer reads as before.
  await evaluate("window.StudyStorage.pickFile = null");
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(100);
  results.unsupportedBrowser = await evaluate(snapshot);
  assert(!results.unsupportedBrowser.connectAction, "Connect action appeared without a file picker");
  assert(results.unsupportedBrowser.manageFooter?.endsWith("blocks saved in this browser"), "Browser-only footer changed");

  // Supply a real file handle through the storage boundary's picker seam.
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    window.__realFileHandle = await root.getFileHandle('study-data.json', { create: true });
    window.StudyStorage.pickFile = () => Promise.resolve(window.__realFileHandle);
  })()`);
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(100);
  results.supportedBrowser = await evaluate(snapshot);
  assert(results.supportedBrowser.connectAction, "Connect action did not appear with a file picker");

  // Cancelling the picker changes nothing.
  const beforeCancel = await evaluate(`({
    stored: localStorage.getItem('study-tracker:v1'),
    footer: document.querySelector('.dialog-foot .muted')?.textContent.trim()
  })`);
  beforeCancel.file = await readDataFile();
  await evaluate(`window.StudyStorage.pickFile = async () => {
    const error = new Error('cancelled');
    error.name = 'AbortError';
    throw error;
  }`);
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await sleep(150);
  const afterCancel = await evaluate(`({
    stored: localStorage.getItem('study-tracker:v1'),
    footer: document.querySelector('.dialog-foot .muted')?.textContent.trim()
  })`);
  afterCancel.file = await readDataFile();
  assert(afterCancel.stored === beforeCancel.stored, "Cancelling the picker changed browser storage");
  assert(afterCancel.file === beforeCancel.file, "Cancelling the picker wrote the file");
  assert(afterCancel.footer === beforeCancel.footer, "Cancelling the picker changed the footer");

  // Connecting writes the current data immediately and names the file in the footer.
  await evaluate("window.StudyStorage.pickFile = () => Promise.resolve(window.__realFileHandle)");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await sleep(200);
  results.connected = await evaluate(snapshot);
  assert(!results.connected.connectAction, "Connect action still appeared after connecting");
  assert(results.connected.manageFooter?.includes("study-data.json"), `Footer did not name the connected file: ${results.connected.manageFooter}`);
  const connectedState = await readMirror("study-data.json");
  assert(connectedState.fileText.startsWith("{\n  "), "Connected file is not pretty-printed JSON");
  assert(connectedState.fileText === JSON.stringify(connectedState.file, null, 2), "Connected file is not the exported-backup shape");
  assert(connectedState.same, "Connecting did not write the current data to both stores");
  assert(connectedState.local.courses.find((course) => course.name === "Bio")?.color === "#f59e0b", "Course recolour did not persist");
  await assertMirrored("after connect");

  // Log blocks, archive a course, and delete an empty course with undo/redo.
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await evaluate("document.querySelector('[data-action=\"log-block\"]').click()");
  await sleep(80);
  await evaluate(`(() => {
    [...document.querySelectorAll('[data-action="log-block"]')]
      .find((button) => button.getAttribute('aria-label').includes('Bio'))
      .click();
  })()`);
  await sleep(80);
  results.logged = await evaluate(snapshot);
  assert(results.logged.total === "1h", `Expected 1h after two blocks, got ${results.logged.total}`);
  await assertMirrored("after logging blocks");

  await evaluate(`(() => {
    [...document.querySelectorAll('[data-action="remove-block"]')]
      .find((button) => button.getAttribute('aria-label').includes('Mathematics'))
      .click();
  })()`);
  await sleep(80);
  results.removedBlock = await evaluate(snapshot);
  assert(results.removedBlock.total === "30m", `Expected 30m after removing a block, got ${results.removedBlock.total}`);
  await assertMirrored("after removing a block");

  await evaluate(`(() => {
    [...document.querySelectorAll('[data-action="log-block"]')]
      .find((button) => button.getAttribute('aria-label').includes('Mathematics'))
      .click();
  })()`);
  await sleep(80);
  results.reloggedBlock = await evaluate(snapshot);
  assert(results.reloggedBlock.total === "1h", `Expected 1h after re-adding the block, got ${results.reloggedBlock.total}`);
  await assertMirrored("after re-adding a block");

  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(60);
  results.beforeArchiveOrder = await evaluate(manageActiveNames);
  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Bio'))
      .querySelector('[data-action="archive-course"]').click();
  })()`);
  await sleep(100);
  results.archived = await evaluate(snapshot);
  assert(results.archived.manageRows.some((row) => row.includes("Bio") && row.includes("Archived")), "Course was not archived");
  results.archivedOrder = await evaluate(manageActiveNames);
  assertOrder(results.archivedOrder, ["Mathematics", "Chemistry"], "Archiving left a gap");
  await assertMirrored("after archiving a course");

  await reloadPage();
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(100);

  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Bio'))
      .querySelector('[data-action="restore-course"]').click();
  })()`);
  await sleep(100);
  results.restoredCourse = await evaluate(snapshot);
  assert(!results.restoredCourse.manageRows.some((row) => row.includes("Bio") && row.includes("Archived")), "Course was not restored");
  results.restoredOrder = await evaluate(manageActiveNames);
  assertOrder(results.restoredOrder, results.beforeArchiveOrder, "Restore did not return Bio to its previous slot");
  await assertMirrored("after restoring a course");

  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Chemistry'))
      .querySelector('[data-action="archive-course"]').click();
  })()`);
  await sleep(100);
  results.middleArchivedOrder = await evaluate(manageActiveNames);
  assertOrder(results.middleArchivedOrder, ["Mathematics", "Bio"], "Archiving a middle course left a gap");

  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Chemistry'))
      .querySelector('[data-action="restore-course"]').click();
  })()`);
  await sleep(100);
  results.middleRestoredOrder = await evaluate(manageActiveNames);
  assertOrder(results.middleRestoredOrder, ["Mathematics", "Chemistry", "Bio"], "Restore did not return a middle course to its previous slot");
  await assertMirrored("after restoring a middle course");

  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Chemistry'))
      .querySelector('[data-action="archive-course"]').click();
  })()`);
  await sleep(100);
  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Bio'))
      .querySelector('[data-action="archive-course"]').click();
  })()`);
  await sleep(100);
  results.twoArchivedOrder = await evaluate(manageActiveNames);
  assertOrder(results.twoArchivedOrder, ["Mathematics"], "Archiving two courses left active rows behind");

  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Chemistry'))
      .querySelector('[data-action="restore-course"]').click();
  })()`);
  await sleep(100);
  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Bio'))
      .querySelector('[data-action="restore-course"]').click();
  })()`);
  await sleep(100);
  results.twoRestoredOrder = await evaluate(manageActiveNames);
  assertOrder(results.twoRestoredOrder, ["Mathematics", "Chemistry", "Bio"], "Restoring two archived courses did not preserve their relative slots");
  await assertMirrored("after restoring two archived courses");

  await evaluate(`(() => {
    const input = document.querySelector('[data-field="new-course-name"]');
    input.value = 'History';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.closest('form').querySelector('button[type="submit"]').click();
  })()`);
  await sleep(100);
  await evaluate("window.confirm = () => true");
  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('History'))
      .querySelector('[data-action="delete-course"]').click();
  })()`);
  await sleep(100);
  results.deletedEmptyCourse = await evaluate(snapshot);
  assert(!results.deletedEmptyCourse.manageRows.some((row) => row.includes("History")), "Empty course was not deleted");

  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))`);
  await sleep(100);
  results.undoDelete = await evaluate(snapshot);
  assert(results.undoDelete.manageRows.some((row) => row.includes("History")), "Undo did not restore the deleted course");

  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true }))`);
  await sleep(100);
  results.redoDelete = await evaluate(snapshot);
  assert(!results.redoDelete.manageRows.some((row) => row.includes("History")), "Redo did not delete the course again");
  await assertMirrored("after delete, undo, and redo");

  // Edit a day and clear it.
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await evaluate("document.querySelector('.mini-day.is-today').click()");
  await sleep(80);
  await evaluate(`(() => {
    [...document.querySelectorAll('.day-row')]
      .find((row) => row.textContent.includes('Mathematics'))
      .querySelector('[data-action="day-inc"]').click();
  })()`);
  await sleep(80);
  results.dayIncremented = await evaluate(snapshot);
  assert(results.dayIncremented.dayTotal.includes("3 blocks"), `Expected 3 blocks in day editor, got ${results.dayIncremented.dayTotal}`);
  await assertMirrored("after editing a day");

  await evaluate("window.confirm = () => true");
  await evaluate("document.querySelector('[data-action=\"clear-day\"]').click()");
  await sleep(100);
  results.dayCleared = await evaluate(snapshot);
  assert(results.dayCleared.dayTotal.includes("0 blocks"), `Expected cleared day, got ${results.dayCleared.dayTotal}`);
  await assertMirrored("after clearing a day");

  // Log yesterday, then today, and check the dashboard.
  await evaluate("document.querySelector('[data-action=\"close-day\"]').click()");
  await sleep(60);
  await evaluate("document.querySelectorAll('.mini-day')[1].click()");
  await sleep(80);
  await evaluate(`(() => {
    [...document.querySelectorAll('.day-row')]
      .find((row) => row.textContent.includes('Mathematics'))
      .querySelector('[data-action="day-inc"]').click();
  })()`);
  await sleep(80);
  await evaluate("document.querySelector('[data-action=\"close-day\"]').click()");
  await sleep(60);
  await evaluate("document.querySelector('[data-action=\"log-block\"]').click()");
  await sleep(80);
  await assertMirrored("after logging yesterday and today");
  await evaluate("document.querySelector('[data-action=\"tab\"][data-tab=\"dashboard\"]').click()");
  await sleep(100);
  results.dashboard = await evaluate(`(() => ({
    stats: [...document.querySelectorAll('.stat-card')].map((card) => card.textContent.replace(/\\s+/g, ' ').trim()),
    heatmapCells: document.querySelectorAll('.heatmap-cell').length,
    historyRows: document.querySelectorAll('.history-row').length,
    breakdown: [...document.querySelectorAll('.breakdown-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim())
  }))()`);
  assert(results.dashboard.heatmapCells === 28, "Dashboard heatmap did not render 28 days");
  assert(results.dashboard.stats.length === 4, "Dashboard stats did not render");

  // Export, then import a replacement backup.
  await evaluate("document.querySelector('[data-action=\"tab\"][data-tab=\"today\"]').click()");
  await sleep(60);
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(60);
  await evaluate("document.querySelector('[data-action=\"export-data\"]').click()");
  await sleep(100);
  results.exported = await evaluate(snapshot);
  assert(results.exported.toast?.includes("Backup downloaded"), "Export did not report success");
  const exportedBackupText = await waitForExportDownload();
  const exportedBackup = JSON.parse(exportedBackupText);

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const backup = {
    version: 1,
    courses: [
      { id: "course-chem", name: "Chemistry", color: "#3b82f6", status: "active", createdAt: 100 },
      { id: "course-phys", name: "Physics", color: "#f43f5e", status: "archived", createdAt: 200 }
    ],
    days: {
      [today]: { "course-chem": 2, "course-phys": 1 }
    }
  };
  await evaluate(`(() => {
    const file = new File([${JSON.stringify(JSON.stringify(backup))}], 'backup.json', { type: 'application/json' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector('#import-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(300);
  results.imported = await evaluate(snapshot);
  assert(results.imported.total === "1h 30m", `Expected imported total 1h 30m, got ${results.imported.total}`);
  await assertMirrored("after importing a timestamp-less backup");

  // The connected data file is itself a valid backup.
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('study-data.json');
    const text = await (await handle.getFile()).text();
    const file = new File([text], 'study-data.json', { type: 'application/json' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector('#import-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(300);
  results.reimportedFile = await evaluate(snapshot);
  assert(results.reimportedFile.total === "1h 30m", `Expected data-file import total 1h 30m, got ${results.reimportedFile.total}`);
  assert(results.reimportedFile.toast?.includes("Backup imported"), "Data file was not accepted by the import action");
  await assertMirrored("after importing the data file");

  // Reload and confirm the file connection and imported document restore.
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await reloadPage();
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('.dialog-foot .muted')?.textContent.includes('study-data.json'))",
    "restored file footer"
  );
  results.afterReload = await evaluate(snapshot);
  assert(results.afterReload.total === "1h 30m", `Expected reloaded total 1h 30m, got ${results.afterReload.total}`);
  assert(results.afterReload.activeRows.some((row) => row.includes("Chemistry")), "Reloaded data did not render Chemistry");
  assert(results.afterReload.activeRows.some((row) => row.includes("Physics") && row.includes("Archived")), "Reloaded data did not render archived Physics");
  assert(results.afterReload.manageFooter?.includes("study-data.json"), `Restored footer did not name the file: ${results.afterReload.manageFooter}`);
  assert(!results.afterReload.connectAction, "Connect action appeared after restoring the file");
  assert(results.afterReload.disconnectAction, "Disconnect action is missing after restoring the file");
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);

  // When the file has the newer saved-at timestamp, it wins on restore.
  const localBeforeFileWins = await evaluate("StudyStorage.load()");
  const fileDocument = JSON.parse(await readDataFile());
  fileDocument.savedAt = Math.max(fileDocument.savedAt || 0, localBeforeFileWins.savedAt || 0) + 10000;
  fileDocument.courses.push({
    id: "course-file-winner",
    name: "File Winner",
    color: "#65a30d",
    status: "active",
    createdAt: Date.now() + 1
  });
  await writeDataFile(JSON.stringify(fileDocument, null, 2));
  await reloadPage();
  await waitFor(
    "Boolean([...document.querySelectorAll('.ledger tbody tr')].find((row) => row.textContent.includes('File Winner')))",
    "newer file document"
  );
  results.afterFileWins = await evaluate(snapshot);
  assert(results.afterFileWins.activeRows.some((row) => row.includes("File Winner")), "Newer file document was not rendered");
  const adoptedLocal = await evaluate("StudyStorage.load()");
  assert(adoptedLocal.savedAt === fileDocument.savedAt, "Newer file savedAt was not adopted into browser storage");
  assert(adoptedLocal.courses.some((course) => course.name === "File Winner"), "Newer file courses were not adopted");

  // Missing permission keeps browser data and shows the paused state with reconnect.
  const permissionScript = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const proto = FileSystemFileHandle.prototype;
      const originalQuery = proto.queryPermission;
      const originalRequest = proto.requestPermission;
      proto.queryPermission = function (options) {
        if (sessionStorage.getItem('study-deny-file-permission') === '1') return Promise.resolve('denied');
        return originalQuery.call(this, options);
      };
      proto.requestPermission = function (options) {
        if (sessionStorage.getItem('study-deny-file-permission') === '1') return Promise.resolve('denied');
        return originalRequest.call(this, options);
      };
    })();`
  });
  await evaluate("sessionStorage.setItem('study-deny-file-permission', '1')");
  await reloadPage();
  await waitFor(
    "Boolean(document.querySelector('.storage-warning')?.textContent.includes('paused'))",
    "paused warning"
  );
  results.permissionDenied = await evaluate(snapshot);
  assert(results.permissionDenied.activeRows.some((row) => row.includes("File Winner")), "Browser data did not render while file permission was denied");
  assert(results.permissionDenied.reconnectAction, "Paused state has no reconnect action");
  assert(results.permissionDenied.storageWarning?.includes("paused"), `Paused warning missing: ${results.permissionDenied.storageWarning}`);
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('.dialog-foot .muted')?.textContent.includes('study-data.json'))",
    "paused footer"
  );
  results.permissionDeniedManage = await evaluate(snapshot);
  assert(results.permissionDeniedManage.manageFooter?.includes("study-data.json"), `Paused footer did not name the file: ${results.permissionDeniedManage.manageFooter}`);
  assert(results.permissionDeniedManage.reconnectAction, "Paused footer has no reconnect action");
  assert(results.permissionDeniedManage.disconnectAction, "Paused footer has no disconnect action");

  // Reconnecting after permission is restored resumes file sync.
  await evaluate("sessionStorage.removeItem('study-deny-file-permission')");
  await evaluate("document.querySelector('[data-action=\"reconnect-file\"]').click()");
  await waitFor(
    "!document.querySelector('.storage-warning') && Boolean(document.querySelector('.dialog-foot .muted')?.textContent.includes('and in study-data.json'))",
    "reconnected footer"
  );
  results.reconnected = await evaluate(snapshot);
  assert(!results.reconnected.storageWarning, `Paused warning remained after reconnect: ${results.reconnected.storageWarning}`);
  assert(results.reconnected.manageFooter?.includes("study-data.json"), `Reconnected footer did not name the file: ${results.reconnected.manageFooter}`);
  await assertMirrored("after reconnect");
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: permissionScript.identifier });

  // Several quick changes settle on one valid file with exactly the final count.
  const totalBlocksExpression = `((doc) => {
    if (!doc || !doc.days) return -1;
    return Object.values(doc.days).reduce(
      (total, day) => total + Object.values(day).reduce((sum, count) => sum + Number(count || 0), 0),
      0
    );
  })`;
  const beforeRapid = await evaluate(`(() => {
    const local = window.StudyStorage.load();
    return { blocks: ${totalBlocksExpression}(local) };
  })()`);
  const rapidClicks = 7;
  const expectedRapidBlocks = beforeRapid.blocks + rapidClicks;
  await evaluate(`(() => {
    for (let index = 0; index < ${rapidClicks}; index += 1) {
      const button = [...document.querySelectorAll('[data-action="log-block"]')]
        .find((element) => element.getAttribute('aria-label').includes('Chemistry'));
      if (!button) throw new Error('Chemistry log button is missing');
      button.click();
    }
  })()`);
  const rapidResult = await waitFor(`(async () => {
    let file = null;
    try {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle('study-data.json');
      file = JSON.parse(await (await handle.getFile()).text());
    } catch {
      return null;
    }
    const local = window.StudyStorage.load();
    if (${totalBlocksExpression}(file) !== ${expectedRapidBlocks}) return null;
    if (${totalBlocksExpression}(local) !== ${expectedRapidBlocks}) return null;
    return { file, local };
  })()`, "rapid changes to reach the data file");
  assert(rapidResult.file.version === 2, "Rapid changes left a malformed data file");
  await assertMirrored("after rapid changes");
  results.rapidChanges = await evaluate(snapshot);
  const expectedRapidLabel = formatBlocks(expectedRapidBlocks);
  assert(results.rapidChanges.total === expectedRapidLabel, `Rapid changes rendered ${results.rapidChanges.total}, expected ${expectedRapidLabel}`);

  // Supply a failing handle through the storage boundary's picker seam. It delegates
  // to the real file until told to fail, so failures still exercise the real file.
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    const real = await root.getFileHandle('study-data.json');
    window.__failureFileHandle = {
      name: real.name,
      queryPermission: (options) => real.queryPermission(options),
      requestPermission: (options) => {
        if (sessionStorage.getItem('study-deny-reconnect') === '1') {
          return Promise.resolve('denied');
        }
        return real.requestPermission(options);
      },
      getFile: () => real.getFile(),
      createWritable: async (...args) => {
        const failure = sessionStorage.getItem('study-fail-file-write');
        if (failure === 'create') {
          throw new Error('simulated createWritable failure');
        }
        const writable = await real.createWritable(...args);
        if (failure !== 'write' && failure !== 'close') return writable;
        return {
          write: async (text) => {
            if (failure === 'write') {
              await writable.write(text.slice(0, Math.max(1, Math.floor(text.length / 2))));
              throw new Error('simulated write failure');
            }
            return writable.write(text);
          },
          close: async () => {
            if (failure === 'close') throw new Error('simulated close failure');
            return writable.close();
          },
          abort: () => writable.abort()
        };
      }
    };
    window.StudyStorage.pickFile = () => Promise.resolve(window.__failureFileHandle);
    sessionStorage.setItem('study-fail-file-write', '0');
    sessionStorage.removeItem('study-deny-reconnect');
  })()`);
  await evaluate("document.querySelector('[data-action=\"disconnect-file\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('[data-action=\"connect-file\"]'))",
    "browser-only before connecting the failing handle"
  );
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await chooseAdoption("overwrite");
  await waitFor(
    "Boolean(document.querySelector('.dialog-foot .muted')?.textContent.includes('and in study-data.json'))",
    "failing handle connected through the UI"
  );
  await evaluate("sessionStorage.setItem('study-fail-file-write', 'write')");
  const writeProbe = `(async () => {
    let fileText = '';
    try {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle('study-data.json');
      fileText = await (await handle.getFile()).text();
    } catch {}
    const local = window.StudyStorage.load();
    return {
      warning: document.querySelector('.storage-warning')?.textContent.replace(/\\s+/g, ' ').trim(),
      footer: document.querySelector('.dialog-foot .muted')?.textContent.replace(/\\s+/g, ' ').trim(),
      localBlocks: ${totalBlocksExpression}(local),
      localSavedAt: local.savedAt,
      fileText
    };
  })()`;
  const beforeWriteFailure = await evaluate(writeProbe);
  await sleep(20);
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('[data-action="log-block"]')]
      .find((element) => element.getAttribute('aria-label').includes('Chemistry'));
    button.click();
  })()`);
  await waitFor(
    "Boolean(document.querySelector('.storage-warning')?.textContent.includes('could not be written'))",
    "write failure warning"
  );
  const writeFailure = await evaluate(writeProbe);
  assert(writeFailure.warning?.includes("could not be written"), `Write failure warning missing: ${writeFailure.warning}`);
  assert(writeFailure.footer?.includes("study-data.json needs reconnecting"), `Write failure footer did not show paused sync: ${writeFailure.footer}`);
  assert(writeFailure.localBlocks === beforeWriteFailure.localBlocks + 1, "Write failure did not save the change in the browser");
  assert(writeFailure.localSavedAt > beforeWriteFailure.localSavedAt, "Write failure did not update the browser save time");
  assert(writeFailure.fileText === beforeWriteFailure.fileText, "Write failure changed the data file");

  // Logging continues while paused, and repeated failed reconnects stay contained.
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('[data-action="log-block"]')]
      .find((element) => element.getAttribute('aria-label').includes('Chemistry'));
    button.click();
  })()`);
  await sleep(100);
  const duringWritePause = await evaluate(writeProbe);
  assert(duringWritePause.localBlocks === beforeWriteFailure.localBlocks + 2, "Logging was blocked while file sync was paused");
  assert(duringWritePause.warning?.includes("could not be written"), "Paused write warning disappeared after more logging");
  assert(duringWritePause.fileText === beforeWriteFailure.fileText, "Paused file sync still wrote the data file");

  for (const failure of ["create", "close"]) {
    await evaluate(`sessionStorage.setItem('study-fail-file-write', '${failure}')`);
    await evaluate("document.querySelector('[data-action=\"reconnect-file\"]').click()");
    await sleep(150);
  }
  const repeatedWriteFailure = await evaluate(`(() => ({
    warning: document.querySelector('.storage-warning')?.textContent.replace(/\\s+/g, ' ').trim()
  }))()`);
  assert(repeatedWriteFailure.warning?.includes("could not be written"), "Repeated write failures hid the warning");

  // Reconnecting asks for permission again, then writes the current data and resumes.
  await evaluate("sessionStorage.setItem('study-fail-file-write', '0')");
  await evaluate("sessionStorage.setItem('study-deny-reconnect', '1')");
  await evaluate("document.querySelector('[data-action=\"reconnect-file\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('.storage-warning')?.textContent.includes('File access'))",
    "permission re-request warning"
  );
  const deniedRecovery = await evaluate(writeProbe);
  assert(deniedRecovery.warning?.includes("File access"), "Reconnecting did not request file permission again");
  assert(deniedRecovery.fileText === beforeWriteFailure.fileText, "Denied recovery changed the data file");
  assert(deniedRecovery.localBlocks === beforeWriteFailure.localBlocks + 2, "Denied recovery lost browser data");

  await evaluate("sessionStorage.removeItem('study-deny-reconnect')");
  await evaluate("document.querySelector('[data-action=\"reconnect-file\"]').click()");
  await waitFor("!document.querySelector('.storage-warning')", "write failure recovery");
  await assertMirrored("after recovering from a write failure");
  const recoveredWrite = await evaluate(`(() => {
    const local = window.StudyStorage.load();
    return {
      total: document.querySelector('.summary strong')?.textContent.trim(),
      footer: document.querySelector('.dialog-foot .muted')?.textContent.replace(/\\s+/g, ' ').trim(),
      blocks: ${totalBlocksExpression}(local)
    };
  })()`);
  assert(recoveredWrite.blocks === beforeWriteFailure.localBlocks + 2, "Recovery did not write the current data");
  assert(recoveredWrite.footer?.includes("and in study-data.json"), `Recovery footer did not show file sync resumed: ${recoveredWrite.footer}`);

  // Restore a real remembered handle for the remaining reload scenarios.
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    window.__restoreFileHandle = await root.getFileHandle('study-data.json');
  })()`);
  await evaluate("document.querySelector('[data-action=\"disconnect-file\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('[data-action=\"connect-file\"]'))",
    "browser-only before restoring the real handle"
  );
  await evaluate("window.StudyStorage.pickFile = () => Promise.resolve(window.__restoreFileHandle)");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await chooseAdoption("overwrite");
  await waitFor(
    "Boolean(document.querySelector('.dialog-foot .muted')?.textContent.includes('and in study-data.json'))",
    "real handle restored"
  );
  await assertMirrored("after restoring the real file handle");

  assert(errors.length === 0, `Write failures leaked runtime errors: ${errors.join("; ")}`);
  assert(consoleErrors.length === 0, `Write failures leaked console errors: ${consoleErrors.join("; ")}`);

  // An invalid remembered file is left untouched and falls back to browser data.
  const invalidText = "{ not valid json";
  await writeDataFile(invalidText);
  await reloadPage();
  await waitFor(
    "Boolean(document.querySelector('.storage-warning')?.textContent.includes('valid study data'))",
    "invalid file warning"
  );
  results.invalidFile = await evaluate(snapshot);
  assert(results.invalidFile.activeRows.some((row) => row.includes("File Winner")), "Invalid file did not fall back to browser data");
  assert((await readDataFile()) === invalidText, "Invalid file was overwritten during restore");
  await evaluate("document.querySelector('[data-action=\"reconnect-file\"]').click()");
  await waitFor("!document.querySelector('.storage-warning')", "invalid file recovery");
  await assertMirrored("after recovering from an invalid file");

  // Reset to the imported baseline so the disconnect scenario starts from known data.
  await evaluate("window.confirm = () => true");
  await evaluate(`(() => {
    const file = new File([${JSON.stringify(JSON.stringify(backup))}], 'backup.json', { type: 'application/json' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector('#import-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(300);
  await assertMirrored("after resetting to the imported baseline");

  // Disconnecting returns to browser-only and stops further file writes.
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(100);
  await evaluate("document.querySelector('[data-action=\"disconnect-file\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('.dialog-foot .muted')?.textContent.endsWith('blocks saved in this browser'))",
    "browser-only footer"
  );
  results.disconnected = await evaluate(snapshot);
  assert(results.disconnected.connectAction, "Browser-only mode did not offer a new file connection");
  assert(!results.disconnected.disconnectAction, "Disconnect action remained after disconnecting");
  assert(results.disconnected.manageFooter?.endsWith("blocks saved in this browser"), `Browser-only footer changed: ${results.disconnected.manageFooter}`);
  const localBeforeDisconnectChange = await evaluate("StudyStorage.load()");
  const fileBeforeDisconnectChange = await readDataFile();
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await evaluate(`(() => {
    [...document.querySelectorAll('[data-action="log-block"]')]
      .find((button) => button.getAttribute('aria-label').includes('Chemistry'))
      .click();
  })()`);
  await sleep(150);
  const localAfterDisconnectChange = await evaluate("StudyStorage.load()");
  assert(localAfterDisconnectChange.savedAt > localBeforeDisconnectChange.savedAt, "Change after disconnect did not persist to browser storage");
  assert((await readDataFile()) === fileBeforeDisconnectChange, "Change after disconnect still wrote the file");
  await reloadPage();
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('.dialog-foot .muted')?.textContent.endsWith('blocks saved in this browser'))",
    "browser-only footer after reload"
  );
  results.afterDisconnectReload = await evaluate(snapshot);
  assert(results.afterDisconnectReload.total === "2h", `Expected 2h after disconnect and reload, got ${results.afterDisconnectReload.total}`);
  assert(!results.afterDisconnectReload.reconnectAction, "Reconnect action appeared after disconnect reload");
  assert(!results.afterDisconnectReload.manageFooter?.includes("study-data.json"), "Reload reconnected after disconnect");

  // Adoption scenarios start from the browser-only baseline left by the disconnect flow.
  const baselineBeforeAdoption = await evaluate(`({
    total: document.querySelector('.summary strong')?.textContent.trim(),
    stored: localStorage.getItem('study-tracker:v1'),
    footer: document.querySelector('.dialog-foot .muted')?.textContent.trim()
  })`);
  assert(baselineBeforeAdoption.total === "2h", `Adoption baseline expected 2h, got ${baselineBeforeAdoption.total}`);
  const baselineParsed = JSON.parse(baselineBeforeAdoption.stored);

  const adoptionDocument = {
    version: 2,
    savedAt: Date.now() + 60000,
    courses: [
      { id: "course-adopted", name: "Adopted", color: "#a855f7", status: "active", createdAt: 100 }
    ],
    days: {
      [today]: { "course-adopted": 3 }
    }
  };

  // Cancelling the load-versus-overwrite choice changes nothing.
  await writeNamedFile("adopt-cancel.json", JSON.stringify(adoptionDocument, null, 2));
  await useFilePicker("adopt-cancel.json");
  const cancelFileBefore = await readNamedFile("adopt-cancel.json");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await chooseAdoption("cancel");
  await sleep(100);
  results.adoptionCancelled = await evaluate(snapshot);
  assert(!results.adoptionCancelled.adoptDialogOpen, "Adoption choice stayed open after cancelling");
  assert(results.adoptionCancelled.connectAction, "Cancelling the choice connected the file");
  assert(!results.adoptionCancelled.disconnectAction, "Cancelling the choice changed the connection status");
  assert(results.adoptionCancelled.manageFooter === baselineBeforeAdoption.footer, `Cancelling the choice changed the footer: ${results.adoptionCancelled.manageFooter}`);
  assert(
    (await evaluate("localStorage.getItem('study-tracker:v1')")) === baselineBeforeAdoption.stored,
    "Cancelling the choice changed browser storage"
  );
  assert((await readNamedFile("adopt-cancel.json")) === cancelFileBefore, "Cancelling the choice wrote the file");

  // Closing the choice without a button (Escape or backdrop) also leaves everything unchanged.
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await waitFor("Boolean(document.querySelector('#adopt-dialog')?.open)", "close-path adoption dialog");
  await evaluate("document.querySelector('#adopt-dialog').close()");
  await waitFor("!document.querySelector('#adopt-dialog')?.open", "close-path adoption dialog close");
  await sleep(100);
  const afterCloseCancel = await evaluate(snapshot);
  assert(afterCloseCancel.connectAction, "Closing the choice connected the file");
  assert(!afterCloseCancel.disconnectAction, "Closing the choice changed the connection status");
  assert(afterCloseCancel.manageFooter === baselineBeforeAdoption.footer, "Closing the choice changed the footer");
  assert(
    (await evaluate("localStorage.getItem('study-tracker:v1')")) === baselineBeforeAdoption.stored,
    "Closing the choice changed browser storage"
  );
  assert((await readNamedFile("adopt-cancel.json")) === cancelFileBefore, "Closing the choice wrote the file");

  // A file that is not valid JSON is reported and left untouched.
  const invalidAdoptionText = "{ this is not json";
  await writeNamedFile("adopt-invalid.json", invalidAdoptionText);
  await useFilePicker("adopt-invalid.json");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('.toast')?.textContent.includes('not valid JSON'))",
    "invalid adoption message"
  );
  results.adoptionInvalid = await evaluate(snapshot);
  assert(!results.adoptionInvalid.adoptDialogOpen, "Invalid file opened the load-versus-overwrite choice");
  assert(results.adoptionInvalid.connectAction, "Invalid file connected");
  assert(
    (await evaluate("localStorage.getItem('study-tracker:v1')")) === baselineBeforeAdoption.stored,
    "Invalid file changed browser storage"
  );
  assert((await readNamedFile("adopt-invalid.json")) === invalidAdoptionText, "Invalid file was overwritten");

  // Valid JSON that is not a study document is refused rather than silently overwritten.
  const nonStudyText = '{"hello":"world"}';
  await writeNamedFile("adopt-non-study.json", nonStudyText);
  await useFilePicker("adopt-non-study.json");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('.toast')?.textContent.includes('not a Study Tracker data file'))",
    "non-study adoption message"
  );
  results.adoptionNonStudy = await evaluate(snapshot);
  assert(!results.adoptionNonStudy.adoptDialogOpen, "Non-study file opened the load-versus-overwrite choice");
  assert(results.adoptionNonStudy.connectAction, "Non-study file connected");
  assert(
    (await evaluate("localStorage.getItem('study-tracker:v1')")) === baselineBeforeAdoption.stored,
    "Non-study file changed browser storage"
  );
  assert((await readNamedFile("adopt-non-study.json")) === nonStudyText, "Non-study file was overwritten");

  // A valid existing file offers both choices; overwriting replaces it with the current data.
  await writeNamedFile("adopt-overwrite.json", JSON.stringify(adoptionDocument, null, 2));
  await useFilePicker("adopt-overwrite.json");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await waitFor("Boolean(document.querySelector('#adopt-dialog')?.open)", "overwrite adoption dialog");
  const overwriteChoice = await evaluate(snapshot);
  assert(overwriteChoice.adoptText?.includes("adopt-overwrite.json"), `Choice did not name the file: ${overwriteChoice.adoptText}`);
  assert(overwriteChoice.adoptText?.includes("Load"), `Choice did not offer loading: ${overwriteChoice.adoptText}`);
  assert(overwriteChoice.adoptText?.includes("Overwrite"), `Choice did not offer overwriting: ${overwriteChoice.adoptText}`);
  await evaluate("document.querySelector('#adopt-dialog [data-choice=\"overwrite\"]').click()");
  await waitFor("!document.querySelector('#adopt-dialog')?.open", "overwrite adoption close");
  await waitFor(
    "Boolean(document.querySelector('.dialog-foot .muted')?.textContent.includes('adopt-overwrite.json'))",
    "overwrite adoption footer"
  );
  results.adoptionOverwrite = await evaluate(snapshot);
  assert(results.adoptionOverwrite.total === "2h", `Overwrite changed current data: ${results.adoptionOverwrite.total}`);
  assert(!results.adoptionOverwrite.manageRows.some((row) => row.includes("Adopted")), "Overwrite adopted the file's data");
  const overwrittenLocal = await evaluate("StudyStorage.load()");
  assert(
    JSON.stringify(overwrittenLocal.courses) === JSON.stringify(baselineParsed.courses),
    "Overwrite changed the current courses"
  );
  assert(
    JSON.stringify(overwrittenLocal.days) === JSON.stringify(baselineParsed.days),
    "Overwrite changed the current days"
  );
  await assertMirroredFile("adopt-overwrite.json", "after overwriting an existing file");

  await evaluate("document.querySelector('[data-action=\"disconnect-file\"]').click()");
  await waitFor(
    "Boolean(document.querySelector('[data-action=\"connect-file\"]'))",
    "browser-only before adopting a backup"
  );

  // An exported backup can be adopted directly, replacing both stores; undo restores the prior data.
  await writeNamedFile("adopt-export.json", exportedBackupText);
  const exportedBlocks = Object.values(exportedBackup.days?.[today] || {}).reduce(
    (sum, count) => sum + Number(count || 0),
    0
  );
  const exportedTotal = formatBlocks(exportedBlocks);
  await useFilePicker("adopt-export.json");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await chooseAdoption("load");
  await waitFor(
    `document.querySelector('.summary strong')?.textContent.trim() === ${JSON.stringify(exportedTotal)}`,
    `adopted export total ${exportedTotal}`
  );
  results.adoptionLoad = await evaluate(snapshot);
  assert(results.adoptionLoad.manageFooter?.includes("adopt-export.json"), `Adopted footer did not name the export file: ${results.adoptionLoad.manageFooter}`);
  const adoptedState = await assertMirroredFile("adopt-export.json", "after adopting an exported backup");
  assert(
    JSON.stringify(adoptedState.local.courses) === JSON.stringify(exportedBackup.courses),
    "Adopted export courses did not replace the current data"
  );
  assert(results.adoptionLoad.total === exportedTotal, `Adopted export rendered ${results.adoptionLoad.total}, expected ${exportedTotal}`);

  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))`);
  await waitFor(
    "document.querySelector('.summary strong')?.textContent.trim() === '2h'",
    "undo of adopted export"
  );
  const undoneState = await assertMirroredFile("adopt-export.json", "after undoing the adopted export");
  assert(
    JSON.stringify(undoneState.local.courses) === JSON.stringify(baselineParsed.courses),
    "Undo did not restore the pre-adoption courses"
  );
  assert(
    JSON.stringify(undoneState.local.days) === JSON.stringify(baselineParsed.days),
    "Undo did not restore the pre-adoption days"
  );

  results.errors = errors;
  results.consoleErrors = consoleErrors;

  assert(errors.length === 0, `Runtime errors: ${errors.join("; ")}`);
  assert(consoleErrors.length === 0, `Console errors: ${consoleErrors.join("; ")}`);

  console.log(JSON.stringify(results, null, 2));
  console.log("UI flow passed.");
} finally {
  if (ws) ws.close();
  if (chrome) chrome.kill("SIGKILL");
  server.kill("SIGTERM");
  await sleep(200);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

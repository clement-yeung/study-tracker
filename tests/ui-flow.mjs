import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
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

  await send("Runtime.enable");
  await send("Page.enable");
  await waitReady();

  // Start from empty browser storage so the flow is deterministic.
  await evaluate("localStorage.clear(); location.reload();");
  await sleep(250);
  await waitReady();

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
    connectAction: Boolean(document.querySelector('[data-action="connect-file"]')),
    manageFooter: document.querySelector('.dialog-foot .muted')?.textContent.trim()
  }))()`;

  const mirror = `(() => {
    const fileText = window.__file ? window.__file.content : '';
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

  async function assertMirrored(label) {
    const state = await evaluate(mirror);
    assert(state.local, `${label}: browser storage has no study document`);
    assert(state.file, `${label}: data file has no study document`);
    assert(state.local.version === 2, `${label}: browser storage document version is ${state.local.version}`);
    assert(typeof state.local.savedAt === "number", `${label}: browser storage document has no savedAt`);
    assert(state.file.version === 2, `${label}: data file document version is ${state.file.version}`);
    assert(typeof state.file.savedAt === "number", `${label}: data file document has no savedAt`);
    assert(state.same, `${label}: browser storage and data file diverged`);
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

  // Without a file picker the connect action stays hidden and the footer reads as before.
  await evaluate("window.StudyStorage.pickFile = null");
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await evaluate("document.querySelector('[data-action=\"open-manage\"]').click()");
  await sleep(100);
  results.unsupportedBrowser = await evaluate(snapshot);
  assert(!results.unsupportedBrowser.connectAction, "Connect action appeared without a file picker");
  assert(results.unsupportedBrowser.manageFooter?.endsWith("blocks saved in this browser"), "Browser-only footer changed");

  // Supply a fake file handle through the storage boundary's picker seam.
  await evaluate(`(() => {
    window.__file = { name: 'study-data.json', content: '' };
    window.__fileHandle = {
      name: 'study-data.json',
      async createWritable() {
        return {
          async write(text) { window.__file.content = text; },
          async close() {}
        };
      }
    };
    window.StudyStorage.pickFile = () => Promise.resolve(window.__fileHandle);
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
    file: window.__file.content,
    footer: document.querySelector('.dialog-foot .muted')?.textContent.trim()
  })`);
  await evaluate(`window.StudyStorage.pickFile = async () => {
    const error = new Error('cancelled');
    error.name = 'AbortError';
    throw error;
  }`);
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await sleep(150);
  const afterCancel = await evaluate(`({
    stored: localStorage.getItem('study-tracker:v1'),
    file: window.__file.content,
    footer: document.querySelector('.dialog-foot .muted')?.textContent.trim()
  })`);
  assert(afterCancel.stored === beforeCancel.stored, "Cancelling the picker changed browser storage");
  assert(afterCancel.file === beforeCancel.file, "Cancelling the picker wrote the file");
  assert(afterCancel.footer === beforeCancel.footer, "Cancelling the picker changed the footer");

  // Connecting writes the current data immediately and names the file in the footer.
  await evaluate("window.StudyStorage.pickFile = () => Promise.resolve(window.__fileHandle)");
  await evaluate("document.querySelector('[data-action=\"connect-file\"]').click()");
  await sleep(200);
  results.connected = await evaluate(snapshot);
  assert(!results.connected.connectAction, "Connect action still appeared after connecting");
  assert(results.connected.manageFooter?.includes("study-data.json"), `Footer did not name the connected file: ${results.connected.manageFooter}`);
  const connectedState = await evaluate(mirror);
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
  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Bio'))
      .querySelector('[data-action="archive-course"]').click();
  })()`);
  await sleep(100);
  results.archived = await evaluate(snapshot);
  assert(results.archived.manageRows.some((row) => row.includes("Bio") && row.includes("Archived")), "Course was not archived");
  await assertMirrored("after archiving a course");

  await evaluate(`(() => {
    [...document.querySelectorAll('.course-manage-row')]
      .find((row) => row.textContent.includes('Bio'))
      .querySelector('[data-action="restore-course"]').click();
  })()`);
  await sleep(100);
  results.restoredCourse = await evaluate(snapshot);
  assert(!results.restoredCourse.manageRows.some((row) => row.includes("Bio") && row.includes("Archived")), "Course was not restored");
  await assertMirrored("after restoring a course");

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
  await evaluate(`(() => {
    const file = new File([window.__file.content], 'study-data.json', { type: 'application/json' });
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

  // Reload and confirm the imported document persists.
  await evaluate("document.querySelector('[data-action=\"close-manage\"]').click()");
  await sleep(80);
  await evaluate("location.reload()");
  await sleep(250);
  await waitReady();
  results.afterReload = await evaluate(snapshot);
  assert(results.afterReload.total === "1h 30m", `Expected reloaded total 1h 30m, got ${results.afterReload.total}`);
  assert(results.afterReload.activeRows.some((row) => row.includes("Chemistry")), "Reloaded data did not render Chemistry");
  assert(results.afterReload.activeRows.some((row) => row.includes("Physics") && row.includes("Archived")), "Reloaded data did not render archived Physics");
  results.afterReloadStorage = await evaluate("StudyStorage.status()");
  assert(results.afterReloadStorage.mode === "browser-only", `Reload left a broken file connection state: ${results.afterReloadStorage.mode}`);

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

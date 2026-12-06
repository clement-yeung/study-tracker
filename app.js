const PALETTE = [
  "#6366f1", "#14b8a6", "#f59e0b", "#f43f5e",
  "#3b82f6", "#a855f7", "#65a30d", "#f97316"
];
const MAX_UNDO = 100;

const appRoot = document.getElementById("app");
const toastRoot = document.getElementById("toast-root");
const manageDialog = document.getElementById("manage-dialog");
const manageContent = document.getElementById("manage-content");
const dayDialog = document.getElementById("day-dialog");
const dayContent = document.getElementById("day-content");
const adoptDialog = document.getElementById("adopt-dialog");
const adoptContent = document.getElementById("adopt-content");
const importInput = document.getElementById("import-input");

const ui = {
  tab: readTab(),
  dashboardFilter: "all",
  editingCourseId: null,
  editingName: "",
  editingColor: null,
  newCourseName: "",
  newCourseColor: PALETTE[0],
  manageError: null,
  manageSort: "manual",
  manageKeyboard: null,
  manageDrag: null,
  dayDate: null
};

let data = loadData();
let undoStack = [];
let redoStack = [];
let toastTimer = null;
let lastDayKey = todayKey();

ui.newCourseColor = nextColor();

/* Date and format helpers */

function dateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDateKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function addDays(date, amount) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  next.setHours(0, 0, 0, 0);
  return next;
}

function todayKey() {
  return dateKey(new Date());
}

function isValidDateKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key))) return false;
  return dateKey(parseDateKey(key)) === key;
}

function formatMinutes(minutes) {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours === 0) return `${rest}m`;
  if (rest === 0) return `${hours}h`;
  return `${hours}h ${rest}m`;
}

function formatDuration(blocks) {
  return formatMinutes(blocks * 30);
}

function formatDateLong(date) {
  const options = { weekday: "long", month: "long", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function formatDateShort(key) {
  const date = parseDateKey(key);
  const options = { weekday: "short", month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function formatWeekdayShort(key) {
  return new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(parseDateKey(key));
}

function formatDayNumber(key) {
  return parseDateKey(key).getDate();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function isHexColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || ""));
}

/* Course and block helpers */

function emptyData() {
  return { version: 2, savedAt: null, courses: [], days: {} };
}

function sortByCreated(a, b) {
  return (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name);
}

function sortByOrder(a, b) {
  const aOrder = Number.isFinite(a.sortOrder) ? a.sortOrder : Number.POSITIVE_INFINITY;
  const bOrder = Number.isFinite(b.sortOrder) ? b.sortOrder : Number.POSITIVE_INFINITY;
  return aOrder - bOrder || a.name.localeCompare(b.name);
}

function sortByName(a, b) {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

function sortActiveThenArchived(a, b) {
  if (a.status !== b.status) return a.status === "active" ? -1 : 1;
  return sortByOrder(a, b);
}

function activeCourses() {
  return data.courses.filter((course) => course.status === "active").sort(sortByOrder);
}

function archivedCourses() {
  return data.courses.filter((course) => course.status === "archived").sort(sortByOrder);
}

function nextCourseSortOrder() {
  const max = data.courses.reduce((value, course) =>
    Number.isFinite(course.sortOrder) ? Math.max(value, course.sortOrder) : value, -1);
  return max + 1;
}

function applyActiveOrder(order) {
  const all = [...data.courses].sort(sortByOrder);
  const activeById = new Map(
    all.filter((course) => course.status === "active").map((course) => [course.id, course])
  );
  const ordered = [];

  order.forEach((courseId) => {
    const course = activeById.get(courseId);
    if (!course) return;
    ordered.push(course);
    activeById.delete(courseId);
  });
  activeById.forEach((course) => ordered.push(course));

  let next = 0;
  const result = all.map((course) => {
    if (course.status !== "active") return course;
    return ordered[next++];
  });
  result.forEach((course, index) => { course.sortOrder = index; });
  return true;
}

function manageCoursesForView(courses) {
  return ui.manageSort === "az" ? [...courses].sort(sortByName) : courses;
}

function manageActiveCourses() {
  const active = activeCourses();
  if (!ui.manageKeyboard) return manageCoursesForView(active);

  const rank = new Map(ui.manageKeyboard.order.map((courseId, index) => [courseId, index]));
  return [...active].sort((a, b) => {
    const aRank = rank.has(a.id) ? rank.get(a.id) : Number.POSITIVE_INFINITY;
    const bRank = rank.has(b.id) ? rank.get(b.id) : Number.POSITIVE_INFINITY;
    return aRank - bRank || a.name.localeCompare(b.name);
  });
}

function manageArchivedCourses() {
  return manageCoursesForView(archivedCourses());
}

function canReorderActive() {
  return ui.manageSort === "manual" && !ui.editingCourseId && activeCourses().length > 1;
}

function resetManageInteraction() {
  ui.manageKeyboard = null;
  ui.manageDrag = null;
}

function courseById(courseId) {
  return data.courses.find((course) => course.id === courseId);
}

function countsFor(date) {
  return data.days[date] || {};
}

function countFor(date, courseId) {
  return countsFor(date)[courseId] || 0;
}

function dayBlocks(date) {
  const counts = data.days[date];
  if (!counts) return 0;
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

function courseBlocks(courseId) {
  return Object.values(data.days).reduce((sum, counts) => sum + (counts[courseId] || 0), 0);
}

function courseBlocksInRange(courseId, keys) {
  return keys.reduce((sum, key) => sum + countFor(key, courseId), 0);
}

function addBlock(date, courseId) {
  if (!courseById(courseId)) return false;
  if (!data.days[date]) data.days[date] = {};
  data.days[date][courseId] = (data.days[date][courseId] || 0) + 1;
  return true;
}

function removeBlock(date, courseId) {
  const counts = data.days[date];
  if (!counts || !counts[courseId]) return false;
  counts[courseId] -= 1;
  if (counts[courseId] === 0) delete counts[courseId];
  if (Object.keys(counts).length === 0) delete data.days[date];
  return true;
}

function clearDay(date) {
  if (!data.days[date]) return false;
  delete data.days[date];
  return true;
}

function addCourse(name, color) {
  data.courses.push({
    id: makeId(),
    name,
    color,
    status: "active",
    createdAt: Date.now(),
    sortOrder: nextCourseSortOrder()
  });
  return true;
}

function updateCourse(courseId, name, color) {
  const course = courseById(courseId);
  if (!course) return false;
  if (course.name === name && course.color === color) return false;
  course.name = name;
  course.color = color;
  return true;
}

function setCourseStatus(courseId, status) {
  const course = courseById(courseId);
  if (!course || course.status === status) return false;
  course.status = status;
  return true;
}

function deleteCourse(courseId) {
  if (courseBlocks(courseId) > 0) return false;
  const index = data.courses.findIndex((course) => course.id === courseId);
  if (index === -1) return false;
  data.courses.splice(index, 1);
  return true;
}

function makeId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `course_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function nextColor() {
  const used = new Set(data.courses.map((course) => String(course.color).toLowerCase()));
  return PALETTE.find((color) => !used.has(color.toLowerCase())) || PALETTE[data.courses.length % PALETTE.length];
}

function lastNDays(count) {
  const now = new Date();
  return Array.from({ length: count }, (_, index) =>
    dateKey(addDays(now, index - (count - 1)))
  );
}

function lastNDaysDesc(count) {
  const now = new Date();
  return Array.from({ length: count }, (_, index) =>
    dateKey(addDays(now, -index))
  );
}

function historyKeys() {
  const keys = new Set(lastNDaysDesc(14));
  Object.keys(data.days).forEach((key) => {
    if (isValidDateKey(key)) keys.add(key);
  });
  return [...keys].sort().reverse();
}

function currentStreak() {
  const today = todayKey();
  const startOffset = dayBlocks(today) > 0 ? 0 : 1;
  let streak = 0;
  for (let index = startOffset; index < 36500; index += 1) {
    const key = dateKey(addDays(new Date(), -index));
    if (dayBlocks(key) > 0) streak += 1;
    else break;
  }
  return streak;
}

function totalBlocks() {
  return Object.values(data.days).reduce((sum, counts) =>
    sum + Object.values(counts).reduce((daySum, count) => daySum + count, 0), 0);
}

/* Persistence */

function seedCourseOrder(courses) {
  const ordered = courses
    .filter((course) => Number.isFinite(course.sortOrder))
    .sort(sortByOrder);

  courses
    .filter((course) => !Number.isFinite(course.sortOrder))
    .sort(sortByCreated)
    .forEach((course) => {
      const index = ordered.findIndex((existing) => (existing.createdAt || 0) > (course.createdAt || 0));
      if (index === -1) ordered.push(course);
      else ordered.splice(index, 0, course);
    });

  ordered.forEach((course, index) => { course.sortOrder = index; });
}

function sanitizeData(input) {
  if (!input || typeof input !== "object") return emptyData();

  const courses = [];
  const seenNames = new Set();
  const seenIds = new Set();
  const sourceCourses = Array.isArray(input.courses) ? input.courses : [];

  sourceCourses.forEach((rawCourse, index) => {
    if (!rawCourse || typeof rawCourse !== "object") return;
    const name = normalizeCourseName(rawCourse.name);
    if (!name || seenNames.has(name.toLowerCase())) return;
    seenNames.add(name.toLowerCase());

    const rawId = typeof rawCourse.id === "string" ? rawCourse.id : "";
    let id = /^[A-Za-z0-9_-]{1,80}$/.test(rawId) ? rawId : makeId();
    if (seenIds.has(id)) id = makeId();
    seenIds.add(id);

    courses.push({
      id,
      name,
      color: isHexColor(rawCourse.color) ? rawCourse.color : PALETTE[index % PALETTE.length],
      status: rawCourse.status === "archived" ? "archived" : "active",
      createdAt: Number.isFinite(rawCourse.createdAt) ? rawCourse.createdAt : Date.now() + index,
      sortOrder: Number.isFinite(rawCourse.sortOrder) ? rawCourse.sortOrder : null
    });
  });

  seedCourseOrder(courses);

  const courseIds = new Set(courses.map((course) => course.id));
  const days = {};
  const sourceDays = input.days && typeof input.days === "object" ? input.days : {};

  Object.entries(sourceDays).forEach(([key, counts]) => {
    if (!isValidDateKey(key) || !counts || typeof counts !== "object") return;
    const clean = {};
    Object.entries(counts).forEach(([courseId, rawCount]) => {
      if (!courseIds.has(courseId)) return;
      const count = Math.max(0, Math.floor(Number(rawCount)));
      if (count > 0) clean[courseId] = count;
    });
    if (Object.keys(clean).length > 0) days[key] = clean;
  });

  return {
    version: 2,
    savedAt: Number.isFinite(input.savedAt) ? input.savedAt : null,
    courses,
    days
  };
}

function loadData() {
  const stored = window.StudyStorage.load();
  return stored === null ? emptyData() : sanitizeData(stored);
}

function persist() {
  window.StudyStorage.save(data);
}

function cloneData() {
  return JSON.parse(JSON.stringify(data));
}

/* Undo, redo, toast */

function commit(label, mutate) {
  const before = cloneData();
  const changed = mutate();
  if (!changed) return false;

  resetManageInteraction();
  undoStack.push({ data: before, label });
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack = [];
  persist();
  renderAll();
  showToast(label);
  return true;
}

function undo() {
  const entry = undoStack.pop();
  if (!entry) return;
  redoStack.push({ data: cloneData(), label: entry.label });
  data = entry.data;
  resetManageInteraction();
  persist();
  renderAll();
  showToast(`Undid: ${entry.label.toLowerCase()}`);
}

function redo() {
  const entry = redoStack.pop();
  if (!entry) return;
  undoStack.push({ data: cloneData(), label: entry.label });
  data = entry.data;
  resetManageInteraction();
  persist();
  renderAll();
  showToast(`Redid: ${entry.label.toLowerCase()}`);
}

function showToast(message) {
  renderToast(message, true);
}

function showNotice(message) {
  renderToast(message, false);
}

function renderToast(message, showActions) {
  window.clearTimeout(toastTimer);
  const canUndo = showActions && undoStack.length > 0;
  const canRedo = showActions && redoStack.length > 0;
  toastRoot.innerHTML = `
    <div class="toast" role="status">
      <span>${escapeHtml(message)}</span>
      <div class="toast-actions">
        ${canUndo ? `<button data-action="undo">Undo</button>` : ""}
        ${canRedo ? `<button data-action="redo">Redo</button>` : ""}
        <button class="toast-dismiss" data-action="dismiss-toast" aria-label="Dismiss">×</button>
      </div>
    </div>
  `;
  toastTimer = window.setTimeout(() => {
    toastRoot.innerHTML = "";
  }, 7000);
}

function dismissToast() {
  window.clearTimeout(toastTimer);
  toastRoot.innerHTML = "";
}

/* App rendering */

function readTab() {
  return new URLSearchParams(window.location.search).get("tab") === "dashboard" ? "dashboard" : "today";
}

function setTab(tab) {
  ui.tab = tab;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    window.history.replaceState(null, "", url);
  } catch (error) {
    // The tab still changes if the URL cannot be updated.
  }
  renderApp();
}

function renderAll() {
  renderApp();
  if (manageDialog.open) renderManageDialog();
  if (dayDialog.open) renderDayDialog();
}

function renderStorageWarning() {
  const status = window.StudyStorage.status();
  if (status.failed) {
    return `<div class="storage-warning">Changes are not being saved to this browser. Export a backup when possible.</div>`;
  }
  if (status.mode !== "file-paused") return "";

  const fileName = status.fileName ? escapeHtml(status.fileName) : "the data file";
  const reason = status.pausedReason === "permission"
    ? `File access to ${fileName} is paused.`
    : status.pausedReason === "invalid"
      ? `File sync to ${fileName} is paused because it does not contain valid study data.`
      : status.pausedReason === "write"
        ? `File sync to ${fileName} is paused because it could not be written.`
        : `File sync to ${fileName} is paused because it could not be read.`;
  return `<div class="storage-warning">${reason} Changes are saving in this browser only. <button class="text-button" data-action="reconnect-file">Reconnect</button></div>`;
}

function renderApp() {
  const warning = renderStorageWarning();
  appRoot.innerHTML = `
    ${renderHeader()}
    ${warning}
    <main class="shell">${ui.tab === "today" ? renderToday() : renderDashboard()}</main>
  `;
}

function renderHeader() {
  const tab = (key, label) => `
    <button class="tab ${ui.tab === key ? "is-active" : ""}" data-action="tab" data-tab="${key}">${label}</button>
  `;
  return `
    <header class="app-header">
      <div class="brand"><span class="brand-mark">30</span><span>Study Tracker</span></div>
      <nav class="tabs" aria-label="Views">${tab("today", "Today")}${tab("dashboard", "Dashboard")}</nav>
    </header>
  `;
}

function renderToday() {
  const key = todayKey();
  const active = activeCourses();
  const archivedToday = archivedCourses().filter((course) => countFor(key, course.id) > 0);
  const rows = [...active, ...archivedToday];

  return `
    <div class="layout">
      ${renderSidebar("today", key)}
      <section class="main">
        <div class="page-head">
          <div><div class="eyebrow">Today</div><h1>Course ledger</h1></div>
          <div class="date-label">${formatDateLong(parseDateKey(key))}</div>
        </div>
        ${data.courses.length === 0
          ? renderEmptyNoCourses()
          : rows.length === 0
            ? renderEmptyNoActive()
            : renderTodayLedger(rows, countsFor(key), dayBlocks(key), key)}
        <section class="panel">
          <div class="panel-head"><h2>Recent days</h2><button class="text-button" data-action="tab" data-tab="dashboard">Open dashboard →</button></div>
          ${renderRecentDays(7)}
        </section>
      </section>
    </div>
  `;
}

function renderSidebar(mode, key) {
  const keys = mode === "today" ? [key] : lastNDays(7);
  const total = keys.reduce((sum, day) => sum + dayBlocks(day), 0);
  const courses = activeCourses();
  const label = mode === "today" ? "Today" : "Last 7 days";

  return `
    <aside class="sidebar">
      <div class="summary">
        <span class="eyebrow">${label}</span>
        <strong>${formatDuration(total)}</strong>
        <span class="summary-sub">${total} ${total === 1 ? "block" : "blocks"}</span>
      </div>

      <div class="sidebar-section">
        <div class="sidebar-label">Active courses</div>
        ${courses.length === 0
          ? `<p class="empty-inline">No active courses.</p>`
          : `<div class="course-list">
              ${courses.map((course) => {
                const count = mode === "today"
                  ? countFor(key, course.id)
                  : courseBlocksInRange(course.id, keys);
                return `
                  <div class="course-row">
                    <div class="course-name" title="${escapeHtml(course.name)}"><span class="dot" style="background:${course.color}"></span><span>${escapeHtml(course.name)}</span></div>
                    <div class="course-count">${count}</div>
                    ${mode === "today"
                      ? `<div class="course-actions">
                          <button class="button small" data-action="remove-block" data-course-id="${course.id}" aria-label="Remove one ${escapeHtml(course.name)} block" ${count === 0 ? "disabled" : ""}>−30m</button>
                          <button class="button small" data-action="log-block" data-course-id="${course.id}" aria-label="Add one ${escapeHtml(course.name)} block">+30m</button>
                        </div>`
                      : `<span></span>`}
                  </div>
                `;
              }).join("")}
            </div>`}
      </div>

      <button class="button manage-button" data-action="open-manage">Manage courses</button>
      <p class="hint">${mode === "today"
        ? "Each button adds or removes one 30-minute block. ⌘Z / Ctrl+Z undoes."
        : "Course totals for the last 7 days. Log blocks from Today."}</p>
    </aside>
  `;
}

function renderTodayLedger(rows, counts, total, key) {
  return `
    <section class="panel flush">
      <table class="ledger">
        <thead>
          <tr><th>Course</th><th>Blocks</th><th>Time</th><th>Share</th><th>Log</th></tr>
        </thead>
        <tbody>
          ${rows.map((course) => {
            const count = counts[course.id] || 0;
            const percent = total > 0 ? Math.round((count / total) * 100) : 0;
            const archived = course.status === "archived";
            return `
              <tr>
                <td><span class="dot" style="background:${course.color}"></span>${escapeHtml(course.name)}${archived ? `<span class="badge">Archived</span>` : ""}</td>
                <td>${count}</td>
                <td>${formatDuration(count)}</td>
                <td><span class="inline-bar"><span style="width:${percent}%;background:${course.color}"></span></span><span class="muted">${percent}%</span></td>
                <td>${archived
                  ? `<button class="text-button" data-action="open-day" data-date="${key}">Edit day</button>`
                  : `<div class="course-actions">
                      <button class="button small" data-action="remove-block" data-course-id="${course.id}" aria-label="Remove one ${escapeHtml(course.name)} block" ${count === 0 ? "disabled" : ""}>−30m</button>
                      <button class="button small" data-action="log-block" data-course-id="${course.id}" aria-label="Add one ${escapeHtml(course.name)} block">+30m</button>
                    </div>`}</td>
              </tr>
            `;
          }).join("")}
          <tr class="ledger-total">
            <td>Total</td><td>${total}</td><td>${formatDuration(total)}</td><td>100%</td><td></td>
          </tr>
        </tbody>
      </table>
    </section>
  `;
}

function renderRecentDays(count) {
  return `
    <div class="mini-days">
      ${lastNDays(count).map((key) => {
        const total = dayBlocks(key);
        return `
          <button class="mini-day ${key === todayKey() ? "is-today" : ""}" data-action="open-day" data-date="${key}">
            <span class="mini-day-name">${formatWeekdayShort(key)}</span>
            <span class="mini-day-value">${formatDuration(total)}</span>
            <span class="mini-day-blocks">${total} ${total === 1 ? "block" : "blocks"}</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function renderDashboard() {
  const keys7 = lastNDays(7);
  const total7 = keys7.reduce((sum, key) => sum + dayBlocks(key), 0);
  const total28 = lastNDays(28).reduce((sum, key) => sum + dayBlocks(key), 0);
  const averageMinutes = (total7 * 30) / 7;
  const streak = currentStreak();

  return `
    <div class="layout">
      ${renderSidebar("dashboard")}
      <section class="main">
        <div class="page-head">
          <div><div class="eyebrow">Dashboard</div><h1>Study overview</h1></div>
          <p class="muted">A ledger of recent days, a four-week heatmap, and a course breakdown that can be filtered by status.</p>
        </div>

        ${data.courses.length === 0 ? renderEmptyNoCourses() : `
          <div class="stat-grid">
            <div class="stat-card"><span>Last 7 days</span><strong>${formatDuration(total7)}</strong><small>${total7} blocks</small></div>
            <div class="stat-card"><span>Last 28 days</span><strong>${formatDuration(total28)}</strong><small>${total28} blocks</small></div>
            <div class="stat-card"><span>Daily average</span><strong>${formatMinutes(averageMinutes)}</strong><small>per day, last 7 days</small></div>
            <div class="stat-card"><span>Current streak</span><strong>${streak} ${streak === 1 ? "day" : "days"}</strong><small>with at least one block</small></div>
          </div>

          <section class="panel">
            <div class="panel-head"><h2>Last 28 days</h2><span class="muted">Click a day to edit</span></div>
            ${renderHeatmap(28)}
          </section>

          <section class="panel">
            ${renderCourseBreakdown()}
          </section>

          <section class="panel">
            <div class="panel-head"><h2>History</h2><span class="muted">All recorded days · click to edit</span></div>
            <div class="history-scroll">${renderHistory()}</div>
          </section>
        `}
      </section>
    </div>
  `;
}

function renderHeatmap(count) {
  const keys = lastNDays(count);
  const max = Math.max(1, ...keys.map((key) => dayBlocks(key)));
  return `
    <div class="heatmap">
      ${keys.map((key) => {
        const total = dayBlocks(key);
        const percent = total > 0 ? Math.max(8, (total / max) * 100) : 0;
        return `
          <button class="heatmap-cell ${key === todayKey() ? "is-today" : ""}" data-action="open-day" data-date="${key}" title="${formatDateShort(key)}: ${formatDuration(total)}">
            <span class="heatmap-fill" style="height:${percent}%;background:var(--accent);opacity:${total > 0 ? 0.12 + 0.52 * (total / max) : 0}"></span>
            <span class="heatmap-day">${formatDayNumber(key)}</span>
            <span class="heatmap-count">${total ? `${total} blk` : ""}</span>
          </button>
        `;
      }).join("")}
    </div>
    <div class="heatmap-legend">Less <span></span><span></span><span></span><span></span> More</div>
  `;
}

function renderCourseBreakdown() {
  const keys = lastNDays(28);
  let courses = data.courses
    .map((course) => ({ ...course, blocks: courseBlocksInRange(course.id, keys) }))
    .filter((course) => course.blocks > 0);

  if (ui.dashboardFilter === "active") courses = courses.filter((course) => course.status === "active");
  if (ui.dashboardFilter === "archived") courses = courses.filter((course) => course.status === "archived");
  courses.sort(sortActiveThenArchived);

  const total = courses.reduce((sum, course) => sum + course.blocks, 0);
  const filterButton = (value, label) => `
    <button class="${ui.dashboardFilter === value ? "is-active" : ""}" data-action="filter-courses" data-filter="${value}">${label}</button>
  `;

  return `
    <div class="panel-head">
      <h2>By course</h2>
      <div class="segmented" aria-label="Course status filter">${filterButton("all", "All")}${filterButton("active", "Active")}${filterButton("archived", "Archived")}</div>
    </div>
    <p class="hint" style="margin-top:-6px;margin-bottom:12px">Last 28 days${ui.dashboardFilter === "all" ? "" : ` · ${ui.dashboardFilter} courses only`}</p>
    ${courses.length === 0
      ? `<p class="empty-inline">No blocks in the last 28 days${ui.dashboardFilter === "archived" ? " for archived courses" : ""}.</p>`
      : courses.map((course) => {
        const percent = total > 0 ? (course.blocks / total) * 100 : 0;
        return `
          <div class="breakdown-row">
            <div class="breakdown-name"><span class="dot" style="background:${course.color}"></span><span>${escapeHtml(course.name)}</span>${course.status === "archived" ? `<span class="badge">Archived</span>` : ""}</div>
            <div class="breakdown-figures"><strong>${formatDuration(course.blocks)}</strong><span>${course.blocks} ${course.blocks === 1 ? "block" : "blocks"}</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${percent}%;background:${course.color}"></div></div>
          </div>
        `;
      }).join("")}
  `;
}

function renderHistory() {
  return `
    <div class="history-table">
      ${historyKeys().map((key) => {
        const total = dayBlocks(key);
        const counts = countsFor(key);
        const studied = data.courses
          .filter((course) => (counts[course.id] || 0) > 0)
          .sort(sortActiveThenArchived);
        return `
          <button class="history-row" data-action="open-day" data-date="${key}">
            <span class="history-date">${formatDateShort(key)}${key === todayKey() ? " · Today" : ""}</span>
            <span class="history-courses">
              ${studied.length > 0
                ? studied.map((course) => `<span class="history-course"><span class="dot" style="background:${course.color}"></span>${counts[course.id] || 0}</span>`).join("")
                : `<span class="muted">No blocks</span>`}
            </span>
            <span class="history-total">${formatDuration(total)}</span>
            <span class="history-edit">Edit</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function renderEmptyNoCourses() {
  return `
    <section class="panel empty-state">
      <div class="empty-mark">+</div>
      <h2>Start with a course</h2>
      <p>Add the courses you study, then log completed 30-minute blocks. Everything stays in this browser.</p>
      <button class="button primary" data-action="open-manage">Add your first course</button>
    </section>
  `;
}

function renderEmptyNoActive() {
  return `
    <section class="panel empty-state">
      <div class="empty-mark">0</div>
      <h2>No active courses</h2>
      <p>Restore an archived course or add a new one to start logging study blocks.</p>
      <button class="button primary" data-action="open-manage">Manage courses</button>
    </section>
  `;
}

/* Course manager */

function normalizeCourseName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 40);
}

function courseNameTaken(name, exceptId) {
  const lower = name.toLowerCase();
  return data.courses.some((course) => course.id !== exceptId && course.name.toLowerCase() === lower);
}

function renderSwatches(selectedColor, mode) {
  const action = mode === "edit" ? "pick-edit-color" : "pick-new-color";
  return `
    <div class="color-swatches" role="group" aria-label="Course colour">
      ${PALETTE.map((color) => `
        <button
          type="button"
          class="swatch ${color.toLowerCase() === String(selectedColor).toLowerCase() ? "is-selected" : ""}"
          style="--swatch:${color}"
          data-action="${action}"
          data-color="${color}"
          aria-label="Use colour ${color}"
          aria-pressed="${color.toLowerCase() === String(selectedColor).toLowerCase()}"
        ></button>
      `).join("")}
    </div>
  `;
}

function manageErrorFor(scope) {
  if (!ui.manageError || ui.manageError.scope !== scope) return "";
  return `<p class="form-error">${escapeHtml(ui.manageError.message)}</p>`;
}

function renderManageDialog() {
  const active = manageActiveCourses();
  const archived = manageArchivedCourses();
  const canReorder = canReorderActive();
  const storageStatus = window.StudyStorage.status();

  manageContent.innerHTML = `
    <div class="dialog-head">
      <div>
        <div class="eyebrow">Courses</div>
        <h2>Manage courses</h2>
      </div>
      <div class="manage-head-actions">
        <div class="segmented" aria-label="Course order">
          <button type="button" class="${ui.manageSort === "manual" ? "is-active" : ""}" data-action="manage-sort" data-sort="manual">Manual</button>
          <button type="button" class="${ui.manageSort === "az" ? "is-active" : ""}" data-action="manage-sort" data-sort="az">A–Z</button>
        </div>
        <button class="icon-button" data-action="close-manage" aria-label="Close">×</button>
      </div>
    </div>
    ${ui.manageSort === "az" ? `<p class="manage-sort-note">A–Z view. Manual order is preserved.</p>` : ""}

    <form class="add-course-form" data-form="add-course">
      <label class="field-label" for="new-course-name">Add a course</label>
      <div class="form-row">
        <input
          id="new-course-name"
          data-field="new-course-name"
          type="text"
          maxlength="40"
          autocomplete="off"
          placeholder="e.g. Mathematics"
          value="${escapeHtml(ui.newCourseName)}"
        >
        <button class="button primary" type="submit">Add course</button>
      </div>
      ${renderSwatches(ui.newCourseColor, "new")}
      ${manageErrorFor("new")}
    </form>

    <section class="dialog-section">
      <div class="dialog-section-head">
        <h3>Active</h3>
        <span class="muted">${active.length} ${active.length === 1 ? "course" : "courses"}</span>
      </div>
      ${active.length === 0
        ? `<p class="empty-inline">No active courses. Add one above or restore an archived course.</p>`
        : `<div class="course-manage-list">${active.map((course, index) => renderCourseManageRow(course, index, active.length, canReorder)).join("")}</div>`}
      ${canReorder ? `<p class="hint manage-reorder-hint">Drag the grip to reorder. Keyboard: Space to lift, arrows to move, Enter to drop, Escape to cancel.</p>` : ""}
    </section>

    <section class="dialog-section">
      <div class="dialog-section-head">
        <h3>Archived</h3>
        <span class="muted">${archived.length} ${archived.length === 1 ? "course" : "courses"}</span>
      </div>
      ${archived.length === 0
        ? `<p class="empty-inline">No archived courses. Archiving hides a course from new logging but keeps its history.</p>`
        : `<div class="course-manage-list">${archived.map((course, index) => renderCourseManageRow(course, index, archived.length, false)).join("")}</div>`}
    </section>

    <p class="hint">Courses with recorded blocks can be archived but not deleted. Archive keeps their history in the dashboard.</p>

    <div class="dialog-foot">
      <div class="data-actions">
        <button class="button small" data-action="export-data">Export backup</button>
        <button class="button small" data-action="import-data">Import backup</button>
        ${renderFileActions(storageStatus)}
      </div>
      <span class="muted">${renderStorageSummary(storageStatus)}</span>
    </div>
  `;
}

function renderFileActions(status) {
  if (!status.supported) return "";
  if (status.mode === "browser-only") {
    return `<button class="button small" data-action="connect-file">Connect data file</button>`;
  }
  const reconnect = status.mode === "file-paused"
    ? `<button class="button small" data-action="reconnect-file">Reconnect data file</button>`
    : "";
  return `${reconnect}<button class="button small" data-action="disconnect-file">Disconnect data file</button>`;
}

function renderStorageSummary(status) {
  if (status.mode === "file-connected" && status.fileName) {
    return `${totalBlocks()} blocks saved in this browser and in ${escapeHtml(status.fileName)}`;
  }
  if (status.mode === "file-paused") {
    const fileName = status.fileName ? escapeHtml(status.fileName) : "The data file";
    return `${totalBlocks()} blocks saved in this browser. ${fileName} needs reconnecting.`;
  }
  return `${totalBlocks()} blocks saved in this browser`;
}

function gripSvg() {
  return `<svg width="12" height="16" viewBox="0 0 12 16" aria-hidden="true" fill="currentColor"><circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/><circle cx="3" cy="8" r="1.5"/><circle cx="9" cy="8" r="1.5"/><circle cx="3" cy="13" r="1.5"/><circle cx="9" cy="13" r="1.5"/></svg>`;
}

function renderCourseManageRow(course, index, total, allowReorder) {
  const blocks = courseBlocks(course.id);
  const archived = course.status === "archived";

  if (ui.editingCourseId === course.id) {
    return `
      <form class="edit-course-form" data-form="edit-course" data-course-id="${course.id}">
        <div class="form-row">
          <input
            data-field="edit-course-name"
            type="text"
            maxlength="40"
            autocomplete="off"
            aria-label="Course name"
            value="${escapeHtml(ui.editingName)}"
          >
          <button class="button primary small" type="submit">Save</button>
          <button class="button small" type="button" data-action="cancel-edit">Cancel</button>
        </div>
        ${renderSwatches(ui.editingColor, "edit")}
        ${manageErrorFor(course.id)}
      </form>
    `;
  }

  const lifted = Boolean(ui.manageKeyboard && ui.manageKeyboard.courseId === course.id);
  const hasHandle = Boolean(allowReorder) && !archived;
  const classes = ["course-manage-row", hasHandle ? "has-handle" : "", lifted ? "is-lifted" : ""]
    .filter(Boolean)
    .join(" ");

  return `
    <div class="${classes}" data-course-id="${course.id}" data-course-status="${course.status}">
      ${hasHandle
        ? `<button class="drag-handle" type="button" draggable="true" data-reorder-handle data-course-id="${course.id}" aria-label="Reorder ${escapeHtml(course.name)}, position ${index + 1} of ${total}" aria-pressed="${lifted}" title="Drag to reorder">${gripSvg()}</button>`
        : ""}
      <div class="course-manage-main">
        <div class="course-manage-name">
          <span class="dot" style="background:${course.color}"></span>
          <span>${escapeHtml(course.name)}</span>
          ${archived ? `<span class="badge">Archived</span>` : ""}
        </div>
        <div class="course-manage-meta">${blocks} ${blocks === 1 ? "block" : "blocks"} · ${formatDuration(blocks)}${blocks === 0 ? " · can be deleted" : ""}</div>
      </div>
      <div class="course-manage-actions">
        <button class="button small" data-action="start-edit" data-course-id="${course.id}">Edit</button>
        ${archived
          ? `<button class="button small" data-action="restore-course" data-course-id="${course.id}">Restore</button>`
          : `<button class="button small" data-action="archive-course" data-course-id="${course.id}">Archive</button>`}
        ${blocks === 0
          ? `<button class="button small danger" data-action="delete-course" data-course-id="${course.id}">Delete</button>`
          : ""}
      </div>
    </div>
  `;
}

function openManageDialog() {
  ui.editingCourseId = null;
  ui.editingName = "";
  ui.editingColor = null;
  ui.manageError = null;
  ui.manageSort = "manual";
  resetManageInteraction();
  ui.newCourseColor = nextColor();
  renderManageDialog();
  if (!manageDialog.open) manageDialog.showModal();
  if (data.courses.length === 0) focusField("new-course-name");
}

function focusField(fieldName) {
  window.requestAnimationFrame(() => {
    const field = document.querySelector(`[data-field="${fieldName}"]`);
    if (field) {
      field.focus();
      if (typeof field.select === "function") field.select();
    }
  });
}

function submitAddCourse() {
  const name = normalizeCourseName(ui.newCourseName);
  if (!name) {
    ui.manageError = { scope: "new", message: "Give the course a name first." };
    renderManageDialog();
    focusField("new-course-name");
    return;
  }
  if (courseNameTaken(name)) {
    ui.manageError = { scope: "new", message: "That course name is already used." };
    renderManageDialog();
    focusField("new-course-name");
    return;
  }

  const color = ui.newCourseColor;
  const saved = commit("Course added", () => addCourse(name, color));
  if (!saved) return;
  ui.newCourseName = "";
  ui.manageError = null;
  ui.newCourseColor = nextColor();
  renderManageDialog();
  focusField("new-course-name");
}

function submitEditCourse(courseId) {
  const course = courseById(courseId);
  if (!course) return;

  const name = normalizeCourseName(ui.editingName);
  if (!name) {
    ui.manageError = { scope: courseId, message: "Give the course a name first." };
    renderManageDialog();
    focusField("edit-course-name");
    return;
  }
  if (courseNameTaken(name, courseId)) {
    ui.manageError = { scope: courseId, message: "That course name is already used." };
    renderManageDialog();
    focusField("edit-course-name");
    return;
  }

  const saved = commit("Course updated", () => updateCourse(courseId, name, ui.editingColor));
  if (!saved) {
    ui.editingCourseId = null;
    ui.editingName = "";
    ui.editingColor = null;
    ui.manageError = null;
    renderManageDialog();
    return;
  }
  ui.editingCourseId = null;
  ui.editingName = "";
  ui.editingColor = null;
  ui.manageError = null;
  renderManageDialog();
}

/* Day editor */

function openDayDialog(date) {
  ui.dayDate = date;
  renderDayDialog();
  if (!dayDialog.open) dayDialog.showModal();
}

function renderDayDialog() {
  const date = ui.dayDate;
  if (!date) {
    dayContent.innerHTML = "";
    return;
  }

  const total = dayBlocks(date);
  const active = activeCourses();
  const archivedWithBlocks = archivedCourses().filter((course) => countFor(date, course.id) > 0);
  const rows = [...active, ...archivedWithBlocks];

  dayContent.innerHTML = `
    <div class="dialog-head">
      <div>
        <div class="eyebrow">${date === todayKey() ? "Today" : "Study day"}</div>
        <h2>${formatDateLong(parseDateKey(date))}</h2>
      </div>
      <button class="icon-button" data-action="close-day" aria-label="Close">×</button>
    </div>

    <div class="day-total">
      <strong>${formatDuration(total)}</strong>
      <span>${total} ${total === 1 ? "block" : "blocks"}</span>
    </div>

    <div class="day-list">
      ${rows.length === 0
        ? `<p class="empty-inline">No active courses. Add a course from Manage courses before logging blocks.</p>`
        : rows.map((course) => {
          const count = countFor(date, course.id);
          const archived = course.status === "archived";
          return `
            <div class="day-row">
              <div class="day-course">
                <span class="dot" style="background:${course.color}"></span>
                <span>${escapeHtml(course.name)}</span>
                ${archived ? `<span class="badge">Archived</span>` : ""}
              </div>
              <div class="stepper">
                <button class="step-button" data-action="day-dec" data-date="${date}" data-course-id="${course.id}" aria-label="Remove one ${escapeHtml(course.name)} block" ${count === 0 ? "disabled" : ""}>−</button>
                <span class="step-value">${count}</span>
                <button class="step-button" data-action="day-inc" data-date="${date}" data-course-id="${course.id}" aria-label="Add one ${escapeHtml(course.name)} block" ${archived ? "disabled" : ""}>+</button>
              </div>
            </div>
          `;
        }).join("")}
    </div>

    <div class="dialog-foot">
      <button class="button danger" data-action="clear-day" data-date="${date}" ${total === 0 ? "disabled" : ""}>Delete day's blocks</button>
      <button class="button" data-action="close-day">Done</button>
    </div>
  `;
}

/* Backup */

async function connectDataFile() {
  const result = await window.StudyStorage.connect(data, chooseFileAdoption);
  if (!result.ok) {
    if (result.reason === "unsupported") {
      showNotice("This browser cannot choose a data file.");
    } else if (result.reason !== "cancelled") {
      showNotice(result.message || "Could not connect that data file.");
    }
    return;
  }
  if (result.adopted && result.document) {
    const adopted = sanitizeData(result.document);
    commit("Data file loaded", () => {
      data = adopted;
      return true;
    });
    return;
  }
  renderManageDialog();
  showNotice(`Saving study data to ${result.fileName}.`);
}

function chooseFileAdoption({ fileName }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      adoptDialog.removeEventListener("close", handleClose);
      if (adoptDialog.open) adoptDialog.close();
      adoptContent.innerHTML = "";
      resolve(choice);
    };
    const handleClose = () => finish("cancel");

    adoptContent.innerHTML = `
      <div class="dialog-head">
        <div>
          <div class="eyebrow">Data file</div>
          <h2>${escapeHtml(fileName)} already has study data</h2>
        </div>
      </div>
      <p class="hint">Load the file to replace the data in this browser, or overwrite the file with the current data. Loading can be undone.</p>
      <div class="adopt-actions">
        <button class="button primary" data-choice="load">Load file data</button>
        <button class="button" data-choice="overwrite">Overwrite file</button>
        <button class="button ghost" data-choice="cancel">Cancel</button>
      </div>
    `;

    adoptContent.querySelectorAll("[data-choice]").forEach((button) => {
      button.addEventListener("click", () => finish(button.dataset.choice));
    });
    adoptDialog.addEventListener("close", handleClose);
    adoptDialog.showModal();
  });
}

async function reconnectDataFile() {
  resetManageInteraction();
  const result = await window.StudyStorage.reconnect(data);
  if (!result.ok) {
    if (result.reason !== "cancelled") {
      showNotice(result.message || "Could not reconnect that data file.");
    }
    renderAll();
    return;
  }
  renderAll();
  showNotice(`Saving study data to ${result.fileName}.`);
}

async function disconnectDataFile() {
  await window.StudyStorage.disconnect();
  renderAll();
  showNotice("Disconnected from the data file. Changes are saved in this browser.");
}

function exportData() {
  try {
    const savedDocument = window.StudyStorage.exportDocument(data);
    const blob = new Blob([JSON.stringify(savedDocument, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `study-tracker-${todayKey()}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    showNotice("Backup downloaded.");
  } catch (error) {
    showNotice("Could not create the backup file.");
  }
}

async function importDataFile(file) {
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (error) {
    showNotice("That file is not valid JSON.");
    return;
  }

  const looksLikeBackup = parsed
    && typeof parsed === "object"
    && Array.isArray(parsed.courses)
    && parsed.days
    && typeof parsed.days === "object";

  if (!looksLikeBackup) {
    showNotice("That file is not a Study Tracker backup.");
    return;
  }

  const replace = window.confirm("Replace all current study data with this backup? You can undo this with the Undo button.");
  if (!replace) return;

  const imported = sanitizeData(parsed);
  commit("Backup imported", () => {
    data = imported;
    return true;
  });
}

/* Interaction */

function isTypingTarget(target) {
  return target instanceof Element
    && (target.matches("input, textarea, select") || target.isContentEditable);
}

function closeManageDialog() {
  if (manageDialog.open) manageDialog.close();
}

function closeDayDialog() {
  if (dayDialog.open) dayDialog.close();
}

function handleClick(event) {
  if (event.target === manageDialog || event.target === dayDialog || event.target === adoptDialog) {
    event.target.close();
    return;
  }

  const actionElement = event.target.closest("[data-action]");
  if (!actionElement) return;
  const action = actionElement.dataset.action;

  switch (action) {
    case "tab":
      setTab(actionElement.dataset.tab);
      break;
    case "log-block": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course || course.status !== "active") return;
      commit("Block logged", () => addBlock(todayKey(), course.id));
      break;
    }
    case "remove-block": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course) return;
      commit("Block removed", () => removeBlock(todayKey(), course.id));
      break;
    }
    case "open-manage":
      openManageDialog();
      break;
    case "close-manage":
      closeManageDialog();
      break;
    case "open-day":
      openDayDialog(actionElement.dataset.date);
      break;
    case "close-day":
      closeDayDialog();
      break;
    case "day-inc": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course || course.status !== "active") return;
      commit("Block added", () => addBlock(actionElement.dataset.date, course.id));
      break;
    }
    case "day-dec": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course) return;
      commit("Block removed", () => removeBlock(actionElement.dataset.date, course.id));
      break;
    }
    case "clear-day": {
      const date = actionElement.dataset.date;
      const confirmed = window.confirm(`Delete all blocks for ${formatDateLong(parseDateKey(date))}?`);
      if (!confirmed) return;
      commit("Day cleared", () => clearDay(date));
      break;
    }
    case "start-edit": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course) return;
      resetManageInteraction();
      ui.editingCourseId = course.id;
      ui.editingName = course.name;
      ui.editingColor = course.color;
      ui.manageError = null;
      renderManageDialog();
      focusField("edit-course-name");
      break;
    }
    case "cancel-edit":
      ui.editingCourseId = null;
      ui.editingName = "";
      ui.editingColor = null;
      ui.manageError = null;
      renderManageDialog();
      break;
    case "pick-new-color":
      ui.newCourseColor = actionElement.dataset.color;
      renderManageDialog();
      break;
    case "pick-edit-color":
      ui.editingColor = actionElement.dataset.color;
      renderManageDialog();
      break;
    case "archive-course": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course) return;
      commit("Course archived", () => setCourseStatus(course.id, "archived"));
      break;
    }
    case "restore-course": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course) return;
      commit("Course restored", () => setCourseStatus(course.id, "active"));
      break;
    }
    case "delete-course": {
      const course = courseById(actionElement.dataset.courseId);
      if (!course) return;
      if (courseBlocks(course.id) > 0) {
        showNotice("This course has history. Archive it instead.");
        return;
      }
      const confirmed = window.confirm(`Delete “${course.name}”? It has no recorded blocks.`);
      if (!confirmed) return;
      if (ui.editingCourseId === course.id) {
        ui.editingCourseId = null;
        ui.editingName = "";
        ui.editingColor = null;
      }
      commit("Course deleted", () => deleteCourse(course.id));
      break;
    }
    case "manage-sort":
      ui.manageSort = actionElement.dataset.sort === "az" ? "az" : "manual";
      resetManageInteraction();
      renderManageDialog();
      break;
    case "filter-courses":
      ui.dashboardFilter = actionElement.dataset.filter;
      renderApp();
      break;
    case "connect-file":
      connectDataFile();
      break;
    case "reconnect-file":
      reconnectDataFile();
      break;
    case "disconnect-file":
      disconnectDataFile();
      break;
    case "export-data":
      exportData();
      break;
    case "import-data":
      importInput.click();
      break;
    case "undo":
      undo();
      break;
    case "redo":
      redo();
      break;
    case "dismiss-toast":
      dismissToast();
      break;
  }
}

function handleSubmit(event) {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();

  if (form.dataset.form === "add-course") {
    submitAddCourse();
  } else if (form.dataset.form === "edit-course") {
    submitEditCourse(form.dataset.courseId);
  }
}

function handleInput(event) {
  const field = event.target.dataset.field;
  if (!field) return;

  if (field === "new-course-name") {
    ui.newCourseName = event.target.value;
    if (ui.manageError && ui.manageError.scope === "new") ui.manageError = null;
  } else if (field === "edit-course-name") {
    ui.editingName = event.target.value;
    const form = event.target.closest("form[data-form]");
    if (ui.manageError && form && ui.manageError.scope === form.dataset.courseId) {
      ui.manageError = null;
    }
  }

  const error = event.target.closest("form")?.querySelector(".form-error");
  if (error) error.remove();
}

function handleReorderKeydown(event, handle) {
  if (!manageDialog.open || !canReorderActive()) return;
  const courseId = handle.dataset.courseId;
  const lifted = Boolean(ui.manageKeyboard && ui.manageKeyboard.courseId === courseId);

  if (event.key === " " || event.key === "Enter") {
    event.preventDefault();
    if (!lifted) {
      ui.manageKeyboard = {
        courseId,
        order: activeCourses().map((course) => course.id)
      };
      renderManageDialog();
      focusReorderHandle(courseId);
      return;
    }

    const order = ui.manageKeyboard.order;
    ui.manageKeyboard = null;
    const current = activeCourses().map((course) => course.id);
    const currentIds = new Set(current);
    const orderIds = new Set(order);
    const valid = order.length === current.length
      && order.every((courseIdInOrder) => currentIds.has(courseIdInOrder))
      && current.every((courseIdInOrder) => orderIds.has(courseIdInOrder));

    if (!valid) {
      renderManageDialog();
      return;
    }

    const changed = order.some((courseIdInOrder, index) => courseIdInOrder !== current[index]);
    if (changed) {
      commit("Course order updated", () => applyActiveOrder(order));
    } else {
      renderManageDialog();
      focusReorderHandle(courseId);
    }
    return;
  }

  if (event.key === "Escape" && lifted) {
    event.preventDefault();
    ui.manageKeyboard = null;
    renderManageDialog();
    focusReorderHandle(courseId);
    return;
  }

  if ((event.key === "ArrowUp" || event.key === "ArrowDown") && lifted) {
    event.preventDefault();
    const order = [...ui.manageKeyboard.order];
    const from = order.indexOf(courseId);
    const to = from + (event.key === "ArrowUp" ? -1 : 1);
    if (from < 0 || to < 0 || to >= order.length) return;
    order.splice(from, 1);
    order.splice(to, 0, courseId);
    ui.manageKeyboard.order = order;
    renderManageDialog();
    focusReorderHandle(courseId);
  }
}

function focusReorderHandle(courseId) {
  window.requestAnimationFrame(() => {
    const handle = document.querySelector(`[data-reorder-handle][data-course-id="${courseId}"]`);
    if (handle) handle.focus();
  });
}

function handleKeydown(event) {
  const target = event.target instanceof Element ? event.target : document.body;
  if (isTypingTarget(target) || event.isComposing) return;

  const handle = target.closest("[data-reorder-handle]");
  if (handle && [" ", "Enter", "Escape", "ArrowUp", "ArrowDown"].includes(event.key)) {
    handleReorderKeydown(event, handle);
    return;
  }

  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
  }
}

function clearManageDropIndicators() {
  manageContent.querySelectorAll(".drop-before, .drop-after").forEach((row) => {
    row.classList.remove("drop-before", "drop-after");
  });
}

function clearManageDragState() {
  ui.manageDrag = null;
  clearManageDropIndicators();
  manageContent.querySelectorAll(".is-dragging").forEach((row) => row.classList.remove("is-dragging"));
}

function handleDragStart(event) {
  if (!manageDialog.open || !canReorderActive() || ui.manageKeyboard) return;
  const handle = event.target instanceof Element ? event.target.closest("[data-reorder-handle]") : null;
  if (!handle) return;
  const row = handle.closest(".course-manage-row");
  if (!row) return;

  ui.manageDrag = { courseId: handle.dataset.courseId, insertion: null };
  row.classList.add("is-dragging");
  event.dataTransfer.effectAllowed = "move";
  try {
    event.dataTransfer.setData("text/plain", handle.dataset.courseId);
  } catch (error) {
    // Some browsers reject custom data; the drag still works without it.
  }
  try {
    event.dataTransfer.setDragImage(row, 18, 18);
  } catch (error) {
    // The drag still works without a custom image.
  }
}

function handleDragOver(event) {
  if (!manageDialog.open || !ui.manageDrag) return;
  const list = event.target instanceof Element ? event.target.closest(".course-manage-list") : null;
  if (!list || !list.querySelector("[data-reorder-handle]")) return;

  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  clearManageDropIndicators();

  const rows = [...list.querySelectorAll(".course-manage-row")];
  let insertion = rows.length;
  for (let index = 0; index < rows.length; index += 1) {
    const rect = rows[index].getBoundingClientRect();
    if (event.clientY < rect.top + rect.height / 2) {
      insertion = index;
      break;
    }
  }

  ui.manageDrag.insertion = insertion;
  if (insertion < rows.length) rows[insertion].classList.add("drop-before");
  else if (rows.length > 0) rows[rows.length - 1].classList.add("drop-after");
}

function handleDrop(event) {
  if (!manageDialog.open || !ui.manageDrag) return;
  const list = event.target instanceof Element ? event.target.closest(".course-manage-list") : null;
  if (!list || !list.querySelector("[data-reorder-handle]")) return;

  event.preventDefault();
  const drag = ui.manageDrag;
  clearManageDragState();

  const active = activeCourses();
  const from = active.findIndex((course) => course.id === drag.courseId);
  if (from < 0) return;

  let insertion = Number.isInteger(drag.insertion) ? drag.insertion : active.length;
  if (from < insertion) insertion -= 1;

  const order = active.map((course) => course.id);
  order.splice(from, 1);
  order.splice(Math.max(0, Math.min(insertion, order.length)), 0, drag.courseId);

  if (order.every((courseId, index) => courseId === active[index].id)) {
    renderManageDialog();
    return;
  }

  commit("Course order updated", () => applyActiveOrder(order));
}

function handleDragEnd() {
  clearManageDragState();
}

/* Startup */

document.addEventListener("click", handleClick);
document.addEventListener("submit", handleSubmit);
document.addEventListener("input", handleInput);
document.addEventListener("keydown", handleKeydown);
document.addEventListener("dragstart", handleDragStart);
document.addEventListener("dragover", handleDragOver);
document.addEventListener("drop", handleDrop);
document.addEventListener("dragend", handleDragEnd);

manageDialog.addEventListener("close", () => {
  ui.editingCourseId = null;
  ui.editingName = "";
  ui.editingColor = null;
  ui.newCourseName = "";
  ui.manageError = null;
  ui.manageSort = "manual";
  resetManageInteraction();
  manageContent.innerHTML = "";
});

dayDialog.addEventListener("close", () => {
  ui.dayDate = null;
  dayContent.innerHTML = "";
});

importInput.addEventListener("change", () => {
  const file = importInput.files && importInput.files[0];
  importInput.value = "";
  if (file) importDataFile(file);
});

renderApp();

window.StudyStorage.onWriteFailure(() => {
  renderAll();
});

window.StudyStorage.restore()
  .then((result) => {
    if (!result) return;
    if (result.adopted && result.document) {
      data = sanitizeData(result.document);
      renderAll();
      return;
    }
    if (result.mode !== "browser-only") {
      renderAll();
    }
  })
  .catch(() => {
    renderAll();
  });

window.setInterval(() => {
  const key = todayKey();
  if (key !== lastDayKey) {
    lastDayKey = key;
    renderApp();
  }
}, 30000);



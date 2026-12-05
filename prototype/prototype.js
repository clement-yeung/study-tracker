const COURSES = [
  { id: "math", name: "Mathematics", color: "#6366f1" },
  { id: "bio", name: "Biology", color: "#14b8a6" },
  { id: "history", name: "History", color: "#f59e0b" }
];

const VARIANTS = [
  { key: "A", name: "Focus panel" },
  { key: "B", name: "Course ledger" },
  { key: "C", name: "30-minute timeline" }
];

const SLOT_MINUTES = 30;
const SLOTS_PER_DAY = 48;
const today = new Date();
const todayKey = dateKey(today);
let nextRecordId = 1;

const state = {
  variant: readVariant(),
  tab: readTab(),
  selectedCourse: COURSES[0].id,
  editingDate: null,
  records: []
};

const appRoot = document.getElementById("app");
const modalRoot = document.getElementById("modal-root");
const toastRoot = document.getElementById("toast-root");
const switcherRoot = document.getElementById("switcher-root");
const undoStack = [];
const redoStack = [];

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

function startOfWeek(date) {
  const next = addDays(date, 0);
  const weekday = (next.getDay() + 6) % 7;
  next.setDate(next.getDate() - weekday);
  return next;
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
  return formatMinutes(blocks * SLOT_MINUTES);
}

function formatDateLong(date) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric"
  }).format(date);
}

function formatDateShort(key) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric"
  }).format(parseDateKey(key));
}

function formatWeekdayShort(key) {
  return new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(parseDateKey(key));
}

function formatDayNumber(key) {
  return parseDateKey(key).getDate();
}

function slotLabel(slot) {
  const totalMinutes = slot * SLOT_MINUTES;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function currentSlot() {
  const now = new Date();
  return Math.floor((now.getHours() * 60 + now.getMinutes()) / SLOT_MINUTES);
}

function recordsFor(key) {
  return state.records
    .filter((record) => record.date === key)
    .sort((a, b) => a.slot - b.slot);
}

function countsFor(key) {
  const counts = {};
  COURSES.forEach((course) => { counts[course.id] = 0; });
  recordsFor(key).forEach((record) => {
    if (counts[record.courseId] != null) counts[record.courseId] += 1;
  });
  return counts;
}

function totalFor(key) {
  return recordsFor(key).length;
}

function courseById(id) {
  return COURSES.find((course) => course.id === id);
}

function addRecord(date, courseId, preferredSlot = 0) {
  const used = new Set(recordsFor(date).map((record) => record.slot));
  let slot = null;
  const start = Number.isInteger(preferredSlot) ? preferredSlot : 0;

  for (let offset = 0; offset < SLOTS_PER_DAY; offset += 1) {
    const candidate = (start + offset) % SLOTS_PER_DAY;
    if (!used.has(candidate)) {
      slot = candidate;
      break;
    }
  }

  if (slot === null) return false;
  state.records.push({ id: nextRecordId++, date, courseId, slot });
  return true;
}

function removeRecord(date, courseId) {
  const matches = state.records
    .filter((record) => record.date === date && record.courseId === courseId)
    .sort((a, b) => b.slot - a.slot);
  if (matches.length === 0) return false;
  const removeId = matches[0].id;
  state.records = state.records.filter((record) => record.id !== removeId);
  return true;
}

function clearDay(date) {
  const before = state.records.length;
  state.records = state.records.filter((record) => record.date !== date);
  return state.records.length !== before;
}

function snapshotRecords() {
  return state.records.map((record) => ({ ...record }));
}

function performMutation(label, mutate) {
  const before = snapshotRecords();
  const changed = mutate();
  if (!changed) return false;
  undoStack.push({ records: before, label });
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  render();
  showToast(label);
  return true;
}

function undo() {
  const entry = undoStack.pop();
  if (!entry) return;
  redoStack.push({ records: snapshotRecords(), label: entry.label });
  state.records = entry.records;
  render();
  showToast(`Undid: ${entry.label.toLowerCase()}`);
}

function redo() {
  const entry = redoStack.pop();
  if (!entry) return;
  undoStack.push({ records: snapshotRecords(), label: entry.label });
  state.records = entry.records;
  render();
  showToast(`Redid: ${entry.label.toLowerCase()}`);
}

function showToast(message) {
  const canUndo = undoStack.length > 0;
  const canRedo = redoStack.length > 0;
  toastRoot.innerHTML = `
    <div class="toast" role="status">
      <span>${message}</span>
      <div class="toast-actions">
        ${canUndo ? `<button data-action="undo">Undo</button>` : ""}
        ${canRedo ? `<button data-action="redo">Redo</button>` : ""}
        <button class="toast-dismiss" data-action="dismiss-toast" aria-label="Dismiss">×</button>
      </div>
    </div>
  `;
}

function lastNDays(count) {
  return Array.from({ length: count }, (_, index) =>
    dateKey(addDays(today, index - (count - 1)))
  );
}

function lastNDaysDesc(count) {
  return Array.from({ length: count }, (_, index) =>
    dateKey(addDays(today, -index))
  );
}

function currentWeekDays() {
  const start = startOfWeek(today);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

function sumBlocks(keys) {
  return keys.reduce((sum, key) => sum + totalFor(key), 0);
}

function totalsByCourse(keys) {
  const totals = {};
  COURSES.forEach((course) => { totals[course.id] = 0; });
  keys.forEach((key) => {
    recordsFor(key).forEach((record) => {
      if (totals[record.courseId] != null) totals[record.courseId] += 1;
    });
  });
  return totals;
}

function currentStreak() {
  let streak = 0;
  for (let index = 0; index < 365; index += 1) {
    const key = dateKey(addDays(today, -index));
    if (totalFor(key) > 0) streak += 1;
    else break;
  }
  return streak;
}

function maxBlocks(keys) {
  return Math.max(1, ...keys.map((key) => totalFor(key)));
}

function seedSampleData() {
  const patterns = [
    [["math", 18], ["math", 20], ["math", 22], ["bio", 26], ["bio", 29], ["history", 32]],
    [["math", 19], ["bio", 24], ["history", 30]],
    [["math", 17], ["math", 19], ["bio", 26]],
    [["history", 21], ["history", 23], ["bio", 28], ["math", 31]],
    [["math", 20], ["bio", 27]],
    [["bio", 18], ["history", 22], ["history", 25], ["math", 30]],
    [],
    [["math", 19], ["math", 21], ["bio", 25], ["history", 33]],
    [["history", 18], ["bio", 23], ["bio", 24], ["math", 29]],
    [["math", 16], ["math", 18], ["bio", 26], ["history", 30]],
    [["bio", 20], ["history", 24]],
    [["math", 18], ["bio", 22], ["history", 28], ["history", 30]],
    [["math", 17], ["math", 19], ["math", 21], ["bio", 25]],
    [["history", 20], ["math", 27]]
  ];

  for (let dayIndex = 0; dayIndex < 28; dayIndex += 1) {
    const key = dateKey(addDays(today, -dayIndex));
    const pattern = patterns[dayIndex % patterns.length];
    const usedSlots = new Set();
    pattern.forEach(([courseId, slot]) => {
      if (usedSlots.has(slot)) return;
      usedSlots.add(slot);
      state.records.push({ id: nextRecordId++, date: key, courseId, slot });
    });
  }
}

function readVariant() {
  const requested = new URLSearchParams(window.location.search).get("variant");
  const match = VARIANTS.find((variant) => variant.key === String(requested || "").toUpperCase());
  return match ? match.key : "B";
}

function readTab() {
  return new URLSearchParams(window.location.search).get("tab") === "dashboard" ? "dashboard" : "today";
}

function render() {
  appRoot.innerHTML = `
    ${renderHeader()}
    <div class="prototype-note"><strong>Prototype</strong> · sample data · nothing is saved · ⌘Z / Ctrl+Z undo · reload to reset</div>
    ${renderVariant()}
  `;
  renderSwitcher();
  renderModal();
}

function renderVariant() {
  if (state.variant === "B") return renderVariantB();
  if (state.variant === "C") return renderVariantC();
  return renderVariantA();
}

function renderHeader() {
  const tab = (key, label) => `
    <button class="tab ${state.tab === key ? "is-active" : ""}" data-action="tab" data-tab="${key}">${label}</button>
  `;
  return `
    <header class="app-header">
      <div class="brand"><span class="brand-mark">30</span><span>Study Tracker</span></div>
      <nav class="tabs" aria-label="Views">${tab("today", "Today")}${tab("dashboard", "Dashboard")}</nav>
      <span class="proto-badge">Prototype</span>
    </header>
  `;
}

function renderCourseSelect() {
  return `
    <label class="select-wrap">
      <span class="sr-only">Course</span>
      <select data-action="select-course">
        ${COURSES.map((course) => `
          <option value="${course.id}" ${state.selectedCourse === course.id ? "selected" : ""}>${course.name}</option>
        `).join("")}
      </select>
    </label>
  `;
}

function renderLogControls() {
  return `
    <div class="log-row">
      ${renderCourseSelect()}
      <button class="button primary" data-action="log">+ Log 30 min</button>
    </div>
  `;
}

function renderCourseBars(counts, total) {
  return COURSES.map((course) => {
    const count = counts[course.id] || 0;
    const percent = total > 0 ? (count / total) * 100 : 0;
    return `
      <div class="course-row">
        <div class="course-meta"><span class="dot" style="background:${course.color}"></span><span>${course.name}</span></div>
        <div class="course-figures"><strong>${formatDuration(count)}</strong><span>${count} ${count === 1 ? "block" : "blocks"}</span></div>
        <div class="bar-track"><div class="bar-fill" style="width:${percent}%;background:${course.color}"></div></div>
      </div>
    `;
  }).join("");
}

function renderMiniDays(count) {
  return `
    <div class="mini-days">
      ${lastNDaysDesc(count).map((key) => {
        const total = totalFor(key);
        return `
          <button class="mini-day ${key === todayKey ? "is-today" : ""}" data-action="open-edit" data-date="${key}">
            <span class="mini-day-name">${formatWeekdayShort(key)}</span>
            <span class="mini-day-value">${formatDuration(total)}</span>
            <span class="mini-day-blocks">${total} ${total === 1 ? "block" : "blocks"}</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function renderBarChart(keys, max) {
  return `
    <div class="bar-chart">
      ${keys.map((key) => {
        const total = totalFor(key);
        const height = total > 0 ? Math.max(4, (total / max) * 100) : 0;
        return `
          <button class="chart-col" data-action="open-edit" data-date="${key}" title="${formatDateShort(key)}: ${formatDuration(total)}">
            <span class="chart-value">${total || ""}</span>
            <span class="chart-track"><span class="chart-bar" style="height:${height}%"></span></span>
            <span class="chart-label">${formatWeekdayShort(key)}</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function renderHistoryTable(keys) {
  return `
    <div class="history-table">
      ${keys.slice().reverse().map((key) => {
        const total = totalFor(key);
        const counts = countsFor(key);
        return `
          <button class="history-row" data-action="open-edit" data-date="${key}">
            <span class="history-date">${formatDateShort(key)}${key === todayKey ? " · Today" : ""}</span>
            <span class="history-courses">
              ${COURSES.map((course) => `
                <span class="history-course"><span class="dot" style="background:${course.color}"></span>${counts[course.id] || 0}</span>
              `).join("")}
            </span>
            <span class="history-total">${formatDuration(total)}</span>
            <span class="history-edit">Edit</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function renderVariantA() {
  return `<main class="shell">${state.tab === "today" ? renderAToday() : renderADashboard()}</main>`;
}

function renderAToday() {
  const counts = countsFor(todayKey);
  const total = totalFor(todayKey);
  return `
    <section class="a-hero">
      <div class="eyebrow">${formatDateLong(today)}</div>
      <div class="a-total">${formatDuration(total)}</div>
      <div class="a-sub">${total} ${total === 1 ? "study block" : "study blocks"}</div>
      ${renderLogControls()}
      <p class="hint">One tap records one completed 30-minute block for the selected course.</p>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>By course</h2><span class="muted">${formatDuration(total)} total</span></div>
      ${renderCourseBars(counts, total)}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Last 7 days</h2><button class="text-button" data-action="tab" data-tab="dashboard">Open dashboard →</button></div>
      ${renderMiniDays(7)}
    </section>
  `;
}

function renderADashboard() {
  const keys14 = lastNDays(14);
  const keys7 = lastNDays(7);
  const total7 = sumBlocks(keys7);
  const total14 = sumBlocks(keys14);
  const courseTotals = totalsByCourse(keys14);
  const streak = currentStreak();
  const averageMinutes = (total7 * SLOT_MINUTES) / 7;

  return `
    <div class="page-head">
      <div><div class="eyebrow">Full dashboard</div><h1>Study overview</h1></div>
      <p class="muted">A calmer, single-column view. The history rows are clickable so you can try editing a past day.</p>
    </div>

    <div class="stat-grid">
      <div class="stat-card"><span>Last 7 days</span><strong>${formatDuration(total7)}</strong><small>${total7} blocks</small></div>
      <div class="stat-card"><span>Daily average</span><strong>${formatMinutes(averageMinutes)}</strong><small>per day</small></div>
      <div class="stat-card"><span>Current streak</span><strong>${streak} ${streak === 1 ? "day" : "days"}</strong><small>with at least one block</small></div>
    </div>

    <section class="panel">
      <div class="panel-head"><h2>Last 14 days</h2><span class="muted">${formatDuration(total14)} total</span></div>
      ${renderBarChart(keys14, maxBlocks(keys14))}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>By course</h2><span class="muted">Last 14 days</span></div>
      ${renderCourseBars(courseTotals, total14)}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>History</h2><span class="muted">Click a day to edit</span></div>
      ${renderHistoryTable(keys14)}
    </section>
  `;
}

function renderVariantB() {
  return `<main class="shell b-layout">${state.tab === "today" ? renderBToday() : renderBDashboard()}</main>`;
}

function renderBSidebar(label, keys) {
  const total = sumBlocks(keys);
  const totals = totalsByCourse(keys);
  return `
    <aside class="b-sidebar">
      <div class="b-summary">
        <span class="eyebrow">${label}</span>
        <strong>${formatDuration(total)}</strong>
        <span>${total} ${total === 1 ? "block" : "blocks"}</span>
      </div>
      <div class="b-course-list">
        ${COURSES.map((course) => `
          <div class="b-course">
            <div class="b-course-main"><span class="dot" style="background:${course.color}"></span><span>${course.name}</span></div>
            <div class="b-course-count">${totals[course.id] || 0}</div>
            <div class="b-course-actions">
              <button class="button small" data-action="remove-course-block" data-course="${course.id}" aria-label="Remove one ${course.name} block">−30m</button>
              <button class="button small" data-action="log-course" data-course="${course.id}" aria-label="Add one ${course.name} block">+30m</button>
            </div>
          </div>
        `).join("")}
      </div>
      <p class="hint">Each row adds or removes one 30-minute block. The buttons always act on today. ⌘Z / Ctrl+Z undoes the last change.</p>
    </aside>
  `;
}

function renderBToday() {
  const counts = countsFor(todayKey);
  const total = totalFor(todayKey);
  return `
    ${renderBSidebar("Today", lastNDaysDesc(1))}
    <section class="b-main">
      <div class="page-head">
        <div><div class="eyebrow">Today</div><h1>Course ledger</h1></div>
        <div class="b-date">${formatDateLong(today)}</div>
      </div>

      <section class="panel flush">
        <table class="ledger">
          <thead>
            <tr><th>Course</th><th>Blocks</th><th>Time</th><th>Share</th><th>Log</th></tr>
          </thead>
          <tbody>
            ${COURSES.map((course) => {
              const count = counts[course.id] || 0;
              const percent = total > 0 ? Math.round((count / total) * 100) : 0;
              return `
                <tr>
                  <td><span class="dot" style="background:${course.color}"></span>${course.name}</td>
                  <td>${count}</td>
                  <td>${formatDuration(count)}</td>
                  <td><span class="inline-bar"><span style="width:${percent}%;background:${course.color}"></span></span><span class="muted">${percent}%</span></td>
                  <td>
                    <div class="b-course-actions">
                      <button class="button small" data-action="remove-course-block" data-course="${course.id}" aria-label="Remove one ${course.name} block">−30m</button>
                      <button class="button small" data-action="log-course" data-course="${course.id}" aria-label="Add one ${course.name} block">+30m</button>
                    </div>
                  </td>
                </tr>
              `;
            }).join("")}
            <tr class="ledger-total">
              <td>Total</td><td>${total}</td><td>${formatDuration(total)}</td><td>100%</td><td></td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="panel">
        <div class="panel-head"><h2>Recent days</h2><button class="text-button" data-action="tab" data-tab="dashboard">Open dashboard →</button></div>
        ${renderMiniDays(7)}
      </section>
    </section>
  `;
}

function renderBDashboard() {
  const keys7 = lastNDays(7);
  const total7 = sumBlocks(keys7);
  const streak = currentStreak();
  return `
    ${renderBSidebar("Last 7 days", keys7)}
    <section class="b-main">
      <div class="page-head">
        <div><div class="eyebrow">Dashboard</div><h1>Weekly ledger</h1></div>
        <p class="muted">A dense, table-first view. Click any day to edit its course counts.</p>
      </div>

      <div class="stat-grid">
        <div class="stat-card"><span>Last 7 days</span><strong>${formatDuration(total7)}</strong><small>${total7} blocks</small></div>
        <div class="stat-card"><span>Current streak</span><strong>${streak} ${streak === 1 ? "day" : "days"}</strong><small>with at least one block</small></div>
      </div>

      <section class="panel flush">
        <table class="ledger">
          <thead>
            <tr>
              <th>Day</th>
              ${COURSES.map((course) => `<th><span class="dot" style="background:${course.color}"></span>${course.name}</th>`).join("")}
              <th>Total</th><th></th>
            </tr>
          </thead>
          <tbody>
            ${lastNDaysDesc(7).map((key) => {
              const counts = countsFor(key);
              const total = totalFor(key);
              return `
                <tr>
                  <td>${formatDateShort(key)}${key === todayKey ? " · Today" : ""}</td>
                  ${COURSES.map((course) => `<td>${counts[course.id] || 0}</td>`).join("")}
                  <td><strong>${formatDuration(total)}</strong></td>
                  <td><button class="text-button" data-action="open-edit" data-date="${key}">Edit</button></td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      </section>
    </section>
  `;
}

function renderVariantC() {
  return `<main class="shell">${state.tab === "today" ? renderCToday() : renderCDashboard()}</main>`;
}

function renderTimeline() {
  const bySlot = new Map(recordsFor(todayKey).map((record) => [record.slot, record]));
  const nowSlot = currentSlot();
  return Array.from({ length: SLOTS_PER_DAY }, (_, slot) => {
    const record = bySlot.get(slot);
    const course = record ? courseById(record.courseId) : null;
    const label = `${slotLabel(slot)}–${slotLabel(slot + 1)}`;
    return `
      <button
        class="slot ${course ? "is-filled" : ""} ${slot === nowSlot ? "is-now" : ""}"
        style="${course ? `background:${course.color}` : ""}"
        data-action="${course ? "open-edit" : "log-slot"}"
        data-date="${todayKey}"
        data-slot="${slot}"
        title="${label}${course ? ` · ${course.name}` : " · empty"}"
        aria-label="${label}${course ? `, ${course.name}` : ", empty"}"
      ></button>
    `;
  }).join("");
}

function renderCToday() {
  const counts = countsFor(todayKey);
  const total = totalFor(todayKey);
  return `
    <div class="c-hero">
      <div>
        <div class="eyebrow">${formatDateLong(today)}</div>
        <div class="c-total">${formatDuration(total)}</div>
        <div class="a-sub">${total} ${total === 1 ? "block" : "blocks"} today</div>
      </div>
      ${renderLogControls()}
    </div>

    <section class="panel timeline-panel">
      <div class="panel-head">
        <h2>Today's 30-minute timeline</h2>
        <span class="muted">Click an empty slot to log · click a block to edit</span>
      </div>
      <div class="timeline-wrap">
        <div class="timeline">${renderTimeline()}</div>
        <div class="timeline-labels"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
      </div>
      <p class="hint">This variant stores a start time for each block. If you like it, time-of-day becomes part of the data model.</p>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>By course</h2><span class="muted">${formatDuration(total)} total</span></div>
      ${renderCourseBars(counts, total)}
    </section>
  `;
}

function renderHeatmap() {
  const start = addDays(startOfWeek(today), -21);
  const keys = Array.from({ length: 28 }, (_, index) => dateKey(addDays(start, index)));
  const max = maxBlocks(keys);
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return `
    <div class="heatmap">
      ${weekdays.map((day) => `<div class="heatmap-head">${day}</div>`).join("")}
      ${keys.map((key) => {
        const total = totalFor(key);
        const percent = total > 0 ? Math.max(8, (total / max) * 100) : 0;
        return `
          <button class="heatmap-cell ${key === todayKey ? "is-today" : ""}" data-action="open-edit" data-date="${key}" title="${formatDateShort(key)}: ${formatDuration(total)}">
            <span class="heatmap-fill" style="height:${percent}%;background:var(--accent);opacity:${total > 0 ? 0.12 + 0.52 * (total / max) : 0}"></span>
            <span class="heatmap-day">${formatDayNumber(key)}</span>
            <span class="heatmap-count">${total ? `${total} blk` : ""}</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function renderCDashboard() {
  const keys28 = lastNDays(28);
  const total28 = sumBlocks(keys28);
  const totals = totalsByCourse(keys28);
  const streak = currentStreak();
  const averageMinutes = (total28 * SLOT_MINUTES) / 28;
  return `
    <div class="page-head">
      <div><div class="eyebrow">Dashboard</div><h1>Month at a glance</h1></div>
      <p class="muted">A heatmap-first view. Each cell is a study day; click one to edit it.</p>
    </div>

    <div class="stat-grid">
      <div class="stat-card"><span>Last 28 days</span><strong>${formatDuration(total28)}</strong><small>${total28} blocks</small></div>
      <div class="stat-card"><span>Daily average</span><strong>${formatMinutes(averageMinutes)}</strong><small>per day</small></div>
      <div class="stat-card"><span>Current streak</span><strong>${streak} ${streak === 1 ? "day" : "days"}</strong><small>with at least one block</small></div>
    </div>

    <section class="panel">
      <div class="panel-head"><h2>Last 28 days</h2><span class="muted">Click a day to edit</span></div>
      ${renderHeatmap()}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>By course</h2><span class="muted">Last 28 days</span></div>
      ${renderCourseBars(totals, total28)}
    </section>
  `;
}

function renderModal() {
  if (!state.editingDate) {
    modalRoot.innerHTML = "";
    return;
  }

  const key = state.editingDate;
  const counts = countsFor(key);
  const total = totalFor(key);
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-action="backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="edit-title">
        <div class="modal-head">
          <div>
            <div class="eyebrow">Edit study day</div>
            <h2 id="edit-title">${formatDateLong(parseDateKey(key))}${key === todayKey ? " · Today" : ""}</h2>
          </div>
          <button class="icon-button" data-action="close-edit" aria-label="Close">×</button>
        </div>

        <div class="modal-total"><strong>${formatDuration(total)}</strong><span>${total} ${total === 1 ? "block" : "blocks"}</span></div>

        <div class="edit-list">
          ${COURSES.map((course) => `
            <div class="edit-row">
              <div class="edit-course"><span class="dot" style="background:${course.color}"></span><span>${course.name}</span></div>
              <div class="stepper">
                <button class="step-button" data-action="edit-dec" data-date="${key}" data-course="${course.id}" aria-label="Remove one ${course.name} block">−</button>
                <span class="step-value">${counts[course.id] || 0}</span>
                <button class="step-button" data-action="edit-inc" data-date="${key}" data-course="${course.id}" aria-label="Add one ${course.name} block">+</button>
              </div>
            </div>
          `).join("")}
        </div>

        <div class="modal-foot">
          <button class="button danger" data-action="clear-day" data-date="${key}">Delete all blocks this day</button>
          <button class="button primary" data-action="close-edit">Done</button>
        </div>
        <p class="hint">Prototype stub: these edits update the in-memory sample data only. Reload to reset.</p>
      </div>
    </div>
  `;
}

function renderSwitcher() {
  const variant = VARIANTS.find((item) => item.key === state.variant);
  switcherRoot.innerHTML = `
    <div class="switcher" role="navigation" aria-label="Prototype variants">
      <button class="switch-arrow" data-action="variant-prev" aria-label="Previous variant">←</button>
      <span class="switch-label"><strong>${state.variant}</strong><span>${variant.name}</span></span>
      <button class="switch-arrow" data-action="variant-next" aria-label="Next variant">→</button>
    </div>
  `;
}

function setVariant(key) {
  state.variant = key;
  const url = new URL(window.location.href);
  url.searchParams.set("variant", key);
  try {
    window.history.replaceState(null, "", url);
  } catch (error) {
    window.location.href = url.href;
  }
  render();
}

function setTab(tab) {
  state.tab = tab;
  const url = new URL(window.location.href);
  url.searchParams.set("tab", tab);
  try {
    window.history.replaceState(null, "", url);
  } catch (error) {
    window.location.href = url.href;
  }
  render();
}

function cycleVariant(direction) {
  const index = VARIANTS.findIndex((variant) => variant.key === state.variant);
  const next = VARIANTS[(index + direction + VARIANTS.length) % VARIANTS.length];
  setVariant(next.key);
}

function handleClick(event) {
  const actionElement = event.target.closest("[data-action]");
  if (!actionElement) return;

  const action = actionElement.dataset.action;
  if (action === "backdrop" && event.target !== actionElement) return;

  switch (action) {
    case "tab":
      setTab(actionElement.dataset.tab);
      break;
    case "log":
      performMutation("Block logged", () => addRecord(todayKey, state.selectedCourse, currentSlot()));
      break;
    case "log-course":
      performMutation("Block logged", () => addRecord(todayKey, actionElement.dataset.course, currentSlot()));
      break;
    case "remove-course-block":
      performMutation("Block removed", () => removeRecord(todayKey, actionElement.dataset.course));
      break;
    case "log-slot":
      performMutation("Block logged", () => addRecord(actionElement.dataset.date, state.selectedCourse, Number(actionElement.dataset.slot)));
      break;
    case "open-edit":
      state.editingDate = actionElement.dataset.date;
      render();
      break;
    case "close-edit":
      state.editingDate = null;
      render();
      break;
    case "backdrop":
      state.editingDate = null;
      render();
      break;
    case "edit-inc":
      performMutation("Block added", () => addRecord(actionElement.dataset.date, actionElement.dataset.course, 0));
      break;
    case "edit-dec":
      performMutation("Block removed", () => removeRecord(actionElement.dataset.date, actionElement.dataset.course));
      break;
    case "clear-day":
      performMutation("Day cleared", () => clearDay(actionElement.dataset.date));
      break;
    case "undo":
      undo();
      break;
    case "redo":
      redo();
      break;
    case "dismiss-toast":
      toastRoot.innerHTML = "";
      break;
    case "variant-prev":
      cycleVariant(-1);
      break;
    case "variant-next":
      cycleVariant(1);
      break;
  }
}

function handleChange(event) {
  const select = event.target.closest('select[data-action="select-course"]');
  if (!select) return;
  state.selectedCourse = select.value;
}

function handleKeydown(event) {
  const active = document.activeElement;
  const tag = active ? active.tagName : "";
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(tag) || (active && active.isContentEditable);

  if (event.key === "Escape" && state.editingDate) {
    state.editingDate = null;
    render();
    return;
  }

  if (typing) return;

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }

  if (event.key === "ArrowLeft") {
    event.preventDefault();
    cycleVariant(-1);
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    cycleVariant(1);
  }
}

seedSampleData();
render();
document.addEventListener("click", handleClick);
document.addEventListener("change", handleChange);
document.addEventListener("keydown", handleKeydown);




# 01: Reorder courses in Manage Courses

**What to build:** Let the user set a manual order for active courses in Manage Courses, with an A–Z view, desktop drag-and-drop, keyboard reordering, and persistence.

**Blocked by:** None

**Status:** done

- [x] Every course persists a global `sortOrder`; existing data seeds from `createdAt`.
- [x] Manage Courses shows a Manual / A–Z segmented control; A–Z is a view and manual order survives toggling.
- [x] Active rows have a desktop-only drag handle when at least two active courses exist; dragging reorders and saves once on drop.
- [x] The handle supports Space/Enter lift, ArrowUp/Down move, Space/Enter drop, Escape cancel, with one undo entry per move.
- [x] Reordering is unavailable while A–Z is active or an inline edit form is open; the handle is not shown in those states or on mobile.
- [x] New courses append to the end; archiving keeps a course's global position; restoring returns it to the same relative slot, including after multiple archives and restores.
- [x] Manual order drives the sidebar, Today ledger, Day editor, Dashboard breakdown, and history, with active-first grouping in mixed views.
- [x] Reordering uses the existing undo/redo and toast.
- [x] The headless UI flow covers A–Z, keyboard reorder, reload persistence, undo/redo, restore slots (single, middle, reload, and multiple), add-at-end, and mobile handle hiding.

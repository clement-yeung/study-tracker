# Study Tracker

A personal tool for recording completed 30-minute study blocks and seeing how study time is distributed across courses.

## Language

**Study block**:
One completed 30-minute unit of study, attributed to exactly one course.
_Avoid_: Session, pomodoro, interval

**Study count**:
The number of completed study blocks recorded for a study day.
_Avoid_: Minutes, duration

**Study day**:
The local calendar day, running from local midnight to local midnight.
_Avoid_: Session, rolling day

**Course**:
A user-defined study category with a name and colour. Every study block belongs to exactly one course.
_Avoid_: Subject, class, tag

**Data file**:
A JSON file the user connects from Manage courses so every change is mirrored alongside browser storage.
_Avoid_: Database, backend, sync server

**Active course**:
A course available for new study blocks and shown in the daily logging view.
_Avoid_: Current course, open course

**Archived course**:
A course hidden from new logging whose historical study blocks remain counted and visible. It can be restored to active.
_Avoid_: Deleted course, inactive course

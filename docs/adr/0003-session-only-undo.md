# Keep undo in memory for the session

Every data change pushes a snapshot onto an in-memory undo stack, and redo is available until the next change. The stack is not persisted, so reloading starts with no undo history.

This covers immediate misclicks without making the stored data format or startup path more complex. Destructive actions still ask for confirmation: deleting a day's blocks, deleting an empty course, and replacing all data on import. Courses with recorded blocks cannot be deleted; they can only be archived, so undo never has to protect a course's history from an accidental destructive action.

# Store course order as a global sortOrder

Every course, active or archived, carries a numeric `sortOrder` in one shared sequence. Manage Courses writes it when the user reorders the active list, and every course list filters and sorts by it. A–Z is a view only and never rewrites the manual order. New courses get the next position.

Archiving and restoring only change status; a course keeps its position in the shared sequence, so restoring returns it to the same relative slot even when several archived courses are restored in any order. Reordering the active list reassigns the active slots and leaves archived positions alone. Existing data with no `sortOrder` is seeded from `createdAt` order on load, with missing courses inserted by `createdAt` among those that already have an order, so the document version stays 2.

Views that mix active and archived courses group active first, then archived, with the shared manual order inside each group.

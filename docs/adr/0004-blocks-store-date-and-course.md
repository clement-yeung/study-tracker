# A study block stores a date and a course, not a start time

A study block is one completed 30-minute unit attributed to one course on one study day. It does not store a start time or a duration.

Storing only the date keeps logging to one click and avoids asking the user to reconstruct when a block happened. The trade-off is that time-of-day timelines and hourly analysis are out of scope. If those become important, this decision has to be revisited before adding start times, because old blocks would have no time to migrate.

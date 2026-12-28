# A project's mark

The migration `src/core/storage/migration-steps/project-marks.ts` adds three nullable columns to `projects` (`docs/project-marks.md`):

- `mark_color`: a name from `PROJECT_COLORS`, null for no color.
- `mark_emoji`: one emoji, null for none.
- `mark_side`: `left`, `right` or `both` beside an emoji, null without one.

`ProjectStore` is their only writer, and no published view reads them.
`setMark` saves a person's choice, and `insert` restores the mark of a project an import adds.
A project the import finds already there keeps its own row, mark included (`adopt`).
Every project already there keeps the three null, so its keys look as they did.
A color or a side this build does not know reads as none.
The task export's project line carries the mark when there is one, and an export without it reads as before.
An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
Dropping the three columns and the migration's history row undoes it.
The format revision therefore stays at 1.

# Inactive projects

The migration `src/core/storage/migration-steps/inactive-projects.ts` adds one nullable column to `projects` (`docs/project-focus.md`, "Inactive projects"):

- `inactive_at`: when a person moved the project to Inactive, null for a project in the project row.

`ProjectStore` is its only writer (`setInactive`, and `revive`, which clears it), and no published view reads it.
Every project already there keeps null, so the row looks as it did.
The task export's project line carries `inactiveAt` for an inactive project, and an export without it reads as before.
An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
Dropping the column and the migration's history row undoes it.
The format revision therefore stays at 1.

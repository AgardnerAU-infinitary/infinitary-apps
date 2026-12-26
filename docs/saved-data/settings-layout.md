# Two-pane Settings layout

The optional two-pane Settings layout for General and Appearance (`settingsLayout`) is the `settings-layout` settings row,
written only while it is `two`,
so a profile with nothing chosen needs no migration and an older build ignores the row and keeps the single centred column.
The appearance it hands a view carries `settingsLayout` only for a view whose hello lists the `settings-layout` change (`unreadLook`),
since an older view's strict look refuses a field it does not know.

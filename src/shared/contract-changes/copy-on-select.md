The look may carry `copyOnSelect`, whether words selected with the pointer go straight to the clipboard; without it the setting is off.
Views without this change are not sent the field, and an older build never reads the saved row that holds it.
A panel reads the choice as `{ on }` through `settings.current` under the name `copy-on-select`; it cannot change it.
A home without this change refuses that name, and a window on another computer answers it from its own look.
A window hands a choice made beside a home without this change to a home with it through `inf:settings:copy-on-select:set`, which changes only that field of the look the home holds.
A window that quits says so with `inf:own-window:leaving`, and a first mate that never heard it treats a dropped connection as lost contact and refuses to confirm Copy on select Off until the window returns.

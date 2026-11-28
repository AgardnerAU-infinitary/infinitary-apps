The look may carry `copyOnSelect`, whether words selected with the pointer go straight to the clipboard; without it the setting is off.
Views without this change are not sent the field, and an older build never reads the saved row that holds it.
A panel reads the choice as `{ on }` through `settings.current` under the name `copy-on-select`; it cannot change it.
A home without this change refuses that name, and a window on another computer answers it from its own look.

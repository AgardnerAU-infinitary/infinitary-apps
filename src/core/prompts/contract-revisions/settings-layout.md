# Add settings-layout action for two-pane Settings layout

Grounded in INA-242 (approved plan for issue #2996): adds the `settings-layout` action to `src/shared/appearanceActions.ts` (surfaced through `app_change` and `app_state`), allowing the first mate to switch Settings between `single` (default) and `two` columns for General and Appearance on wide desktop windows when asked.

- **One home:** `appearanceLines["settings-layout"]` in `src/shared/appearanceActions.ts` (reaches `app_change` and `app_state` through the shared action catalog; no core prompt prose added).
- **Fixed-context cost:** ~65 estimated tokens for the action name, schema (`{ layout: "single" | "two" }`), and description line.
- **No served sentences removed or altered.**

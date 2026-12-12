import { typingTarget } from "../app/notTypingKeys";

/**
 * An edit in progress in Settings (docs/settings-window.md, "Moving Settings"): a field a person
 * typed into that still holds what they typed. Moving Settings to its own window unmounts this
 * window's tabs and drops such a draft, which may be a secret, so the move waits until they save
 * or cancel (which removes or empties the field).
 */
const typed = new WeakSet<Element>();

/** Whether the field can hold a person's own text: a filter box (`data-settings-filter`), a search field and a read-only field cannot. */
function editable(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return false;
  if (!typingTarget(target) || target.readOnly) return false;
  if (target instanceof HTMLInputElement && target.type === "search") return false;
  return (
    target.closest("[data-settings-section]") !== null && !target.matches("[data-settings-filter]")
  );
}

/** Notes what a person types into Settings fields, for as long as the page runs. */
export function followSettingsEdits(): () => void {
  const note = (event: Event) => {
    if (editable(event.target)) typed.add(event.target);
  };
  document.addEventListener("input", note, true);
  return () => document.removeEventListener("input", note, true);
}

/** Whether a field in the open Settings tab still holds what a person typed into it. */
export function settingsEditing(): boolean {
  if (typeof document === "undefined") return false;
  for (const field of document.querySelectorAll(
    "[data-settings-section] input, [data-settings-section] textarea",
  )) {
    if (typed.has(field) && (field as HTMLInputElement).value !== "") return true;
  }
  return false;
}

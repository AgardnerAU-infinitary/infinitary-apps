import { typingTarget } from "../app/notTypingKeys";

/**
 * An edit in progress in Settings (docs/settings-window.md, "Moving Settings"): something a person
 * changed that Settings has not saved yet. Moving Settings to its own window unmounts this
 * window's tabs and drops such a draft, which may be a secret, so the move waits until they save
 * or cancel.
 *
 * A control that knows its own state says so with `data-settings-draft="dirty"` while it differs
 * from what is saved or a save is still running, and `"clean"` otherwise: Automation's form and the
 * cost limit do. Any other `<form>` holds an edit from the first thing a person changes in it until
 * it goes away, which is what a successful save or a cancel does; a refused save keeps it. Any
 * other field outside a form saves when focus leaves it or on Enter, so it holds an edit only while
 * it is focused and differs from what it held when focus arrived or Enter was last pressed.
 */
const changed = new WeakSet<Element>();
const atRest = new WeakMap<Element, string>();

type Typed = HTMLInputElement | HTMLTextAreaElement;

/** Whether a person's own entry in this control is a draft: a filter box, a search field and a read-only field are not. */
function counts(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target.closest("[data-settings-section]") === null ||
    target.matches("[data-settings-filter]")
  )
    return false;
  if (target instanceof HTMLInputElement) {
    return target.type !== "search" && !target.readOnly;
  }
  return (
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLTextAreaElement && !target.readOnly)
  );
}

function isText(target: EventTarget | null): target is Typed {
  return (
    (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
    typingTarget(target)
  );
}

/** Notes what a person changes in Settings, for as long as the page runs. */
export function followSettingsEdits(): () => void {
  const edit = (event: Event) => {
    if (!counts(event.target)) return;
    const form = event.target.closest("form");
    if (form) changed.add(form);
  };
  const arrive = (event: Event) => {
    if (isText(event.target)) atRest.set(event.target, event.target.value);
  };
  const enter = (event: KeyboardEvent) => {
    if (event.key === "Enter" && isText(event.target)) atRest.set(event.target, event.target.value);
  };
  document.addEventListener("input", edit, true);
  document.addEventListener("change", edit, true);
  document.addEventListener("focusin", arrive, true);
  document.addEventListener("keydown", enter, true);
  return () => {
    document.removeEventListener("input", edit, true);
    document.removeEventListener("change", edit, true);
    document.removeEventListener("focusin", arrive, true);
    document.removeEventListener("keydown", enter, true);
  };
}

/** Whether the open Settings tab holds a draft a move to another window would drop. */
export function settingsEditing(): boolean {
  if (typeof document === "undefined") return false;
  if (document.querySelector('[data-settings-section] [data-settings-draft="dirty"]') !== null)
    return true;
  for (const form of document.querySelectorAll("[data-settings-section] form")) {
    if (changed.has(form) && !form.hasAttribute("data-settings-draft")) return true;
  }
  const field = document.activeElement;
  return (
    isText(field) &&
    counts(field) &&
    field.closest("form") === null &&
    !field.hasAttribute("data-settings-draft") &&
    atRest.has(field) &&
    field.value !== atRest.get(field)
  );
}

import { useShellStore } from "./store";

type Field = HTMLInputElement | HTMLTextAreaElement;

type SelectionSpan = {
  anchor: Node | null;
  anchorOffset: number;
  focus: Node | null;
  focusOffset: number;
};

function selectionSpan(): SelectionSpan | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return;
  return {
    anchor: selection.anchorNode,
    anchorOffset: selection.anchorOffset,
    focus: selection.focusNode,
    focusOffset: selection.focusOffset,
  };
}

function sameSpan(a: SelectionSpan, b: SelectionSpan | undefined): boolean {
  return (
    a.anchor === b?.anchor &&
    a.anchorOffset === b.anchorOffset &&
    a.focus === b.focus &&
    a.focusOffset === b.focusOffset
  );
}

type Press = {
  x: number;
  y: number;
  from?: SelectionSpan;
  selecting: boolean;
  field?: Field;
  start?: number | null;
  end?: number | null;
};

/** A view that owns its own selection never borrows focus or text from a frame. */
export function followCopyOnSelect(): void {
  let pressed: Press | undefined;
  const clear = () => {
    pressed = undefined;
  };
  window.addEventListener(
    "mousedown",
    (event) => {
      if (!event.isTrusted) return;
      clear();
      if (!useShellStore.getState().copyOnSelect || event.button !== 0) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest("a, button, [role=link], iframe")) return;
      const { clientX: x, clientY: y } = event;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        if (target.type === "password" || target.selectionStart === null) return;
        pressed = {
          x,
          y,
          selecting: false,
          field: target,
          start: target.selectionStart,
          end: target.selectionEnd,
        };
        return;
      }
      const from = selectionSpan();
      pressed = { x, y, selecting: false, ...(from ? { from } : {}) };
    },
    true,
  );
  document.addEventListener(
    "selectstart",
    (event) => {
      if (event.isTrusted && pressed) pressed.selecting = true;
    },
    true,
  );
  window.addEventListener(
    "mouseup",
    (event) => {
      if (!event.isTrusted || event.button !== 0) return;
      const press = pressed;
      clear();
      if (!press || !useShellStore.getState().copyOnSelect || !document.hasFocus()) return;
      // A tiny pointer movement is still a click; only a drag or a multi-click selects here.
      if (event.detail < 2 && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4)
        return;
      const active = document.activeElement;
      if (press.field) {
        if (active !== press.field || press.field.type === "password") return;
        const { selectionStart: start, selectionEnd: end } = press.field;
        if (start === null || start === end || (start === press.start && end === press.end)) return;
      } else {
        if (!press.selecting || active instanceof HTMLIFrameElement) return;
        const span = selectionSpan();
        if (!span || sameSpan(span, press.from)) return;
      }
      // Use Chromium's native Copy while the release still owns focus. A later IPC
      // copy could act in a different document, and copying text alone loses formatting.
      document.execCommand("copy");
    },
    true,
  );
  window.addEventListener("blur", clear);
  window.addEventListener("dragstart", clear, true);
  window.addEventListener("keydown", clear, true);
  useShellStore.subscribe((state, prior) => {
    if (state.copyOnSelect !== prior.copyOnSelect) clear();
  });
}

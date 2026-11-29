import type { BrowserWindow, MouseInputEvent, WebContents } from "electron";
import { TASK_KEY_IN_TEXT } from "../shared/taskKeys";
import { systemDoubleClickMs } from "./doubleClickTime";
import type { PreferenceSource } from "./windowSize";

/** A pointer drag shorter than this many pixels is a click, not a selection. */
const DRAG_PIXELS = 4;

/** The isolated world the window's own script runs in, in every frame; no page script shares it. */
const READING_WORLD = "copy-on-select";

/** The function the window's script calls, in its own world only, when a trusted release lands. */
const BINDING = "__copyOnSelectReleased";

/**
 * How long after the window's own pointer release a document may still report the press that began
 * it: the renderer takes input after the window has seen it. A newer press ends the gesture first,
 * so a report this far out can never belong to a later one.
 */
const INPUT_LAG_MS = 250;

/** A read that takes longer than this is dropped: the gesture it belongs to is over. */
const READ_MS = 500;

/**
 * How long a document's script obeys the window after the window last said it was there. The window
 * renews it every RENEW_MS while its channel stands; a script the channel no longer reaches goes
 * inert once it runs out, because only the window's channel can take the script out.
 */
const LEASE_MS = 10_000;
const RENEW_MS = 3_000;

/** How long a copy command already sent may still run after it was sent: a longer delay finds the gesture over. */
const COPY_MS = 150;
/** A link's question to its document is dropped after this long, and the click then opens nothing. */
const LINK_MS = 300;

export type Press = { x: number; y: number; clicks: number };

/**
 * Whether a left-button release ends a pointer selection. The document says
 * only whether the gesture made a selection of words (identical words selected
 * again count; an old selection the gesture never touched, blank space and a
 * password do not), and the gesture must have been a drag or a second or
 * third click. The words themselves never leave the document.
 */
export function releaseSelects(
  press: Press,
  release: { x: number; y: number },
  eligible: boolean,
): boolean {
  return eligible && mayBeSelection(press, release);
}

/** Whether the pointer's own travel and clicks could have made a selection; a plain click never reads a frame. */
export function mayBeSelection(press: Press, release: { x: number; y: number }): boolean {
  if (press.clicks >= 2) return true;
  return Math.hypot(release.x - press.x, release.y - press.y) >= DRAG_PIXELS;
}

/**
 * Installed in each frame while the switch is on, so it hears the press
 * before any handler of the page's. A trusted press arms the frame and keeps
 * where the pointer went down; a trusted release keeps where it came up. The
 * first press of a click sequence also takes the selection as it stood and
 * counts the selection events until the frame is read. It runs in an
 * isolated world the window reaches through Chromium's own debugging
 * channel, in the main frame and in every card's sandboxed frame alike, so no
 * page script can reach its state or forge a press.
 */
// i18n-exempt: a script run in the page, read by no person
const SETUP = `
  globalThis.__copyOnSelect?.dispose();
  const state = (globalThis.__copyOnSelect = (() => {
    const s = { id: Math.random().toString(36).slice(2) + Date.now().toString(36), lease: Date.now() + ${LEASE_MS}, suppressed: false, presses: [], starts: [], widenTo: null, changes: 0, armed: false, clicks: 1, base: null, at: 0, upAt: 0, down: null, up: null, fromOff: null, toOff: null, downValue: null, from: null, to: null, downEl: null, atUp: null, read: null, timer: 0 };
    const snap = () => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        return { field, start: field.selectionStart, end: field.selectionEnd };
      }
      const selection = getSelection();
      return { field: null, range: selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null };
    };
    const differs = (a, b) => {
      if (!a || !b || a.field !== b.field) return true;
      if (a.field) return a.start !== b.start || a.end !== b.end;
      if (!a.range || !b.range) return a.range !== b.range;
      return a.range.compareBoundaryPoints(Range.START_TO_START, b.range) !== 0 ||
        a.range.compareBoundaryPoints(Range.END_TO_END, b.range) !== 0;
    };
    // Where in a field's own text a point falls, found by laying the same text out in a copy of the field
    // for a moment and asking the browser which caret lies under the point: the pointer's own offset,
    // which the field's selection is then compared with. Null when the layout cannot say.
    const offsetAt = (field, x, y) => {
      // A password's text is never laid out in the document, not even for a moment.
      if (field instanceof HTMLInputElement && field.type === "password") return null;
      const style = getComputedStyle(field);
      const rect = field.getBoundingClientRect();
      const mirror = document.createElement("div");
      const m = mirror.style;
      for (const name of ["font", "letterSpacing", "textTransform", "textIndent", "wordSpacing", "tabSize", "textAlign", "direction", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "overflowWrap", "wordBreak"]) m[name] = style[name];
      const multi = field instanceof HTMLTextAreaElement;
      m.boxSizing = "border-box";
      m.position = "fixed";
      m.margin = "0";
      m.border = "0";
      m.left = (rect.left + field.clientLeft) + "px";
      m.top = (rect.top + field.clientTop) + "px";
      m.width = field.clientWidth + "px";
      m.height = field.clientHeight + "px";
      m.overflow = "hidden";
      m.zIndex = "2147483647";
      m.whiteSpace = multi ? "pre-wrap" : "pre";
      const inner = document.createElement("div");
      inner.style.cssText = "position:relative;left:" + (-field.scrollLeft) + "px;top:" + (-field.scrollTop) + "px";
      const text = document.createTextNode(field.value);
      inner.append(text);
      mirror.append(inner);
      document.documentElement.append(mirror);
      try {
        // A one-line field centres its text, so the line is asked at its own middle.
        const line = multi ? y : rect.top + field.clientTop + parseFloat(style.paddingTop) + parseFloat(style.lineHeight === "normal" ? style.fontSize : style.lineHeight) / 2;
        const hit = document.caretRangeFromPoint(x, line);
        if (!hit) return null;
        if (hit.startContainer === text) return hit.startOffset;
        return mirror.contains(hit.startContainer) ? (hit.startOffset === 0 ? 0 : field.value.length) : null;
      } catch { return null; } finally { mirror.remove(); }
    };
    // A script the window's channel no longer renews does nothing: it neither samples nor mirrors.
    const alive = () => Date.now() < s.lease;
    s.renew = (until) => { s.lease = until; };
    // Whether the page left the browser no selection to make at the press: user-select none there,
    // a text field's own style included, since a field the page marked so is not one the person selects in.
    const unselectable = (el) => {
      for (let n = el instanceof Element ? el : null; n; n = n.parentElement) {
        const style = getComputedStyle(n);
        const value = style.userSelect || style.webkitUserSelect;
        if (value === "none") return true;
        if (value && value !== "auto") return false;
      }
      return false;
    };
    s.snap = snap;
    s.differs = differs;
    s.moved = () => differs(s.base, snap());
    s.words = () => {
      try {
        const field = document.activeElement;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
          const { selectionStart: a, selectionEnd: b } = field;
          return field.type !== "password" && a !== null && b !== null && a !== b ? field.value.slice(a, b) : "";
        }
        const selection = getSelection();
        return selection && !selection.isCollapsed ? String(selection) : "";
      } catch { return ""; }
    };
    // A task key as the project writes it (src/shared/taskKeys.ts): the only span a lone double-click is widened to.
    // The key sitting exactly at [low, high) of a text, by the shared matcher with its own surrounding-text boundaries; null otherwise.
    const keyAt = (text, low, high) => {
      for (const match of text.matchAll(new RegExp(${JSON.stringify(TASK_KEY_IN_TEXT)}, "g"))) {
        if (match.index === low && match[0].length === high - low) return match[0];
      }
      return null;
    };
    const blockText = (block) => { const all = document.createRange(); all.selectNodeContents(block); return all.toString(); };
    const blockOf = (node) => {
      let el = node.nodeType === 1 ? node : node.parentElement;
      while (el && getComputedStyle(el).display.startsWith("inline")) el = el.parentElement;
      return el;
    };
    // Two positions are the same spot when nothing but blank space lies between them.
    const sameSpot = (an, ao, bn, bo) => {
      const at = document.createRange();
      at.setStart(an, ao);
      at.collapse(true);
      const side = at.comparePoint(bn, bo);
      if (side === 0) return true;
      const gap = document.createRange();
      if (side < 0) { gap.setStart(bn, bo); gap.setEnd(an, ao); } else { gap.setStart(an, ao); gap.setEnd(bn, bo); }
      return gap.toString().trim() === "";
    };
    // The word-like pieces of a text, as the browser's own word breaking cuts it.
    const pieces = (text) => {
      const out = [];
      for (const piece of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
        if (piece.isWordLike) out.push([piece.index, piece.index + piece.segment.length]);
      }
      return out;
    };
    // The piece a caret offset touches: the one it lies inside or at an edge of (a caret at an edge belongs to both neighbours).
    const touching = (text, at) => pieces(text).filter(([from, to]) => from <= at && at <= to);
    // A task key such as INA-32 is one word to a person though the browser breaks it at the hyphen: the
    // pieces joined by hyphens or underscores with nothing else between them.
    const widen = (text, from, to) => {
      const all = pieces(text);
      let low = from;
      let high = to;
      for (;;) {
        const before = all.find(([, end]) => end === low - 1 && "-_".includes(text[low - 1]));
        if (!before) break;
        low = before[0];
      }
      for (;;) {
        const after = all.find(([start]) => start === high + 1 && "-_".includes(text[high]));
        if (!after) break;
        high = after[1];
      }
      return keyAt(text, low, high) === null ? [from, to] : [low, high];
    };
    // Whether the selection standing, as offsets in the text, is the whole word the pointer's points fall in
    // (from the word at the first to the word at the last, which blank space may follow); a lone double-click
    // is then widened to its whole key.
    const wordsMatch = (text, first, last, selStart, selEnd) => {
      for (const [start] of touching(text, first)) {
        for (const [, end] of touching(text, last)) {
          if (selStart === start && selEnd >= end && text.slice(end, selEnd).trim() === "") {
            return [start, end];
          }
        }
      }
      return null;
    };
    // Whether the person's own pointer made the selection: the one that stood as the release began
    // (before any page handler of that event ran) is still the one standing, and it is what the
    // press and release points, kept as they happened, and the click count would select.
    s.attributed = () => {
      s.widenTo = null;
      const inField = s.downEl instanceof HTMLInputElement || s.downEl instanceof HTMLTextAreaElement;
      // A release outside a field has no page caret to ask; the field's own endpoint stands in for it.
      if (!s.down || !s.up || !s.from || (!s.to && !inField) || !s.atUp || s.suppressed) return false;
      // The words as the release began are the ones standing now, not merely a range or offsets.
      if (differs(s.atUp, snap()) || s.atUp.words !== s.words()) return false;
      const dragged = Math.hypot(s.up.x - s.down.x, s.up.y - s.down.y) >= ${DRAG_PIXELS};
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        const a = field.selectionStart;
        const b = field.selectionEnd;
        if (s.downEl !== field || a === null || b === null || a === b) return false;
        // The offsets the pointer's own press and release fall on in the field's text as it stood at the press.
        const from = s.fromOff;
        const to = s.toOff;
        if (field.value !== s.downValue || from === null || to === null) return false;
        const low = dragged || s.clicks <= 1 ? Math.min(from, to) : from;
        const high = dragged || s.clicks <= 1 ? Math.max(from, to) : from;
        if (s.clicks <= 1) return a === low && b === high;
        const value = field.value;
        if (s.clicks === 2) {
          const found = wordsMatch(value, low, high, a, b);
          if (!found) return false;
          const whole = widen(value, found[0], found[1]);
          if (!dragged && (whole[0] !== found[0] || whole[1] !== found[1])) s.widenTo = [whole[0], whole[1], keyAt(value, whole[0], whole[1])];
          return true;
        }
        if (field instanceof HTMLInputElement) return a === 0 && b === value.length;
        const lineStart = value.lastIndexOf("\\n", low - 1) + 1;
        const lineEnd = value.indexOf("\\n", high) === -1 ? value.length : value.indexOf("\\n", high);
        return a === lineStart && (b === lineEnd || b === lineEnd + 1);
      }
      const selection = getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
      const range = selection.getRangeAt(0);
      // The browser announces the selection it starts for the pointer; a page-made range arrives with no such start.
      // That start must lie at the press: it names a node holding, or held by, the node the press caret is in.
      const pressed = s.from.startContainer;
      const at = (start) => { try { return start.target === pressed || start.target.contains(pressed) || pressed.contains(start.target); } catch { return false; } };
      if (!s.starts.some((start) => !start.defaultPrevented && at(start))) return false;
      const forward = s.from.compareBoundaryPoints(Range.START_TO_START, s.to) <= 0;
      if (s.clicks <= 1) {
        const first = forward ? s.from : s.to;
        const last = forward ? s.to : s.from;
        return sameSpot(range.startContainer, range.startOffset, first.startContainer, first.startOffset) &&
          sameSpot(range.endContainer, range.endOffset, last.startContainer, last.startOffset);
      }
      const first = dragged && !forward ? s.to : s.from;
      const last = dragged && !forward ? s.from : dragged ? s.to : s.from;
      const inside = (point) => range.isPointInRange(point.startContainer, point.startOffset);
      if (!inside(first) || !inside(last)) return false;
      const topBlock = blockOf(first.startContainer);
      const endBlock = blockOf(last.startContainer);
      if (!topBlock || !endBlock) return false;
      if (s.clicks === 2) {
        if (topBlock !== endBlock || !topBlock.contains(range.startContainer) || !topBlock.contains(range.endContainer)) return false;
        // Offsets of the browser's selection and of the pointer's points in the block's own text.
        const text = blockText(topBlock);
        const index = (container, offset) => {
          const lead = document.createRange();
          lead.selectNodeContents(topBlock);
          lead.setEnd(container, offset);
          return lead.toString().length;
        };
        const found = wordsMatch(
          text,
          index(first.startContainer, first.startOffset),
          index(last.startContainer, last.startOffset),
          index(range.startContainer, range.startOffset),
          index(range.endContainer, range.endOffset),
        );
        if (!found) return false;
        const whole = widen(text, found[0], found[1]);
        if (!dragged && (whole[0] !== found[0] || whole[1] !== found[1])) s.widenTo = { block: topBlock, span: whole, key: keyAt(text, whole[0], whole[1]) };
        return true;
      }
      // A triple-click selects the whole block under the first point through the one under the last.
      return sameSpot(range.startContainer, range.startOffset, topBlock, 0) &&
        sameSpot(range.endContainer, range.endOffset, endBlock, endBlock.childNodes.length);
    };
    // Makes the selection the whole key a lone double-click landed in, when the browser took only a piece of it.
    s.widenNow = () => {
      const target = s.widenTo;
      s.widenTo = null;
      if (!target) return;
      const field = document.activeElement;
      if (Array.isArray(target)) {
        // Only while the very key found at the release still stands at the same range and the words standing lie inside it.
        if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && keyAt(field.value, target[0], target[1]) === target[2] && field.selectionStart >= target[0] && field.selectionEnd <= target[1]) field.setSelectionRange(target[0], target[1]);
        return;
      }
      const whole = keyAt(blockText(target.block), target.span[0], target.span[1]);
      const standing = String(getSelection()).trim();
      if (whole === null || whole !== target.key || standing === "" || !whole.includes(standing)) return;
      const pointAt = (index, end) => {
        const walker = document.createTreeWalker(target.block, NodeFilter.SHOW_TEXT);
        let passed = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const length = node.nodeValue.length;
          if (index < passed + length || (end && index === passed + length)) return [node, index - passed];
          passed += length;
        }
        return null;
      };
      const from = pointAt(target.span[0], false);
      const to = pointAt(target.span[1], true);
      if (from && to) getSelection().setBaseAndExtent(from[0], from[1], to[0], to[1]);
    };
    const released = (event) => {
      if (!alive() || !event.isTrusted || event.button !== 0 || !s.armed || s.up) return;
      // A page that cancelled the press or the start of the selection left the browser none to make.
      s.suppressed = s.presses.some((press) => press.defaultPrevented) || s.starts.some((start) => start.defaultPrevented) || unselectable(s.downEl);
      s.up = { x: event.clientX, y: event.clientY };
      s.to = document.caretRangeFromPoint(event.clientX, event.clientY);
      const lifted = s.downEl;
      s.toOff = null;
      if (lifted instanceof HTMLInputElement || lifted instanceof HTMLTextAreaElement) {
        const box = lifted.getBoundingClientRect();
        const x = event.clientX;
        const y = event.clientY;
        const outside = x < box.left || x > box.right || y < box.top || y > box.bottom;
        const clamp = (v, low, high) => Math.min(Math.max(v, low), Math.max(low, high));
        s.toOff = offsetAt(lifted, outside ? clamp(x, box.left + 1, box.right - 1) : x, outside ? clamp(y, box.top + 1, box.bottom - 1) : y);
        // Past the field's edge the browser extends its own selection to that side's end of the text: above or below to the start or end, and, in a one-line input, left or right likewise; in a textarea a release beside the text keeps the nearest line's caret.
        if (outside && lifted.type !== "password") {
          const single = lifted instanceof HTMLInputElement;
          if (y < box.top || (single && x < box.left)) s.toOff = 0;
          else if (y > box.bottom || (single && x > box.right)) s.toOff = lifted.value.length;
        }
      }
      s.atUp = { ...snap(), words: s.words() };
      s.upAt = Date.now();
      clearTimeout(s.timer);
      s.timer = setTimeout(() => { s.armed = false; }, 400);
      try { globalThis.${BINDING}?.(JSON.stringify({ doc: s.id, at: s.at, up: s.upAt, clicks: s.clicks })); } catch {}
    };
    const count = (event) => { if (alive() && event.isTrusted && s.armed) s.changes += 1; };
    const cancel = () => { s.armed = false; s.read = null; };
    const hear = [
      ["selectionchange", count],
      ["select", count],
      ["selectstart", (event) => { if (alive() && event.isTrusted && s.armed) s.starts.push(event); }],
      // Any key, or the window losing focus, ends the gesture in the document too, so a copy already on its way finds it gone.
      ["keydown", (event) => { if (event.isTrusted) cancel(); }],
      ["blur", (event) => { if (event.target === window) cancel(); }],
      ["mousedown", (event) => {
        if (!alive() || !event.isTrusted) return;
        if (event.button !== 0) { cancel(); return; }
        s.read = null;
        clearTimeout(s.timer);
        if (event.detail <= 1) { s.changes = 0; s.base = snap(); s.presses = []; }
        // Only a start the browser announced for this very press counts, so none carries over from an earlier click of the sequence.
        s.starts = [];
        s.presses.push(event);
        s.clicks = Math.max(event.detail, 1);
        s.down = { x: event.clientX, y: event.clientY };
        s.from = document.caretRangeFromPoint(event.clientX, event.clientY);
        s.downEl = document.elementFromPoint(event.clientX, event.clientY);
        const pressed = s.downEl;
        const inField = pressed instanceof HTMLInputElement || pressed instanceof HTMLTextAreaElement;
        s.fromOff = inField ? offsetAt(pressed, event.clientX, event.clientY) : null;
        s.downValue = inField && pressed.type !== "password" ? pressed.value : null;
        s.toOff = null;
          s.up = null;
        s.to = null;
        s.atUp = null;
        s.upAt = 0;
        s.armed = true;
        s.at = Date.now();
      }],
      // The pointer's release is heard first at the window, before any handler of the page's, and the
      // first of its pointer and mouse events takes the selection as it stood.
      ["pointerup", released],
      ["mouseup", released],
    ];
    for (const [type, handler] of hear) window.addEventListener(type, handler, true);
    // A script the window's channel never renewed is taken out for good a lease after it went inert.
    s.sweep = setInterval(() => { if (Date.now() > s.lease + ${LEASE_MS}) s.dispose(); }, ${RENEW_MS});
    s.dispose = () => {
      clearTimeout(s.timer);
      clearInterval(s.sweep);
      Object.assign(s, { armed: false, read: null, atUp: null, base: null, from: null, to: null, down: null, up: null, downEl: null, downValue: null, presses: [], starts: [], widenTo: null });
      for (const [type, handler] of hear) {
        window.removeEventListener(type, handler, true);
        document.removeEventListener(type, handler, true);
      }
      delete globalThis.__copyOnSelect;
    };
    return s;
  })());`;

/**
 * Whether a frame holds a selection of words the pointer made, after a short
 * wait, because the page queues its selection events as tasks and the ones a
 * gesture made must run before counting. A frame the pointer never pressed in,
 * or pressed in for another gesture than the one asked about, answers with
 * nothing and keeps its arming. The one that did names its document, whether it
 * holds focus itself (not as the parent of a frame that does), and whether the
 * person's own pointer made the selection (the words are the span between where
 * it went down and came up, or a word or paragraph under the click, or a
 * field's own text, and are those that stood as the release began). The words
 * stay in the document, kept for the copy. A password field reads as
 * nothing, and so do the words of a field the person left, which the document
 * reports as a collapsed selection.
 */
// i18n-exempt: a script run in the page, read by no person
export const readSelection = (doc: string, at: number, up: number) => `(async () => {
  const state = globalThis.__copyOnSelect;
  const none = { armed: false, focus: false, doc: "", at: 0, up: 0, eligible: false };
  // The one release this read was asked about: a newer press in the same document is never disarmed.
  const exact = () => !!state && globalThis.__copyOnSelect === state && state.armed && state.id === ${JSON.stringify(doc)} && state.at === ${at} && state.upAt === ${up};
  if (!exact()) return none;
  await new Promise((done) => setTimeout(done, 30));
  if (!exact()) return none;
  const multi = state.clicks >= 2;
  const made = state.words().trim() !== "" && state.attributed() && (state.moved() || (multi && state.changes > 0));
  if (!made) state.widenTo = null;
  const words = state.words();
  state.armed = false;
  state.read = { ...state.snap(), words };
  return {
    armed: true,
    focus: document.hasFocus() && !(document.activeElement instanceof HTMLIFrameElement),
    doc: state.id,
    at: state.at,
    up: state.upAt,
    eligible: made,
  };
})()`;
// Checks and copies in one step, in the answering document: Copy runs in the document that holds the
// press, the focus and the selection, in the very turn that found them standing.
// i18n-exempt: a script run in the page, read by no person
export const copySelection = (doc: string, at: number, up: number, end: number) =>
  // A copy that reaches the document after `end` finds the gesture over: the window's own wait is not what stops it.
  // A lone double-click on part of a task key takes the whole key here, after every other check has held.
  `(() => { const s = globalThis.__copyOnSelect; if (!s || !s.read || s.id !== ${JSON.stringify(doc)} || s.at !== ${at} || s.upAt !== ${up} || Date.now() > ${end} || Date.now() >= s.lease || !document.hasFocus() || document.activeElement instanceof HTMLIFrameElement || s.differs(s.read, s.snap()) || s.words() !== s.read.words) return false; s.widenNow(); s.read = null; return document.execCommand("copy"); })()`;
// i18n-exempt: scripts run in the page, read by no person
export const INSTALL = `(() => {${SETUP} })()`;
// i18n-exempt: a script run in the page, read by no person
const DISABLE = `(() => { globalThis.__copyOnSelect?.dispose(); })()`;
// i18n-exempt: a script run in the page, read by no person
const renewal = () =>
  `(() => { if (globalThis.__copyOnSelect) globalThis.__copyOnSelect.renew(${Date.now() + LEASE_MS}); else {${SETUP}} })()`;

type Answer = {
  eligible: boolean;
  armed: boolean;
  focus: boolean;
  doc: string;
  at: number;
  up: number;
};

function isAnswer(value: unknown): value is Answer {
  const v = value as Answer | null;
  return (
    typeof v?.eligible === "boolean" &&
    typeof v.armed === "boolean" &&
    typeof v.focus === "boolean" &&
    typeof v.doc === "string" &&
    typeof v.at === "number" &&
    typeof v.up === "number"
  );
}

/** A reading, and the copy the document it came from makes while it still holds the same press, focus and selection. */
export type Taken = {
  eligible: boolean;
  /** Copies in the answering document if it still holds the press, the focus and the selection; whether it did. */
  copy: () => Promise<boolean>;
};

type FrameTree = { frame: { id: string }; childFrames?: FrameTree[] };
const frameIds = (tree: FrameTree): string[] => [
  tree.frame.id,
  ...(tree.childFrames ?? []).flatMap(frameIds),
];

type TargetEvent = { sessionId?: string; targetInfo?: { type: string } };

/** A trusted release, as the window's own script in one document reported it. */
type Arm = {
  session: string | undefined;
  context: number;
  doc: string;
  at: number;
  up: number;
  clicks: number;
};
type BindingEvent = { name?: string; payload?: string; executionContextId?: number };

const ARMS_KEPT = 8;

/** The outcome of `work`, or undefined once `ms` pass or it fails: a stalled renderer never holds a copy. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), Math.max(0, ms));
  });
  try {
    return await Promise.race([work.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A step that takes longer than this many milliseconds to close the reader is left behind. */
const CLOSE_MS = 300;

/** A paused frame is let run after this long, enrolled or not: no card is left undrawn by the reader. */
const ENROL_MS = 1500;

/**
 * The window's reach into the isolated world of every frame, through the
 * debugging channel Electron gives the window's own process, attached only
 * while the switch is on. Electron's frame object runs script in a frame's own
 * world alone, where the page could answer for itself. A card's frame lives
 * in a process of its own, so each such frame is attached as a target of its
 * own, paused until the script is in; any other target (a worker) is let go.
 */
export class FrameReader {
  private attached = false;
  /**
   * Counts each start and stop. An enrolment, a wait for a release and a
   * clean-up belong to the count they began under, and end quietly when it moved.
   */
  private generation = 0;
  private waiter = 0;
  private readonly sessions = new Set<string>();
  private closing: Promise<void> = Promise.resolve();
  private listen:
    | ((event: unknown, method: string, params: object, session?: string) => void)
    | null = null;
  private arms: Arm[] = [];
  /** The last switch state asked for: a start queued behind a close never attaches after a later stop. */
  private wanted = false;
  /** Keeps every installed script's lease while the channel stands; a script the channel lost goes inert when it runs out. */
  private keeper: ReturnType<typeof setInterval> | null = null;
  /** The newest lease renewal; an older walk across the frames stops sending once a newer one began. */
  private renewals = 0;
  /** When the walk now running began, or 0 when none runs: a newer walk waits for it unless it has outlived half a lease. */
  private walking = 0;
  /** The frames whose release binding is in place; a frame outside it is tried again by the next walk. */
  private readonly bound = new Set<string>();
  /** The frames that have resumed from their pause: only these are bound or walked. */
  private readonly resumed = new Set<string>();
  /** The frames with a binding attempt running, and the newest attempt of each. */
  private readonly binding = new Set<string>();
  private readonly attempts = new Map<string, number>();
  /** The release a read is serving, so opting out can revoke its document before anything else is sent. */
  private taken: Arm | null = null;

  constructor(private readonly contents: WebContents) {}

  /** Whether the channel is up; false after a detach the window did not ask for. */
  get ready(): boolean {
    return this.attached;
  }

  private send(method: string, params?: object, session?: string): Promise<unknown> {
    return this.contents.debugger.sendCommand(method, params, session);
  }

  /** Each step first asks whether the generation it began under still stands, so a late arm installs nothing. */
  private async arm(generation: number, session?: string): Promise<boolean> {
    const step = (method: string, params?: object) => {
      if (generation !== this.generation || !this.attached) throw new Error("closed");
      return this.send(method, params, session);
    };
    await step("Page.enable");
    await step("Page.addScriptToEvaluateOnNewDocument", {
      source: INSTALL,
      worldName: READING_WORLD,
      runImmediately: true,
    });
    await step("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
    return true;
  }

  /**
   * Opens the way for a document's report of a release. Done once a paused
   * frame has resumed, because asking for the Runtime domain while it waits
   * can leave its first draw undone.
   */
  private async hear(
    generation: number,
    session?: string,
    current: () => boolean = () => true,
  ): Promise<true> {
    const step = (method: string, params?: object) => {
      if (generation !== this.generation || !this.attached || !current()) throw new Error("closed");
      return this.send(method, params, session);
    };
    await step("Runtime.enable");
    await step("Runtime.addBinding", {
      name: BINDING,
      executionContextName: READING_WORLD,
    });
    return true;
  }

  /**
   * Opens the way for a frame's reports within a bound, and notes the frame as heard only when that held.
   * Only a frame that has resumed is bound, one attempt at a time; an attempt that outlived its bound is
   * retired (its later steps send nothing) before the next one begins.
   */
  private async bind(
    generation: number,
    session: string,
    live: () => boolean = () => true,
  ): Promise<void> {
    if (
      !live() ||
      this.bound.has(session) ||
      this.binding.has(session) ||
      !this.resumed.has(session)
    )
      return;
    this.binding.add(session);
    const attempt = (this.attempts.get(session) ?? 0) + 1;
    this.attempts.set(session, attempt);
    try {
      const done = await within(
        this.hear(generation, session, () => this.attempts.get(session) === attempt && live()),
        ENROL_MS,
      );
      if (done && generation === this.generation && this.sessions.has(session))
        this.bound.add(session);
      // An attempt that outlived its bound loses its authority here, so its late steps send nothing before or beside the retry.
      else if (!done && this.attempts.get(session) === attempt)
        this.attempts.set(session, attempt + 1);
    } finally {
      this.binding.delete(session);
    }
  }

  /** A document's own report that a trusted release landed in it: the only document a read then asks. */
  private onBinding(params: BindingEvent, session: string | undefined): void {
    if (params.name !== BINDING || typeof params.executionContextId !== "number") return;
    try {
      const said = JSON.parse(params.payload ?? "") as {
        doc?: unknown;
        at?: unknown;
        up?: unknown;
        clicks?: unknown;
      };
      if (
        typeof said.doc !== "string" ||
        typeof said.at !== "number" ||
        typeof said.up !== "number" ||
        typeof said.clicks !== "number"
      )
        return;
      this.arms = [
        ...this.arms,
        // The main frame's messages carry an empty session, which a command refuses.
        {
          session: session || undefined,
          context: params.executionContextId,
          doc: said.doc,
          at: said.at,
          up: said.up,
          clicks: said.clicks,
        },
      ].slice(-ARMS_KEPT);
    } catch {
      // A report that does not parse is no release.
    }
  }

  private onTarget(method: string, params: TargetEvent): void {
    const session = params.sessionId;
    if (!session) return;
    if (method === "Target.detachedFromTarget") {
      this.sessions.delete(session);
      this.bound.delete(session);
      this.resumed.delete(session);
      this.binding.delete(session);
      this.attempts.delete(session);
      return;
    }
    if (method !== "Target.attachedToTarget") return;
    const resume = () => this.send("Runtime.runIfWaitingForDebugger", undefined, session);
    // Anything but a frame, and any target met while the switch is off or after it moved, is only let run.
    if (params.targetInfo?.type !== "iframe" || !this.attached) {
      void resume()
        .then(() => this.send("Target.detachFromTarget", { sessionId: session }))
        .catch(() => {});
      return;
    }
    const generation = this.generation;
    // Kept for clean-up from the first step: a frame that fails half way still has its script taken out.
    this.sessions.add(session);
    // A frame paused at its start always resumes, within a bound, enrolled or not.
    void within(this.arm(generation, session), ENROL_MS)
      .then(resume)
      .then(() => {
        if (generation !== this.generation || !this.sessions.has(session)) return;
        this.resumed.add(session);
        return this.bind(generation, session);
      })
      .catch(() => {});
  }

  /** Arms every frame now and every frame loaded later; false when the channel is taken. */
  async start(): Promise<boolean> {
    this.wanted = true;
    await this.closing;
    if (!this.wanted) return false;
    if (this.attached) return true;
    return this.open();
  }

  private async open(): Promise<boolean> {
    const channel = this.contents.debugger;
    if (this.contents.isDestroyed() || channel.isAttached()) return false;
    const listen = (_event: unknown, method: string, params: object, session?: string) => {
      if (method === "Runtime.bindingCalled") this.onBinding(params as BindingEvent, session);
      else this.onTarget(method, params as TargetEvent);
    };
    const generation = ++this.generation;
    try {
      channel.attach("1.3");
      this.attached = true;
      this.listen = listen;
      channel.on("message", listen);
      channel.once("detach", () => {
        if (generation !== this.generation) return;
        this.release();
      });
      // A channel that stalls on its first step is given up on, never waited for.
      if (!(await within(this.arm(generation), ENROL_MS))) throw new Error("stalled");
      // The binding is bounded too: a root that answers the first steps and then stalls is given up on.
      if (!(await within(this.hear(generation), ENROL_MS))) throw new Error("stalled");
      if (generation !== this.generation) return false;
      this.keeper = setInterval(() => void this.renew(), RENEW_MS);
      return true;
    } catch {
      if (generation === this.generation) await this.stop();
      return false;
    }
  }

  /**
   * Renews every installed script's lease, for a bounded moment, installs a script found missing and
   * opens the way for the reports of a frame that has none yet. One walk runs at a time; a newer one
   * replaces it only once it has outlived half a lease.
   */
  private async renew(): Promise<void> {
    if (this.walking !== 0 && Date.now() - this.walking < LEASE_MS / 2) return;
    const generation = this.generation;
    const mine = ++this.renewals;
    const began = Date.now();
    this.walking = began;
    const live = () => this.attached && generation === this.generation && mine === this.renewals;
    const expression = renewal();
    const work = Promise.all(
      [undefined, ...this.resumed].map(async (session) => {
        if (session !== undefined) await this.bind(generation, session, live);
        await this.everyFrame(session, expression, live);
      }),
    ).catch(() => {});
    // The walk is over when its own requests are, not when the wait for them gave up.
    void work.then(() => {
      if (this.walking === began) this.walking = 0;
    });
    await within(work, CLOSE_MS);
  }

  private release(): void {
    if (this.keeper) clearInterval(this.keeper);
    this.keeper = null;
    this.attached = false;
    this.waiter += 1;
    this.sessions.clear();
    this.bound.clear();
    this.resumed.clear();
    this.binding.clear();
    this.attempts.clear();
    this.walking = 0;
    this.arms = [];
    this.taken = null;
    const listen = this.listen;
    this.listen = null;
    try {
      if (listen) this.contents.debugger.removeListener("message", listen);
    } catch {
      // The window is already gone with its listeners.
    }
  }

  /**
   * Opting out. Reads stop at once; every document is told to remove its
   * script, for a bounded moment, and the channel is let go whatever a
   * stalled renderer answers. After a channel the window did not drop, no new
   * reader is enrolled to clean up: the scripts the lost channel left go
   * inert when their lease runs out, and switching on again replaces them.
   */
  stop(): Promise<void> {
    this.wanted = false;
    if (this.attached) this.closing = this.shut();
    return this.closing;
  }

  private shut(): Promise<void> {
    // First of all: the document a copy may be on its way to loses its script, so a command already sent finds it gone.
    const serving = this.taken;
    // A copy sent earlier ran in the document before this answer returns, so the answer settles it.
    const revoked: Promise<unknown> = serving
      ? this.send(
          "Runtime.evaluate",
          { expression: DISABLE, contextId: serving.context },
          serving.session,
        ).catch(() => {})
      : Promise.resolve();
    if (this.keeper) clearInterval(this.keeper);
    this.keeper = null;
    this.attached = false;
    this.generation += 1;
    this.waiter += 1;
    const sessions = [undefined, ...this.sessions];
    this.sessions.clear();
    this.bound.clear();
    this.resumed.clear();
    this.binding.clear();
    this.attempts.clear();
    this.walking = 0;
    this.arms = [];
    return (async () => {
      const quiet = Promise.all([
        revoked,
        ...sessions.map((session) => this.everyFrame(session, DISABLE).catch(() => {})),
      ]);
      await Promise.race([quiet, new Promise((done) => setTimeout(done, CLOSE_MS))]);
      try {
        if (!this.contents.isDestroyed() && this.contents.debugger.isAttached()) {
          this.contents.debugger.detach();
        }
      } catch {
        // A window already closing has nothing left to detach.
      }
      this.release();
    })();
  }

  /** Runs a script in the reading world of every frame of a target; used to take the script out. */
  private async everyFrame(
    session: string | undefined,
    expression: string,
    live: () => boolean = () => true,
  ): Promise<void> {
    if (!live()) return;
    const tree = (await this.send("Page.getFrameTree", undefined, session)) as {
      frameTree: FrameTree;
    };
    await Promise.all(
      frameIds(tree.frameTree).map(async (frameId) => {
        try {
          if (!live()) return;
          const world = (await this.send(
            "Page.createIsolatedWorld",
            { frameId, worldName: READING_WORLD },
            session,
          )) as { executionContextId: number };
          if (!live()) return;
          await this.send(
            "Runtime.evaluate",
            { expression, contextId: world.executionContextId, awaitPromise: true },
            session,
          );
        } catch {
          // A frame that went away or answers slowly never holds the others back.
        }
      }),
    );
  }

  /** The document and the link a click was marked on, kept for the recheck after its wait. */
  private marked: { session: string | undefined; context: number; key: string } | null = null;

  /**
   * With `at`, marks the link under that point of the document that reported the newest trusted release,
   * if it carries `key`, and says whether there was one. Without it, whether that very marked element is
   * still in that same document with its key. Null when no document can answer in time: a click whose
   * link cannot be shown to remain opens nothing.
   */
  async hasLink(key: string, at?: { x: number; y: number }): Promise<boolean | null> {
    const arm = at ? this.arms.at(-1) : undefined;
    const target = at
      ? arm
        ? { session: arm.session, context: arm.context }
        : undefined
      : this.marked;
    if (!this.attached || !target) return null;
    const expression = at
      ? // i18n-exempt: a script run in the page, read by no person
        `(function () { var e = document.elementFromPoint(${Number(at.x)}, ${Number(at.y)}); var a = e && e.closest ? e.closest("a[data-inf-task]") : null; if (!a || a.getAttribute("data-inf-task") !== ${JSON.stringify(key)}) { globalThis.__copyOnSelectLink = undefined; return false; } globalThis.__copyOnSelectLink = a; return true; })()`
      : // i18n-exempt: a script run in the page, read by no person
        `(function () { var a = globalThis.__copyOnSelectLink; return a !== undefined && a.isConnected && a.getAttribute("data-inf-task") === ${JSON.stringify(key)}; })()`;
    const answered = await within(
      this.send(
        "Runtime.evaluate",
        { expression, contextId: target.context, returnByValue: true },
        target.session,
      ) as Promise<{ result?: { value?: unknown } }>,
      LINK_MS,
    );
    const value = answered?.result?.value;
    if (at) this.marked = value === true ? { ...target, key } : null;
    return typeof value === "boolean" ? value : null;
  }

  /**
   * Whether the one document that reported the release of the gesture begun
   * at `wall` and let go at `until` holds a selection of words that gesture
   * made, once the page has run the selection events the gesture queued: it
   * must hold focus itself (where native Copy acts) and be armed by that very
   * press, which this read then consumes. Only eligibility leaves the
   * document. One waiter serves the newest release: a newer read, `live`
   * turning false, and a stop all end it, and one deadline bounds the wait,
   * the read and `copy`, which checks the same document again and copies in the
   * same turn.
   */
  async read(
    wall: number,
    until: number,
    clicks: number,
    live: () => boolean = () => true,
  ): Promise<Taken | null> {
    const end = Date.now() + READ_MS;
    const left = () => end - Date.now();
    const mine = ++this.waiter;
    const current = () => this.attached && this.waiter === mine && live();
    let arm: Arm | undefined;
    while (current() && left() > 0) {
      // The press nearest this gesture's own, never a later one still in flight.
      arm = this.arms
        .filter((a) => a.clicks === clicks && a.at >= wall - 5 && a.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (arm) break;
      await new Promise((done) => setTimeout(done, 10));
    }
    if (!arm || !current()) return null;
    const chosen = arm;
    this.taken = chosen;
    // Taken out now: no other release can answer for this press.
    this.arms = this.arms.filter((a) => a !== chosen);
    const run = async (expression: string, userGesture = false): Promise<unknown> => {
      if (!current() || left() <= 0) return undefined;
      const answered = await within(
        this.send(
          "Runtime.evaluate",
          {
            expression,
            contextId: chosen.context,
            awaitPromise: true,
            returnByValue: true,
            userGesture,
          },
          chosen.session,
        ) as Promise<{ result?: { value?: unknown } }>,
        left(),
      );
      return answered?.result?.value;
    };
    const value = await run(readSelection(chosen.doc, chosen.at, chosen.up));
    if (!isAnswer(value) || !value.armed || !value.focus || !current()) return null;
    if (value.doc !== chosen.doc || value.at !== chosen.at) return null;
    return {
      eligible: value.eligible,
      copy: async () =>
        current() &&
        (await run(
          copySelection(value.doc, value.at, value.up, Math.min(end, Date.now() + COPY_MS)),
          true,
        )) === true,
    };
  }
}

/** How long after a release the focused frame is chosen: the press moves focus into a card's frame as it lands. */
const SETTLE_MS = 40;

/**
 * One pointer gesture at a time. A release takes its press once, and it is
 * still its own only while no later press, key, blur or opt-out has come
 * and the frame it reads has not navigated since the press.
 */
export class Gesture {
  private epoch = 0;
  private clock = 0;
  private down: { press: Press; at: number; wall: number } | null = null;
  private readonly navigated = new Map<string, number>();

  /** Anything that supersedes the gesture in progress. */
  end(): void {
    this.epoch += 1;
    this.down = null;
  }

  /** A press of the left button, or none to record a press of another button or one while off. */
  press(press: Press | null): void {
    this.end();
    if (!press) return;
    this.clock += 1;
    this.down = { press, at: this.clock, wall: Date.now() };
  }

  navigate(frame: string): void {
    this.clock += 1;
    this.navigated.set(frame, this.clock);
  }

  /** The left button's release takes its press, once. */
  release(): { press: Press; at: number; wall: number; epoch: number } | null {
    const down = this.down;
    this.down = null;
    return down ? { ...down, epoch: this.epoch } : null;
  }

  /** Whether a taken release is still its own, for a read of `frame`. */
  holds(taken: { at: number; epoch: number }, frame: string): boolean {
    return taken.epoch === this.epoch && (this.navigated.get(frame) ?? 0) < taken.at;
  }
}

/**
 * Copy on select (docs/copy-on-select.md): while the switch is on, letting go
 * of the pointer after selecting words copies them as the copy key would. It
 * hears only the person's own presses, so a card's script cannot start a copy.
 * Each release is bound to its own gesture (`Gesture`) and reads only the
 * frame focused once the press has landed; the window, the switch and the
 * frame are checked again just before the copy.
 */
/**
 * The newest left presses and keys this window's main process heard, oldest first, for a link that must tell a click,
 * a double-click and Enter apart: `clicks` is the press's own count, null for a key; `n` orders them.
 */
export type InputFact = { n: number; clicks: number | null; x: number; y: number };
/**
 * `doubleClickMs` is how long this computer lets a double-click's second click follow the first; `linkPresent`
 * answers a link's question whether its key is still in the document the window last heard a click in
 * (null when asked none, or the window cannot see that document).
 */
export type InputFacts = {
  events: InputFact[];
  doubleClickMs: number;
  linkPresent: boolean | null;
};
const INPUT_KEPT = 16;

/** One window's copy follower, reached by every window's Settings (pause) and by the links in its own page (input). */
const followers = new Map<
  number,
  {
    pause: (owner: string) => Promise<void>;
    resume: (owner: string) => void;
    owners: () => string[];
    input: (link: { key: string; at?: { x: number; y: number } } | null) => Promise<InputFacts>;
  }
>();

/**
 * Turning the switch off from Settings: every window stops accepting releases at once and answers once
 * the copy already on its way has run or been revoked, so Settings shows Off only after nothing can still be copied.
 * A pause ends with the next saved look, or `resume` when the save was refused.
 */
export async function pauseCopyOnSelect(paused: boolean, owner = "window"): Promise<void> {
  if (paused) await Promise.all([...followers.values()].map((follower) => follower.pause(owner)));
  else for (const follower of followers.values()) follower.resume(owner);
}

/** Gives back every pause whose owner starts with `prefix`: the stops of a first mate whose connection was lost. */
export function releaseCopyOnSelect(prefix: string): void {
  for (const follower of followers.values())
    for (const owner of follower.owners()) if (owner.startsWith(prefix)) follower.resume(owner);
}

export async function copyInputOf(
  contents: WebContents,
  link: { key: string; at?: { x: number; y: number } } | null,
): Promise<InputFacts> {
  return (
    (await followers.get(contents.id)?.input(link)) ?? {
      events: [],
      doubleClickMs: await systemDoubleClickMs(),
      linkPresent: null,
    }
  );
}

export function followCopyOnSelect(win: BrowserWindow, preferences: PreferenceSource): void {
  const contents = win.webContents;
  const gesture = new Gesture();
  const reader = new FrameReader(contents);
  // One bit, seeded now and kept by the subscription: a press never reads the whole look.
  let saved = preferences.get().appearance.copyOnSelect === true;
  let on = saved;
  /** The turn-offs holding copying stopped, each until its own refusal or the look it saves arrives; the switch stays off meanwhile whatever else arrives. */
  const pausedBy = new Set<string>();
  let order = 0;
  let events: InputFact[] = [];
  const heard = (clicks: number | null, x = 0, y = 0) => {
    events = [...events, { n: ++order, clicks, x, y }].slice(-INPUT_KEPT);
  };
  if (on) void reader.start();
  const stop = preferences.subscribe((value) => {
    saved = value.appearance.copyOnSelect === true;
    if (pausedBy.size > 0) {
      if (!saved) pausedBy.clear();
      return;
    }
    const next = saved;
    if (next !== on) {
      gesture.end();
      if (next) void reader.start();
      else void reader.stop();
    }
    on = next;
  });
  const id = contents.id;
  followers.set(id, {
    pause: async (owner) => {
      pausedBy.add(owner);
      on = false;
      gesture.end();
      await reader.stop();
    },
    // Only the save that paused gives its pause back: another save still waiting on its own turn-off keeps copying stopped.
    resume: (owner) => {
      if (!pausedBy.delete(owner) || pausedBy.size > 0) return;
      if (saved && !on) {
        on = true;
        void reader.start();
      }
    },
    owners: () => [...pausedBy],
    input: async (link) => ({
      events,
      doubleClickMs: await systemDoubleClickMs(),
      linkPresent: link ? await reader.hasLink(link.key, link.at) : null,
    }),
  });
  win.once("closed", () => {
    followers.delete(id);
    stop();
    void reader.stop();
  });
  win.on("blur", () => gesture.end());
  contents.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown") heard(null);
    gesture.end();
  });
  contents.on("did-frame-navigate", (_event, _url, _code, _text, _isMain, processId, routingId) =>
    gesture.navigate(`${processId}:${routingId}`),
  );
  contents.on("before-mouse-event", (_event, mouse: MouseInputEvent) => {
    if (mouse.type === "mouseDown") {
      if (mouse.button === "left") heard(mouse.clickCount ?? 1, mouse.x, mouse.y);
      const left = mouse.button === "left" && on;
      // A channel that dropped without the window asking is taken up again while the switch is on.
      if (left && !reader.ready) void reader.start();
      gesture.press(left ? { x: mouse.x, y: mouse.y, clicks: mouse.clickCount ?? 1 } : null);
      return;
    }
    if (mouse.type !== "mouseUp" || mouse.button !== "left") return;
    const taken = gesture.release();
    if (!taken) return;
    const release = { x: mouse.x, y: mouse.y };
    // A plain click never selects words, so it never reads a frame.
    if (!mayBeSelection(taken.press, release)) return;
    const until = Date.now() + INPUT_LAG_MS;
    void (async () => {
      await new Promise((done) => setTimeout(done, SETTLE_MS));
      if (contents.isDestroyed() || win.isDestroyed()) return;
      const target = contents.focusedFrame ?? contents.mainFrame;
      const frame = `${target.processId}:${target.routingId}`;
      if (!on || !gesture.holds(taken, frame)) return;
      const now = await reader.read(
        taken.wall,
        until,
        taken.press.clicks,
        () => on && gesture.holds(taken, frame),
      );
      if (!now || contents.isDestroyed() || win.isDestroyed()) return;
      const still = contents.focusedFrame ?? contents.mainFrame;
      if (!on || `${still.processId}:${still.routingId}` !== frame || !gesture.holds(taken, frame))
        return;
      if (!releaseSelects(taken.press, release, now.eligible)) return;
      // The answering document copies, in its own isolated world and in the turn that finds its press, focus
      // and selection still standing; no later step can move the destination or the words.
      await now.copy();
    })();
  });
}

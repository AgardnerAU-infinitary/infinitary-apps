import type { WebContents, WebFrameMain } from "electron";
import type { NearbyText } from "./darwinSpelling";

/**
 * How many characters on each side of a misspelled word macOS reads to tell
 * its language: a sentence or two, never a whole draft.
 */
const NEARBY_REACH = 200;

/**
 * The longest word the spelling menu checks, Hunspell's own longest word
 * (`MAXWORDLEN`): a longer run of letters is no word to correct.
 */
const LONGEST_WORD = 100;

/** How long a page may take to answer before the menu opens without its answer. */
const FRAME_WAIT_MS = 500;

/**
 * `answer`, or null when it is rejected or takes longer than `wait`
 * milliseconds, if given.
 */
export async function inTime<T>(
  answer: Promise<T>,
  wait: number | null = FRAME_WAIT_MS,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (wait === null) return await answer;
    return await Promise.race([
      answer,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), wait);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs `script` in `frame`, answering null when the frame is gone, throws or
 * takes longer than `wait` milliseconds, if given. A card's frame runs its
 * own author's script, so its answer is only words to read, never trusted.
 */
async function askFrame(
  frame: WebFrameMain,
  script: string,
  wait: number | null = FRAME_WAIT_MS,
): Promise<unknown> {
  try {
    return await inTime(frame.executeJavaScript(script), wait);
  } catch {
    return null;
  }
}

/**
 * The text field that holds focus in a frame's page, its words and where its
 * selection starts and ends, as a page script: a field's own value, or the
 * text node an editable element's selection is in; null with none focused.
 * `crossing` says the selection has no words to read: an editable element's
 * selection that is not inside one of its own editable text nodes, such as
 * one that starts at an element's edge, runs on past its text node or lies
 * outside the element, with `span` that selection, `node` and `endNode` the
 * nodes it starts and ends in, and `start` and `end` its offsets; or an input, such as an email field, that tells no page where its
 * selection is.
 */
const FOCUSED_TEXT = `
  const field = document.activeElement;
  let value = "";
  let start = 0;
  let end = 0;
  let node = null;
  let endNode = null;
  let crossing = false;
  let span = null;
  if (
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && ["text", "search", "url", "email"].includes(field.type))
  ) {
    if (field.selectionStart === null) crossing = true;
    else {
      value = field.value;
      start = field.selectionStart;
      end = field.selectionEnd ?? start;
    }
  } else if (field instanceof HTMLElement && field.isContentEditable) {
    const selection = getSelection();
    span = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!span) return null;
    node = span.startContainer;
    endNode = span.endContainer;
    crossing =
      node.nodeType !== Node.TEXT_NODE ||
      span.endContainer !== node ||
      !field.contains(node) ||
      !node.parentElement?.isContentEditable;
    value = crossing ? "" : (node.textContent ?? "");
    start = span.startOffset;
    end = span.endOffset;
  } else return null;
`;

/**
 * The whole word the selection or caret is in, as `from` and `to` in the
 * focused field's `value`, as a page script that follows `FOCUSED_TEXT`: a
 * selection already holding just a word keeps it. `oneWord` says whether
 * that is one word of at most `LONGEST_WORD` units: a selection over several
 * words, such as Select All's, or over more than one text node of an editable
 * element, is no word to check.
 */
const SELECTION_WORD = `
  const inWord = (character) => /[\\p{L}\\p{M}\\p{N}'’]/u.test(character ?? "");
  let from = Math.min(start, end);
  let to = Math.max(start, end);
  while (from > 0 && inWord(value[from - 1])) from -= 1;
  while (to < value.length && inWord(value[to])) to += 1;
  const oneWord =
    !crossing &&
    to > from &&
    to - from <= ${LONGEST_WORD} &&
    Array.from(value.slice(from, to)).every(inWord);
`;

/**
 * Where a frame's page keeps the field the window's menu last opened for,
 * the field or its editable text node the menu's word is in, where the word
 * starts and ends in it (`from`, `to`), and the nodes and offsets the
 * selection started and ended at (`target`, `last`, `start`, `end`), so the
 * menu opens and a pick in it acts only on that occurrence with the selection
 * the menu's edit rows were for. The page can
 * read and change it, as it can its own field, so it says only which of the
 * page's own words that was.
 */
const MENU_TARGET = `globalThis[Symbol.for("infinitary.spellingMenuTarget")]`;

/**
 * Defines, as a page script that follows `SELECTION_WORD`, `wordBox()`: where
 * `value.slice(from, to)`, the caret's own place between words, or a
 * `crossing` selection is drawn in the page's viewport, or null where it is
 * drawn nowhere. A text field draws
 * no box per character, so its words are laid out again in a hidden copy of
 * the field with the same computed style, scrolled as the field is.
 */
const WORD_BOX = `
  const wordBox = () => {
    const edges = (box) => ({ left: box.left, top: box.top, width: box.width, height: box.height });
    if (node) {
      const range = crossing ? span : document.createRange();
      if (!crossing) {
        range.setStart(node, from);
        range.setEnd(node, to);
      }
      const box = range.getBoundingClientRect();
      return box.height > 0 ? edges(box) : null;
    }
    const style = getComputedStyle(field);
    const copy = document.createElement("div");
    for (const name of Array.from(style)) copy.style.setProperty(name, style.getPropertyValue(name));
    const box = field.getBoundingClientRect();
    Object.assign(copy.style, {
      position: "fixed",
      left: box.left + "px",
      top: box.top + "px",
      margin: "0",
      visibility: "hidden",
      pointerEvents: "none",
      overflow: "hidden",
      whiteSpace: field instanceof HTMLInputElement ? "pre" : "pre-wrap",
    });
    const word = document.createElement("span");
    word.textContent = value.slice(from, to) || "\\u200b";
    copy.append(value.slice(0, from), word, value.slice(to) || "\\u200b");
    document.documentElement.append(copy);
    copy.scrollTop = field.scrollTop;
    copy.scrollLeft = field.scrollLeft;
    const drawn = edges(word.getBoundingClientRect());
    copy.remove();
    return drawn;
  };
`;

/**
 * As a page script that follows `FOCUSED_TEXT`: `editable`, whether the field
 * takes edits, and `spellcheck`, whether its page lets the spell checker
 * check it (`spellcheck`, which a field inherits). Spelling rows act only
 * where both hold.
 */
const ELIGIBLE = `
  const editable = !!node || !(field.readOnly || field.disabled);
  const spellcheck =
    ((node?.nodeType === Node.TEXT_NODE ? node.parentElement : node) ?? field).spellcheck === true;
`;

/**
 * As a page script that follows `FOCUSED_TEXT`: `isSelected()`, whether the
 * field's selection holds anything for Cut and Copy, read when called. An
 * input that tells no page where its selection is counts as holding some.
 */
const IS_SELECTED = `
  const isSelected = () => {
    const selection = getSelection();
    return node
      ? !!selection && !selection.isCollapsed
      : crossing || field.selectionStart !== field.selectionEnd;
  };
`;

/**
 * As a page script that follows `WORD_BOX`: keeps the field, the word and
 * the selection as the menu's target (`MENU_TARGET`) and answers it with the
 * words around it and where it is drawn, or an empty word and no words around
 * it where the selection is not one word. Also whether the field is
 * `ELIGIBLE`. The words around it run up to `NEARBY_REACH` characters each
 * way and stop where the field draws a new line: a newline in its text, and
 * in an editable element a line break or an element laid out as a block. In
 * an editable element they run on from the word's own text node through the
 * text nodes of its line, such as a bold word's neighbours, and stop at text
 * that is hidden or takes no edits, so they are the visible words of the
 * word's own line, read no further than they are used.
 */
const KEEP_WORD = `${ELIGIBLE}
  ${MENU_TARGET} = { field, target: node ?? field, last: endNode ?? field, from, to, start, end };
  const inline = (element) => getComputedStyle(element).display.startsWith("inline");
  const lineOf = (element) => {
    while (element && element !== field && inline(element)) element = element.parentElement;
    return element;
  };
  // A field's own value always draws its newlines; an element's text draws them unless its
  // white space collapses them into spaces.
  const clip = (piece, forward, holder) => {
    const drawn = !holder || getComputedStyle(holder).whiteSpaceCollapse !== "collapse";
    const at = drawn ? (forward ? piece.indexOf("\\n") : piece.lastIndexOf("\\n")) : -1;
    if (at < 0) return [piece, false];
    return [forward ? piece.slice(0, at) : piece.slice(at + 1), true];
  };
  const holder = node ? node.parentElement : null;
  let [before, endsBefore] = clip(value.slice(Math.max(0, from - ${NEARBY_REACH}), from), false, holder);
  let [after, endsAfter] = clip(value.slice(to, to + ${NEARBY_REACH}), true, holder);
  if (node && oneWord) {
    const line = lineOf(holder);
    const along = (forward, text) => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      walker.currentNode = node;
      while (text.length < ${NEARBY_REACH}) {
        const next = forward ? walker.nextNode() : walker.previousNode();
        if (!next || next === line) break;
        if (next.nodeType === Node.ELEMENT_NODE) {
          if (next.tagName === "BR" || !inline(next)) break;
          continue;
        }
        // Walking back meets a block's text before the block itself.
        const parent = next.parentElement;
        if (
          !parent?.isContentEditable ||
          !parent.checkVisibility({ visibilityProperty: true }) ||
          lineOf(parent) !== line
        )
          break;
        const room = ${NEARBY_REACH} - text.length;
        const [piece, ends] = clip(forward ? next.data.slice(0, room) : next.data.slice(-room), forward, parent);
        text = forward ? text + piece : piece + text;
        if (ends) break;
      }
      return text;
    };
    if (!endsBefore) before = along(false, before);
    if (!endsAfter) after = along(true, after);
  }
  return {
    word: oneWord ? value.slice(from, to) : "",
    text: oneWord ? before + value.slice(from, to) + after : "",
    at: oneWord ? before.length : 0,
    box: wordBox(),
    editable,
    spellcheck,
  };
`;

/** A box in a page's own viewport, in CSS pixels. */
type Box = { left: number; top: number; width: number; height: number };

/** A frame's answer to `KEEP_WORD`, checked for shape and size. */
type KeptWord = {
  word: string;
  nearby: NearbyText;
  box: Box | null;
  editable: boolean;
  spellcheck: boolean;
};

function asKeptWord(answer: unknown): KeptWord | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { word, text, at, box, editable, spellcheck } = answer as Record<string, unknown>;
  if (typeof word !== "string" || typeof text !== "string" || typeof at !== "number") return null;
  if (word.length > LONGEST_WORD || text.length > word.length + 2 * NEARBY_REACH) return null;
  return {
    word,
    nearby: { text, at },
    box: asBox(box),
    editable: editable === true,
    spellcheck: spellcheck === true,
  };
}

function asBox(answer: unknown): Box | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { left, top, width, height } = answer as Record<string, unknown>;
  const edges = [left, top, width, height];
  if (!edges.every((edge) => typeof edge === "number" && Number.isFinite(edge))) return null;
  return { left, top, width, height } as Box;
}

/**
 * Whether the field focused in `frame` is on `word`, at the place a right
 * click at `click` opened the menu for, and if so the words around it, for
 * macOS to tell the word's language from; undefined when the frame gave no
 * answer in time or the word it is on is not the one at `click`. A right
 * click on a misspelled word selects it, so a selection or caret that left
 * the word, or focus that left the field, means the person went on typing or
 * to another field while the frame answered. `click` is where the window
 * says the right click landed, or where Shift+F10 opened the menu, at the
 * selection's left edge, in window points: the same typo elsewhere in the
 * field, selected meanwhile, is drawn elsewhere and is not confirmed. A field
 * on the word is kept as the menu's target (`onMenuWord`).
 */
export async function nearbyText(
  frame: WebFrameMain | null,
  word: string,
  click: Point,
  zoom: number,
): Promise<{ onWord: false } | { onWord: true; nearby: NearbyText } | undefined> {
  if (!frame || frame.isDestroyed()) return undefined;
  const answer = await askFrame(
    frame,
    // i18n-exempt: a page script, read by no person
    `(() => {
      const read = (() => {${FOCUSED_TEXT}${SELECTION_WORD}${WORD_BOX}
        if (!oneWord || value.slice(from, to) !== ${JSON.stringify(word)}) return null;
        ${KEEP_WORD}
      })();
      return read ?? { onWord: false };
    })()`,
  );
  if (typeof answer === "object" && answer !== null && "onWord" in answer)
    return (answer as { onWord: unknown }).onWord === false ? { onWord: false } : undefined;
  const kept = asKeptWord(answer);
  if (!kept?.box || kept.word !== word) return undefined;
  const drawn = await inWindow(frame, kept.box);
  if (!drawn) return undefined;
  // One CSS pixel each way: the window reports the click in whole points.
  const x = click.x / zoom;
  const y = click.y / zoom;
  const inside =
    x >= drawn.left - 1 &&
    x <= drawn.left + drawn.width + 1 &&
    y >= drawn.top - 1 &&
    y <= drawn.top + drawn.height + 1;
  return inside ? { onWord: true, nearby: kept.nearby } : undefined;
}

/**
 * What a recheck of the menu's kept target does once the target holds:
 * "check" changes nothing; a `replaceWith` selects the occurrence and types
 * the suggestion over it, as typing it would, so it lands in the editor and
 * on the occurrence the recheck confirmed, in one step of the page's own.
 */
export type MenuTargetStep = "check" | { replaceWith: string };

/** The kept target, rechecked: whether it is still on its word, and what its edit rows may do. */
export type MenuTarget = { on: "word" | "field"; editable: boolean; selected: boolean };

/**
 * Whether the field `nearbyText` or `caretWord` kept as the menu's target
 * still holds focus in `frame` with its selection and caret where they were:
 * `on` is "word" when it is still on the same occurrence of `word` and the
 * field is still `ELIGIBLE`, "field" when it is not, with whether the field
 * takes edits and holds a selection now, after `step`; "moved" when focus or
 * the selection moved or the step did not act; null when the frame gave no
 * answer within `wait` milliseconds, if given. A picked suggestion is for that
 * occurrence, not for the same typo elsewhere, and a field made read-only or
 * unchecked meanwhile takes no spelling pick. Only a `replaceWith` changes the
 * field, so a check whose answer comes too late leaves it as it was.
 */
export async function onMenuTarget(
  frame: WebFrameMain | null,
  word: string,
  step: MenuTargetStep = "check",
  wait: number | null = FRAME_WAIT_MS,
): Promise<MenuTarget | "moved" | null> {
  if (!frame || frame.isDestroyed()) return null;
  const answer = await askFrame(
    frame,
    // i18n-exempt: a page script, read by no person
    `(() => {
      const read = (() => {${FOCUSED_TEXT}${SELECTION_WORD}${ELIGIBLE}${IS_SELECTED}
        const kept = ${MENU_TARGET};
        if (!kept || kept.field !== field || kept.target !== (node ?? field) ||
          kept.last !== (endNode ?? field) || kept.from !== from || kept.to !== to ||
          kept.start !== start || kept.end !== end) return null;
        const word = ${JSON.stringify(word)};
        const step = ${JSON.stringify(step)};
        const on = word && oneWord && editable && spellcheck && value.slice(from, to) === word
          ? "word" : "field";
        if (typeof step === "object") {
          if (on !== "word") return null;
          if (node) getSelection().setBaseAndExtent(node, from, node, to);
          else field.setSelectionRange(from, to);
          if (!document.execCommand("insertText", false, step.replaceWith)) return null;
        }
        return { on, editable, selected: isSelected() };
      })();
      return read ?? "moved";
    })()`,
    wait,
  );
  if (answer === "moved") return "moved";
  if (typeof answer !== "object" || answer === null) return null;
  const { on, editable, selected } = answer as Record<string, unknown>;
  if (on !== "word" && on !== "field") return null;
  return { on, editable: editable === true, selected: selected === true };
}

/**
 * Whether the menu's kept target is still on the same occurrence of `word`
 * (`onMenuTarget`), read when a spelling pick arrives, after `step`. False
 * when the frame gives no answer.
 */
export async function onMenuWord(
  frame: WebFrameMain | null,
  word: string,
  step: MenuTargetStep = "check",
): Promise<boolean> {
  // A pick waits however long the page is busy, as only its answer can confirm the word; a
  // limit would drop a pick the person made while the page was still drawing.
  const target = await onMenuTarget(frame, word, step, null);
  return typeof target === "object" && target?.on === "word";
}

/** A point in a page's own viewport, in CSS pixels. */
type Point = { x: number; y: number };

const asPoint = (answer: unknown): Point | null => {
  if (typeof answer !== "object" || answer === null) return null;
  const { x, y } = answer as { x?: unknown; y?: unknown };
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x + y) ? { x, y } : null;
};

/**
 * Defines, as a page script, `frameBox(name)`: where the page's one iframe
 * named `name` draws its own page, as the origin and size of its content box
 * in the page's viewport, or null unless exactly one iframe has that name;
 * and `inBox(point, box)`, whether a point in that frame's page is inside it.
 */
const FRAME_BOX = `
  const frameBox = (name) => {
    const frames = Array.from(document.querySelectorAll("iframe")).filter((f) => f.name === name);
    if (frames.length !== 1) return null;
    const element = frames[0];
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const left = parseFloat(style.paddingLeft);
    const top = parseFloat(style.paddingTop);
    return {
      x: box.left + element.clientLeft + left,
      y: box.top + element.clientTop + top,
      width: element.clientWidth - left - parseFloat(style.paddingRight),
      height: element.clientHeight - top - parseFloat(style.paddingBottom),
    };
  };
  const inBox = (point, box) =>
    point.x >= 0 && point.y >= 0 && point.x <= box.width && point.y <= box.height;
`;

/**
 * `point` in `frame`'s own viewport as a point in its parent's page, found
 * by the frame's name: null unless the point is inside the frame's content
 * box there. The parent places the point, so a frame's script never places
 * its word outside its own frame.
 */
async function intoParent(frame: WebFrameMain, point: Point): Promise<Point | null> {
  if (!frame.parent || !frame.name) return null;
  return asPoint(
    await askFrame(
      frame.parent,
      `(() => {${FRAME_BOX}
        const point = ${JSON.stringify(point)};
        const box = frameBox(${JSON.stringify(frame.name)});
        return box && inBox(point, box) ? { x: box.x + point.x, y: box.y + point.y } : null;
      })()`,
    ),
  );
}

/**
 * `box` in `frame`'s own viewport as a box in the window's page, in CSS
 * pixels, placed by its middle through each parent page in turn
 * (`intoParent`): null when its middle is outside a frame's content box.
 */
async function inWindow(frame: WebFrameMain, box: Box): Promise<Box | null> {
  let point: Point | null = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  let at: WebFrameMain | null = frame;
  while (point && at?.parent) {
    point = await intoParent(at, point);
    at = at.parent;
  }
  if (!point) return null;
  return { ...box, left: point.x - box.width / 2, top: point.y - box.height / 2 };
}

/**
 * The word the caret touches in the field that holds focus anywhere in the
 * window, a card's or a panel's frame included, kept as the menu's target
 * with the selection as it is: with the frame, the words around it (`KEEP_WORD`), and the window
 * point at the word's middle to open the menu at, or null where it is drawn
 * outside a frame. A selection that is not one word (`SELECTION_WORD`) has an
 * empty word. Null with no text field focused, or with focus moved to another
 * frame meanwhile. The read changes nothing in the field, so a page that
 * answers too late for the menu leaves the field as it was.
 */
export async function caretWord(
  contents: WebContents,
): Promise<(Omit<KeptWord, "box"> & { frame: WebFrameMain; at: Point | null }) | null> {
  if (contents.isDestroyed()) return null;
  const frame = contents.focusedFrame ?? contents.mainFrame;
  const kept = asKeptWord(
    await askFrame(
      frame,
      // i18n-exempt: a page script, read by no person
      `(() => {${FOCUSED_TEXT}${SELECTION_WORD}${WORD_BOX}${KEEP_WORD}})()`,
    ),
  );
  if (!kept) return null;
  const drawn = kept.box && (await inWindow(frame, kept.box));
  if (contents.isDestroyed() || (contents.focusedFrame ?? contents.mainFrame) !== frame)
    return null;
  // The page lays out in CSS pixels, which the window's size setting zooms; a menu
  // opens at window points.
  const zoom = contents.getZoomFactor();
  const at = drawn && {
    x: Math.round((drawn.left + drawn.width / 2) * zoom),
    y: Math.round((drawn.top + drawn.height / 2) * zoom),
  };
  const { box: _box, ...word } = kept;
  return { ...word, frame, at };
}

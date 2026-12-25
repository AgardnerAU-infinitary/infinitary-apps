/**
 * Every pairing of a kind of field and a way a page shows, covers or hides
 * it, each holding typed text (tests/e2e/task-browser-drawn-typed.spec.ts).
 * The pages are plain HTML, so the engine under test decides what a picture
 * shows and what its accessibility tree lists.
 */

export type DrawnCase = {
  /** How the page places the field. */
  way: string;
  field: string;
  /** Whether a picture of the page shows the field's text, or may. */
  drawn: boolean;
  html: string;
};

export const TYPED_WORDS = "Typed4111";

type Field = (attributes?: string) => string;

/** What older message editors do: a frame whose document a script makes editable. */
const SCRIPTED = "frame editable by script";

const FIELDS: Record<string, Field> = {
  text: (a = "") => `<input ${a} value="${TYPED_WORDS}">`,
  password: (a = "") => `<input type="password" ${a} value="${TYPED_WORDS}">`,
  "text area": (a = "") => `<textarea ${a}>${TYPED_WORDS}</textarea>`,
  number: (a = "") => `<input type="number" ${a} value="4111">`,
  date: (a = "") => `<input type="date" ${a} value="2031-04-11">`,
  search: (a = "") => `<input type="search" ${a} value="${TYPED_WORDS}">`,
  completed: (a = "") =>
    `<datalist id="d"><option>x</datalist><input list="d" ${a} value="${TYPED_WORDS}">`,
  editable: (a = "") => `<div contenteditable ${a}>${TYPED_WORDS}</div>`,
  "editable blocks": (a = "") =>
    `<div contenteditable ${a}><p><b>${TYPED_WORDS}</b></p><p>more</p></div>`,
  "drawn text box": (a = "") => `<div role="textbox" contenteditable ${a}>${TYPED_WORDS}</div>`,
  "editable by style": (a = "") =>
    `<section style="-webkit-user-modify:read-write-plaintext-only" ${a}>${TYPED_WORDS}</section>`,
  [SCRIPTED]: (a = "") =>
    `<iframe ${a} srcdoc="<p>${TYPED_WORDS}" onload="contentDocument.designMode=\`on\`"></iframe>`,
};

const HIDDEN = 'aria-hidden="true"';
const inside = (attributes: string, content: string) => `<div ${attributes}>${content}</div>`;
const modal = (content: string) =>
  `<dialog id="m">${content}</dialog><script>m.showModal()</script>`;
const framed = (attributes: string, content: string) =>
  `<iframe ${attributes} width="600" height="200" srcdoc='${content}'></iframe>`;
/** A frame the test's own server answers from another site: `ORIGIN` is that site's. */
const elsewhere = (attributes: string, content: string) =>
  `<iframe ${attributes} width="600" height="200" src="ORIGIN/frame?${encodeURIComponent(content)}"></iframe>`;

const DRAWN: Record<string, (field: Field) => string> = {
  "listed by the tree": (f) => f(),
  "hidden from readers": (f) => f(HIDDEN),
  "inside a part hidden from readers": (f) => inside(HIDDEN, f()),
  inert: (f) => inside("inert", f()),
  "behind an open dialog": (f) => f() + modal("Sure?"),
  "in a button": (f) => inside('role="button" tabindex="0"', f(HIDDEN)),
  "in a drawn list": (f) => inside('role="combobox" aria-expanded="false" tabindex="0"', f(HIDDEN)),
  "in an image": (f) => inside('role="img" aria-label="Card"', f()),
  "in an editable part": (f) =>
    inside("contenteditable", `<span ${HIDDEN} contenteditable="false">${f()}</span>`),
  "in a shadow tree": (f) =>
    `<x-a ${HIDDEN}><template shadowrootmode="open">${f()}</template></x-a>`,
  "in a frame": (f) => framed("", inside(HIDDEN, f())),
  "in a frame hidden from readers": (f) => framed(HIDDEN, f()),
  "in another site's frame": (f) => elsewhere("", inside(HIDDEN, f())),
  "in another site's frame hidden from readers": (f) => elsewhere(HIDDEN, f()),
  "behind an open dialog in another site's frame": (f) => elsewhere("", f() + modal("Sure?")),
  // The dialog focuses its button: the browser lists a field that has the focus, hidden or not.
  "in a dialog opened from a transparent part": (f) =>
    inside('style="opacity:0"', modal(`<button>Back</button>${inside(HIDDEN, f())}`)),
  "visible in an invisible part": (f) =>
    inside(`${HIDDEN} style="visibility:hidden"`, inside('style="visibility:visible"', f())),
  "half transparent": (f) => inside(`${HIDDEN} style="opacity:.5"`, f()),
  "below the window": (f) => inside(`${HIDDEN} style="margin-top:3000px"`, f()),
};

const NOT_DRAWN: Record<string, (field: Field) => string> = {
  "not laid out": (f) => inside(`${HIDDEN} style="display:none"`, f()),
  invisible: (f) => inside(`${HIDDEN} style="visibility:hidden"`, f()),
  transparent: (f) => inside(`${HIDDEN} style="opacity:0"`, f()),
  "in another site's frame that is not laid out": (f) => elsewhere('style="display:none"', f()),
};

/** A frame's own document does not say that the frame is out of sight, so these refuse as if drawn. */
const TAKEN_AS_DRAWN = new Set(["invisible", "transparent"]);

/** Drawn, hidden from readers and never typed: a picture of these is the crewmate's to take. */
const UNTYPED: Record<string, string> = {
  "an empty field with a hint": '<input placeholder="Card number"><textarea></textarea>',
  "an empty editable part": "<div contenteditable></div>",
  "the site's own words":
    '<p>Card</p><input type="submit" value="Go"><input type="checkbox" value="on" checked><select><option selected>One</select>',
};

export function drawnCases(): DrawnCase[] {
  const cases: DrawnCase[] = [];
  for (const [ways, drawn] of [
    [DRAWN, true],
    [NOT_DRAWN, false],
  ] as const) {
    for (const [way, place] of Object.entries(ways)) {
      for (const [field, markup] of Object.entries(FIELDS)) {
        const may = drawn || (field === SCRIPTED && TAKEN_AS_DRAWN.has(way));
        cases.push({ way, field, drawn: may, html: place(markup) });
      }
    }
  }
  for (const type of ["number", "date", "datetime-local", "month", "time", "week"]) {
    const field = `${type}, reading empty as it does typed in part`;
    const html = `<input type="${type}">`;
    cases.push(
      { way: "hidden from readers", field, drawn: true, html: inside(HIDDEN, html) },
      { way: "behind an open dialog", field, drawn: true, html: html + modal("Sure?") },
    );
  }
  for (const [field, html] of Object.entries(UNTYPED))
    cases.push({ way: "hidden from readers", field, drawn: false, html: inside(HIDDEN, html) });
  // Only a field clips its text to its own box, so an editable part this small may still show it.
  for (const field of ["text", "password", "text area", "number", "date", "search"]) {
    const small = `${HIDDEN} style="position:absolute;width:1px;height:1px;padding:0;border:0"`;
    cases.push({
      way: "one pixel",
      field,
      drawn: false,
      html: (FIELDS[field] as Field)(small),
    });
  }
  return cases;
}

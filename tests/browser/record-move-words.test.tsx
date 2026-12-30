import type { InvokeResponse } from "@shared/ipc";
import { DEFAULT_SAVED_KEYMAP } from "@shared/keymap";
import { PLATFORM_ATTRIBUTE } from "@shared/platform";
import type { TaskDetail } from "@shared/tasks";
import type { ThisMac } from "@shared/thisMac";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { InstalledKeymap } from "../../src/main/keyboard";
import { type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * A task's Move to a computer, in a German window (INF-17464): "The record's
 * Move to a computer, Move to, Move, Cancel, Cancel move and Move without it
 * buttons, and the lines beside them (out of reach, how long ago, what stays
 * behind), read in the person's language from the catalog". Its picker opens
 * on a press, so it is read here; the row of a move that waits is read by
 * `RecordPaneChrome.test.tsx`.
 */

const TASK = "chart-harbour";
/** The record under test: one opened earlier stays in the page behind it. */
let opened = TASK;
const inRecord = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(`[data-task-record="${opened}"] ${selector}`);
/** A button's visible words; a pending button keeps its pending words hidden beside them. */
const label = (button: Element) => {
  const shown = button.cloneNode(true) as Element;
  for (const hidden of shown.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return shown.textContent?.trim();
};
const slot = (name: string) =>
  [...(inRecord(`[data-record-slot="${name}"]`)?.querySelectorAll("button") ?? [])].map(label);
const picker = () => ({
  asks: inRecord('[role="radiogroup"] > span')?.textContent,
  computers: [...(inRecord('[role="radiogroup"]')?.querySelectorAll('[role="radio"]') ?? [])].map(
    label,
  ),
  leftBehind: inRecord("[data-record-move-left-behind]")?.textContent,
  cancel: slot("end"),
  move: slot("next"),
});

/** What `ComputerMoves.moveOptions` answers for a task whose computer, the Mac mini, went out of reach. */
const OPTIONS: InvokeResponse<"inf:task:move-options"> = {
  ok: true,
  from: "Mac mini",
  destinations: [
    { id: "this-mac", name: "this computer" },
    {
      id: "air",
      name: "MacBook Air",
      unavailable: "MacBook Air is out of reach.",
      unavailableSaid: { m: "recordMoveOutOfReach", a: { computer: "MacBook Air" } },
    },
  ],
  leftBehind: "It continues from commit 9f3c2ab.",
  leftBehindSaid: {
    m: "recordMoveLeavesBehindSince",
    a: {
      commit: "9f3c2ab",
      computer: "Mac mini",
      home: { m: "placeThisComputer" },
      ago: { m: "recordMoveMinutesAgo", a: { count: 1 } },
    },
  },
};

const STAYS =
  "Was nur Mac mini hat, bleibt dort: spätere Commits, nicht committete Änderungen, Dateien, die git nicht verfolgt, und die Dateien in ihren Aufgabenordnern dort.";

const CONTROLLING: ThisMac = {
  role: "view",
  name: "Studio",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
};

let bridge: FakeBridge;
/** What each record under test says of its move. */
const moves: Record<string, Partial<TaskDetail>> = {};
let ownComputer: InvokeResponse<"inf:devices:this-mac">;

// A browser file draws one window, so its tests share it, each on a record of its own.
beforeAll(async () => {
  const home = subscribed(await seededHome());
  const prefs = home["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  ownComputer = home["inf:devices:this-mac"] as InvokeResponse<"inf:devices:this-mac">;
  bridge = fakeBridge({
    ...home,
    "inf:shell:preferences": {
      ...prefs,
      appearance: { ...prefs.appearance, language: "de" },
    },
  });
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("the seeded home answers its task's record");
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(TASK)),
    id,
    ...moves[id],
  }));
  await openSize();
  await openWindow(bridge);
});

// A test that turned the window to another computer leaves it there.
beforeEach(() => bridge.push("inf:devices:this-mac", ownComputer));

async function openRecord(id: string, move: Partial<TaskDetail>): Promise<void> {
  opened = id;
  moves[id] = move;
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openRecord(id);
}

test("Move to a computer and its picker read in the window's language", async () => {
  bridge.answer("inf:task:move-options", OPTIONS);
  await openRecord(TASK, { movable: true });

  await expect
    .poll(() => inRecord("[data-record-move-open]")?.textContent)
    .toContain("Auf Computer verschieben");
  await userEvent.click(inRecord("[data-record-move-open]") as HTMLElement);
  await expect.poll(picker).toEqual({
    asks: "Verschieben auf",
    computers: ["diesen Computer", "MacBook Air"],
    leftBehind: `Sie macht mit dem Commit 9f3c2ab weiter, der vor 1 Minute von diesem Computer geholt wurde. ${STAYS}`,
    cancel: ["Abbrechen"],
    move: ["Ohne das verschieben"],
  });
  expect(inRecord('[data-record-move-to="air"]')?.getAttribute("aria-description")).toBe(
    "MacBook Air ist außer Reichweite.",
  );

  // docs/view.md, "The first mate's own words": a window that controls the
  // first mate from another computer names its computer, never this one.
  bridge.push("inf:devices:this-mac", CONTROLLING);
  await expect.poll(() => picker().computers).toEqual(["Studio", "MacBook Air"]);
  expect(picker().leftBehind).toBe(
    `Sie macht mit dem Commit 9f3c2ab weiter, der vor 1 Minute von Studio geholt wurde. ${STAYS}`,
  );
});

/**
 * INF-17558: "In every language, the reasons a computer in a task's Move to a
 * computer picker cannot take the task, a refused move's message and what a
 * failed try ran into read in that language". The answers are what
 * `ComputerMoves` sends for them, each fact beside its English.
 */
test("a refused move, its reasons and its last try read in the window's language", async () => {
  bridge.answer("inf:task:move-options", {
    ok: true,
    from: "Mac mini",
    destinations: [
      {
        id: "this-mac",
        name: "this computer",
        unavailable: "this computer does not have docker, which this task needs.",
        unavailableSaid: { m: "crewmateMoveMissingProgramsHere", a: { programs: "docker" } },
      },
      {
        id: "pro",
        name: "MacBook Pro",
        unavailable: "MacBook Pro has no signed-in account that serves GPT-6 Sol.",
        unavailableSaid: {
          m: "crewmateMoveNoAccountThere",
          a: { computer: "MacBook Pro", model: "GPT-6 Sol" },
        },
      },
      // A home from before the facts sends its English alone.
      { id: "old", name: "iMac", unavailable: "iMac runs Linux." },
      { id: "air", name: "MacBook Air" },
    ],
  });
  const asked: unknown[][] = [];
  bridge.answer("inf:task:move", (...request) => {
    asked.push(request);
    return {
      ok: false,
      text: 'H-1 "Chart the harbour" cannot move: MacBook Air is out of reach.',
      said: {
        m: "crewmateMoveCannot",
        a: {
          task: 'H-1 "Chart the harbour"',
          reason: { m: "recordMoveOutOfReach", a: { computer: "MacBook Air" } },
        },
      },
    };
  });
  await openRecord("chart-refused", { movable: true });

  await expect
    .poll(() => inRecord("[data-record-move-open]")?.textContent)
    .toContain("Auf Computer verschieben");
  await userEvent.click(inRecord("[data-record-move-open]") as HTMLElement);
  const reason = (id: string) =>
    inRecord(`[data-record-move-to="${id}"]`)?.getAttribute("aria-description");
  await expect
    .poll(() => reason("this-mac"))
    .toBe("Auf diesem Computer fehlt, was diese Aufgabe braucht: docker.");
  expect(reason("pro")).toBe(
    "MacBook Pro hat kein angemeldetes Konto, das GPT-6 Sol bereitstellt.",
  );
  expect(reason("old")).toBe("iMac runs Linux.");

  await userEvent.click(inRecord('[data-record-move-to="air"]') as HTMLElement);
  await userEvent.click(inRecord("[data-record-move-confirm]") as HTMLElement);
  const refused = () => inRecord('[role="alert"]')?.textContent;
  await expect
    .poll(refused)
    .toBe('H-1 "Chart the harbour" kann nicht umziehen: MacBook Air ist außer Reichweite.');

  // A window that controls the first mate names its computer in a reason about it.
  bridge.push("inf:devices:this-mac", CONTROLLING);
  await expect
    .poll(() => reason("this-mac"))
    .toBe("Auf Studio fehlt, was diese Aufgabe braucht: docker.");
  expect(asked).toEqual([["chart-refused", "air"]]);
});

test("a waiting move's last try and a refused cancel read in the window's language", async () => {
  bridge.answer("inf:task:move", {
    ok: false,
    text: 'H-1 "Chart the harbour" is already moving to MacBook Air, so the move can no longer be cancelled.',
    said: {
      m: "crewmateMoveTooLateToCancel",
      a: {
        task: 'H-1 "Chart the harbour"',
        to: { m: "recordMoveNamedComputer", a: { computer: "MacBook Air" } },
      },
    },
  });
  await openRecord("chart-waiting", {
    computerMove: {
      from: "this computer",
      to: "MacBook Air",
      state: "waiting",
      waitingFor: [],
      problem: "its work could not be packed: no space left on device",
      problemSaid: { m: "crewmateMoveNotPacked", a: { error: "no space left on device" } },
      messages: "reach",
    },
  });

  await expect
    .poll(() => inRecord("[data-record-move]")?.textContent)
    .toContain("ihre Arbeit ließ sich nicht packen: no space left on device");
  expect(inRecord("[data-record-move]")?.textContent).not.toContain("could not be packed");
  await userEvent.click(inRecord("[data-record-move-cancel]") as HTMLElement);
  await expect
    .poll(() => inRecord('[role="alert"]')?.textContent)
    .toBe(
      'H-1 "Chart the harbour" zieht bereits zu MacBook Air um, deshalb lässt sich der Umzug nicht mehr abbrechen.',
    );
});

/**
 * INF-17786: "a task record's Runs on row reads in the reader's language:
 * Automatic, why Automatic has not picked yet, and the first mate's own
 * computer". The answers are what `TaskPlacement.runsOnFact` sends, each
 * fact beside its English; a home from before sends the English alone.
 */
test("the Runs on row reads in the window's language", async () => {
  const runsOn = () => inRecord('[data-record-cell="runs-on"]')?.textContent;
  await openRecord("chart-automatic", {
    runsOn: {
      label: "Automatic",
      labelSaid: { m: "recordRunsOnAutomatic" },
      source: "project",
      reason: "Your first mate chooses a computer when this task starts. It stays there.",
      reasonSaid: { m: "recordRunsOnAutomaticReason" },
    },
  });
  await expect.poll(runsOn).toContain("Automatisch");
  expect(runsOn()).not.toContain("Automatic");

  await openRecord("chart-here", {
    runsOn: {
      label: "This computer",
      labelSaid: { m: "recordRunsOnThisComputer" },
      source: "task",
    },
  });
  await expect.poll(runsOn).toContain("Dieser Computer");

  await openRecord("chart-older", { runsOn: { label: "Automatic", source: "project" } });
  await expect.poll(runsOn).toContain("Automatic");
});

/**
 * No number key answers what a button of the bar asks (docs/keyboard.md), and
 * the ask keeps both its buttons. The app's own journey for Start now's ask
 * (`start-anyway.spec.ts`) needs a Mac short of memory, so it is held here too.
 */
test("Start now's ask keeps its confirm button and gives no button a number key", async () => {
  await openRecord("chart-room", {
    kind: "work",
    status: "open",
    startPolicy: "when-ready",
    queueWait: {
      line: "Waits for a computer with room.",
      startNow: { computer: "Mac mini", short: "memory" },
    },
  });
  const bar = () => inRecord("[data-record-footer]");
  await expect.poll(() => bar()?.getAttribute("data-record-next")).toBe("start-anyway");
  const start = inRecord('[data-record-slot="next"] button') as HTMLElement;
  expect(start.getAttribute("data-card-choice")).toBe("0");
  await userEvent.click(start);
  await expect
    .poll(() => inRecord("[data-record-confirm]")?.getAttribute("data-record-confirm"))
    .toBe("start-anyway");
  expect(inRecord('[data-record-slot="end"] [data-record-start-anyway-confirm]')).not.toBeNull();
  expect(slot("next")).toEqual(["Abbrechen"]);
  expect(bar()?.querySelectorAll("[data-card-choice]")).toHaveLength(0);
});

/**
 * #2997 gives a record's buttons a card's number keys, which Linux and Windows
 * write out as "Ctrl+1". Those words widen every button, and the card hides
 * what runs past its edge. 568 px is the record beside one side panel at the
 * window's first size (`threadGeometry.test.ts`).
 */
test("a narrow record with Ctrl keys keeps every footer button inside its card", async () => {
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "linux");
  const keymap = new InstalledKeymap(
    {
      keymap: () => ({ saved: DEFAULT_SAVED_KEYMAP, unreadable: false }),
      setKeymap: () => {},
      subscribe: () => () => {},
    },
    "ctrl",
  );
  // A window keeps the newest map it has, and it booted on version 1.
  bridge.push("inf:keyboard:keymap", { ...keymap.current(), version: 2 });
  // Under the first size, with the side panels folded, the record narrows with the window.
  await page.viewport(600, 800);
  const fields = { kind: "work", status: "active" } as const;
  for (const [id, move] of [
    ["chart-narrow", { ...fields, movable: true }],
    [
      "chart-narrow-waiting",
      {
        ...fields,
        computerMove: {
          from: "Mac mini",
          to: "this computer",
          state: "waiting",
          waitingFor: ["Mac mini is in reach"],
          toId: "this-mac",
          leftBehind: "It continues from commit 9f3c2ab.",
        },
      },
    ],
  ] as const) {
    await openRecord(id, move as Partial<TaskDetail>);
    const record = () => document.querySelector<HTMLElement>(`[data-task-record="${id}"]`);
    await expect
      .poll(() => record()?.querySelector("[data-button-key]")?.textContent)
      .toMatch("Ctrl");
    // The stage brings the record it was just given to the front before it has its size.
    await expect
      .poll(
        () => {
          // A point in the record's head, which stays on screen however tall the footer grows.
          const at = record()?.getBoundingClientRect();
          const front =
            at && record()?.contains(document.elementFromPoint(at.left + 40, at.top + 20));
          return front && at?.width;
        },
        { timeout: 5000 },
      )
      .toBe(568);
    const card = record()?.getBoundingClientRect() as DOMRect;
    const buttons = [...(record()?.querySelectorAll("[data-record-footer] button") ?? [])];
    const boxes = buttons.map((button) => button.getBoundingClientRect());
    expect(boxes.filter((box) => box.left < card.left || box.right > card.right)).toEqual([]);
    // ⌘1's button, the next step or else Close as done, ends the last row at its right edge.
    const main = buttons.at(-1) as Element;
    const last = main.getBoundingClientRect();
    expect(last.top).toBe(Math.max(...boxes.map((box) => box.top)));
    expect(last.right).toBe(Math.max(...boxes.map((box) => box.right)));
    // A sentence squeezed between the buttons breaks into a word a line.
    const sentence = main
      .closest("[data-record-footer]")
      ?.querySelector("[data-record-move], [data-record-start-notice]");
    if (sentence) expect(sentence.getBoundingClientRect().width).toBeGreaterThan(160);
  }
});

/**
 * docs/named-lists.md: "A question whose list opens keeps its buttons in view".
 * 568 px is the narrow record above.
 */
test("Drop task's question with every list opened keeps both buttons inside its card", async () => {
  await page.viewport(600, 600);
  const tasks = (from: number) =>
    Array.from({ length: 8 }, (_, at) => ({
      key: `H-${from + at}`,
      title: "Chart the harbour's soundings",
    }));
  await openRecord("chart-drop", {
    kind: "work",
    status: "open",
    dropEffects: {
      parts: [
        ...tasks(10).map((task) => ({ ...task, started: false })),
        ...tasks(20).map((task) => ({ ...task, started: true })),
      ],
      waiting: tasks(30),
      underway: tasks(40),
    },
    openQuestions: tasks(50).map(({ key, title }) => ({ id: key, title: `${title} ${key}` })),
  });
  const footer = () => inRecord("[data-record-footer]") as HTMLElement;
  const drop = () => inRecord('[data-record-slot="end"] button') as HTMLElement;
  await expect.poll(() => drop()?.textContent).toBeTruthy();
  await userEvent.click(drop());
  await expect.poll(() => footer().getAttribute("data-record-footer")).toBe("confirm");
  const lists = () => [...footer().querySelectorAll<HTMLElement>("[data-names-more]")];
  expect(lists()).toHaveLength(5);
  for (const list of lists()) await userEvent.click(list);
  await expect.poll(() => footer().querySelectorAll("[data-name-rows] li").length).toBe(40);
  const card = document
    .querySelector<HTMLElement>('[data-task-record="chart-drop"]')
    ?.getBoundingClientRect() as DOMRect;
  const buttons = ["next", "end"].map((at) => {
    const button = inRecord(`[data-record-slot="${at}"] button`) as HTMLElement;
    return button.getBoundingClientRect();
  });
  expect(buttons.filter((box) => box.top < card.top || box.bottom > card.bottom)).toEqual([]);
  const question = inRecord("[data-record-confirm]") as HTMLElement;
  // One scroll area: no list scrolls inside the question's.
  const rows = [...question.querySelectorAll("[data-name-rows]")];
  expect(rows.filter((list) => list.scrollHeight > list.clientHeight)).toEqual([]);
  // The focus ring is drawn 1 px outside a button, so none sits against the clipping edge.
  const clip = question.getBoundingClientRect();
  const edges = lists().map((list) => list.getBoundingClientRect());
  expect(edges.filter((box) => box.left - clip.left < 1)).toEqual([]);
  // The last row is still reached, by scrolling the question.
  const last = [...footer().querySelectorAll<HTMLElement>("[data-name-rows] li")].at(-1);
  last?.scrollIntoView({ block: "nearest" });
  expect((last as HTMLElement).getBoundingClientRect().bottom).toBeLessThanOrEqual(
    question.getBoundingClientRect().bottom + 1,
  );
});

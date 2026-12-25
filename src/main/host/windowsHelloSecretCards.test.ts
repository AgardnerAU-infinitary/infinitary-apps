import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { SECRET_APPROVAL_CARD_WORDS, SECRETS_WORDS } from "@shared/secrets";
import { describe, expect, it, vi } from "vitest";
import { fixture, INPUT, type Raised } from "../../../tests/helpers/settingsHome";
import {
  createWindowsFreshAuthentication,
  HELLO_AVAILABILITY,
  type WindowsAuthenticationApi,
} from "./windowsFreshAuthentication";

// Intent: #1591 (INF-13822's reproduction). On a Windows PC with a Windows
// Hello PIN, presses on several Secrets cards queued behind one unanswered
// Hello prompt with no limit, a press waiting behind it spent its window
// before its own prompt showed, two Always allow presses kept only the first
// decision, and a prompt still asked for a PIN after its ask ended. Each
// press now takes its turn and reads its window and decision then, a prompt
// comes down when its window passes or its ask ends, the card says a prompt
// is open, and a press whose ask ended saves nothing (docs/secrets.md,
// "Trusted approvals", "Saved decisions").
// The real Windows adapter and Secrets controller run over a stand-in for
// Windows Hello whose prompts wait for the test to type the PIN; custody is
// disposable and each program is a real one this computer runs.

const VERIFIED = 0;
const CANCELED = 6;

/** Windows Hello's prompts, one shown at a time as Windows shows them, each waiting for its PIN. */
function windowsHello() {
  const open: { reason: string; answer: (verified: boolean) => void }[] = [];
  let shown = 0;
  const api: WindowsAuthenticationApi = {
    helloAvailability: async () => HELLO_AVAILABILITY.available,
    helloVerify: (reason, _window, ended) =>
      new Promise((resolve) => {
        shown += 1;
        const prompt = {
          reason,
          answer: (verified: boolean) => {
            open.splice(open.indexOf(prompt), 1);
            resolve(verified ? VERIFIED : CANCELED);
          },
        };
        open.push(prompt);
        // What IAsyncInfo.Cancel does to a real prompt: it closes, answering as not verified.
        ended?.addEventListener("abort", () => prompt.answer(false), { once: true });
      }),
    passwordConfirm: async () => false,
    passwordSet: async () => undefined,
  };
  return {
    authentication: createWindowsFreshAuthentication({}, api),
    open,
    shown: () => shown,
    /** The person types the PIN into the prompt on screen. */
    pin: () => {
      const prompt = open[0];
      if (!prompt) throw new Error("No Windows Hello prompt is open.");
      prompt.answer(true);
    },
  };
}

async function home() {
  const hello = windowsHello();
  const f = fixture(hello.authentication ? { authentication: hello.authentication } : {});
  for (const ref of ["deploy", "release"])
    await f.settings.put({ ...INPUT, ref, label: `${ref} key`, environment: "Work" });
  const cwd = await realpath(f.dir);
  const ran = join(cwd, "ran");
  const script = join(cwd, "upload.sh");
  // i18n-exempt: the test script's own shell text, never shown to a person
  await writeFile(script, `test -n "$KEY" && echo "$*" >> "${ran}"\n`);
  const run = (task: string, arg: string, ref: string) =>
    f.settings.commandFor({ task }).inject({
      id: `${task}${arg}`,
      reason: "Upload the build",
      cwd,
      argv: ["/bin/sh", script, arg],
      env: { KEY: ref },
    });
  /** The newest drawing of the card a use is on. */
  const cardOf = (id: string) => [...f.cards].reverse().find((card) => card.id === id) as Raised;
  const state = async (request: string) => {
    const view = await f.settings.view();
    return (
      view.uses.find((use) => use.request === request)?.state ??
      view.history.find((item) => item.request === request)?.state
    );
  };
  const settled = async (request: string, expected: string) =>
    vi.waitFor(async () => expect(await state(request)).toBe(expected), { timeout: 5_000 });
  const shows = (count: number) =>
    vi.waitFor(() => expect(hello.open).toHaveLength(count), { timeout: 5_000 });
  return {
    f,
    hello,
    run,
    cardOf,
    state,
    settled,
    shows,
    ran: async () => (await readFile(ran, "utf8").catch(() => "")).trim().split("\n").sort(),
  };
}

const labels = (card: Raised) => card.actions.map((action) => action.label);

describe("Secrets card presses with Windows Hello", () => {
  it("gives a press waiting behind an open prompt its whole window once its own prompt shows", async () => {
    const h = await home();
    const a = await h.run("task-a", "--a", "deploy");
    const cardA = h.f.cards.at(-1)?.id as string;
    const pressA = h.f.click(SECRETS_WORDS.once, h.cardOf(cardA));
    await h.shows(1);
    h.f.advance(60_000);
    const b = await h.run("task-b", "--b", "release");
    const cardB = h.f.cards.at(-1)?.id as string;
    expect(cardB).not.toBe(cardA);
    const pressB = h.f.click(SECRETS_WORDS.once, h.cardOf(cardB));
    // B waits behind A's prompt, and its card says a prompt is open, offering only Not now.
    await vi.waitFor(() => expect(h.cardOf(cardB).body).toContain(m.secretsApprovalPromptOpen()));
    expect(labels(h.cardOf(cardB))).toEqual([SECRETS_WORDS.deny]);
    expect((await h.f.settings.view()).message).toBe(m.secretsApprovalPromptOpen());
    expect(h.hello.shown()).toBe(1);
    h.f.advance(40_000);
    h.hello.pin();
    await pressA;
    await h.settled(a.request, "completed");
    await h.shows(1);
    // 330 seconds after B was pressed, 290 after its own prompt showed.
    h.f.advance(290_000);
    h.hello.pin();
    await pressB;
    await h.settled(b.request, "completed");
    expect(await h.ran()).toEqual(["--a", "--b"]);
  });

  it("keeps both decisions when Always allow is pressed on two cards before either PIN", async () => {
    const h = await home();
    const a = await h.run("task-a", "--a", "deploy");
    const pressA = h.f.click(SECRETS_WORDS.always, h.f.cards.at(-1));
    await h.shows(1);
    const b = await h.run("task-b", "--b", "release");
    const pressB = h.f.click(SECRETS_WORDS.always, h.f.cards.at(-1));
    h.hello.pin();
    await pressA;
    await h.shows(1);
    h.hello.pin();
    await pressB;
    await h.settled(a.request, "completed");
    await h.settled(b.request, "completed");
    const view = await h.f.settings.view();
    expect(view.message).toBe(SECRET_APPROVAL_CARD_WORDS.allowed);
    expect([...(view.alwaysAllowed ?? [])].sort()).toEqual(["deploy", "release"]);
    // Both runs again: neither asks.
    expect((await h.run("task-a", "--again-a", "deploy")).state).not.toBe("waiting");
    expect((await h.run("task-b", "--again-b", "release")).state).not.toBe("waiting");
  });

  it("takes an unanswered prompt down when its window passes, and the next press asks", async () => {
    const h = await home();
    const a = await h.run("task-a", "--a", "deploy");
    const cardA = h.f.cards.at(-1)?.id as string;
    const pressA = h.f.click(SECRETS_WORDS.once, h.cardOf(cardA));
    await h.shows(1);
    h.f.advance(301_000);
    await pressA;
    await h.shows(0);
    expect(await h.state(a.request)).toBe("waiting");
    expect((await h.f.settings.view()).message).toBe(SECRET_APPROVAL_CARD_WORDS.unconfirmed);
    expect(labels(h.cardOf(cardA))).toContain(SECRETS_WORDS.always);
    const again = h.f.click(SECRETS_WORDS.once, h.cardOf(cardA));
    await h.shows(1);
    h.hello.pin();
    await again;
    await h.settled(a.request, "completed");
  });

  it("takes the prompt down when its ask is cancelled, and saves nothing", async () => {
    const h = await home();
    const a = await h.run("task-a", "--a", "deploy");
    const pressA = h.f.click(SECRETS_WORDS.always, h.f.cards.at(-1));
    await h.shows(1);
    await h.f.settings.commandFor({ task: "task-a" }).cancel(a.request);
    await pressA;
    await h.shows(0);
    expect(await h.state(a.request)).toBe("cancelled");
    const view = await h.f.settings.view();
    expect(view.alwaysAllowed ?? []).toEqual([]);
    expect(view.message).not.toBe(SECRET_APPROVAL_CARD_WORDS.allowed);
    expect(await h.ran()).toEqual([""]);
  });

  it("takes the prompt down when Not now is pressed while it is open", async () => {
    const h = await home();
    const a = await h.run("task-a", "--a", "deploy");
    const cardA = h.f.cards.at(-1)?.id as string;
    const pressA = h.f.click(SECRETS_WORDS.once, h.cardOf(cardA));
    await h.shows(1);
    expect(labels(h.cardOf(cardA))).toEqual([SECRETS_WORDS.deny]);
    await h.f.click(SECRETS_WORDS.deny, h.cardOf(cardA));
    await pressA;
    await h.shows(0);
    expect(await h.state(a.request)).toBe("denied");
    expect(await h.ran()).toEqual([""]);
  });
});

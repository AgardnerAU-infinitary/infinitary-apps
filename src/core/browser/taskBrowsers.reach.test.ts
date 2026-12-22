import { describe, expect, it } from "vitest";
import { type FakePage, flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { AnswerReading } from "./pageAnswers";

/**
 * A page's call to a program on the browser's computer while the captain
 * holds it (docs/task-browser.md, "A program on the browser's computer"),
 * against the stand-in host. Its intent is pull request #2381's need: a
 * sign-in whose only way to confirm is an authenticator app on the computer
 * finishes in a task's browser, with Allow once for the page's call to the
 * port where the app listens, found by trying each port the page called and
 * asking only where a program listens, and for the app's own link. The real
 * guard and engines are driven by tests/e2e/task-browser-reach.spec.ts.
 */

const SITE = "acme.okta.com";
const PAGE = `https://${SITE}/signin/verify/okta/push`;
/** The ports Okta's sign-in widget tries, in its order; here a program listens only on a later one, as when the first is taken. */
const PORTS = [8769, 65111, 65112, 65121, 65122, 65131];
const LISTENING = 65112;
const APP_LINK = "com-okta-authenticator:/deviceChallenge?challengeRequest=eyJraWQiOiJzZWNyZXQifQ";

/** A browser on the sign-in page, held by the captain, whose computer has a program on `LISTENING`. */
async function held(options: { openApp?: (url: string) => Promise<void> } = {}) {
  const tried: number[] = [];
  const h = harness({
    probe: async (_host, port): Promise<AnswerReading> => {
      tried.push(port);
      return port === LISTENING ? "answered" : "refused";
    },
    ...(options.openApp ? { openApp: options.openApp } : {}),
  });
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: PAGE });
  const page = h.pages[0] as FakePage;
  const handle = { session: h.browsers.session, generation: 1 };
  expect(await h.browsers.takeControl("t1", handle)).toEqual({ ok: true });
  return { ...h, browser, page, handle, tried };
}

/** The `reach` the browser's fact carries now. */
function reachOf(browsers: ReturnType<typeof harness>["browsers"]) {
  const fact = browsers.fact("t1");
  return fact?.state === "open" ? fact.reach : undefined;
}

/** The page's probe of one port, as the widget sends it from the sign-in page. */
function probe(page: FakePage, port: number, from = PAGE): boolean {
  return page.opened.allow({ url: `http://127.0.0.1:${port}/probe`, topLevel: false, page: from });
}

describe("a page's call to a port on the browser's computer while the captain holds it", () => {
  it("is refused, and asks once, naming only the port where a program listens", async () => {
    const { browsers, page, tried } = await held();
    for (const port of PORTS) expect(probe(page, port)).toBe(false);
    for (const port of PORTS) probe(page, port);
    await flush();
    expect(tried).toEqual(PORTS);
    expect(reachOf(browsers)).toEqual({ id: 1, site: SITE, port: "127.0.0.1:65112" });
  });

  it("lets that page's origin reach the port after Allow once, until Return control", async () => {
    const { browsers, page, handle, guards } = await held();
    probe(page, LISTENING);
    await flush();
    expect(await browsers.answerAsk("t1", handle, 1, "allow")).toEqual({ ok: true });
    expect(reachOf(browsers)).toEqual({
      id: 1,
      site: SITE,
      port: "127.0.0.1:65112",
      allowed: true,
    });
    expect(probe(page, LISTENING)).toBe(true);
    expect(
      page.opened.allow({
        url: `http://127.0.0.1:${LISTENING}/challenge`,
        topLevel: false,
        page: PAGE,
      }),
    ).toBe(true);
    // Another site, and another port, stay refused.
    expect(probe(page, LISTENING, "https://tracker.example/")).toBe(false);
    expect(probe(page, 65111)).toBe(false);
    expect(guards[0]?.local?.("127.0.0.1", LISTENING)).toBe(true);
    expect(guards[0]?.local?.("127.0.0.1", 65111)).toBe(false);

    expect(await browsers.returnControl("t1", handle)).toEqual({ ok: true });
    expect(browsers.fact("t1")).not.toHaveProperty("reach");
    expect(probe(page, LISTENING)).toBe(false);
    expect(guards[0]?.local?.("127.0.0.1", LISTENING)).toBe(false);
  });

  it("goes with Not now and is not asked again while the captain holds the page", async () => {
    const { browsers, page, handle, tried } = await held();
    probe(page, LISTENING);
    await flush();
    expect(await browsers.answerAsk("t1", handle, 1, "not-now")).toEqual({ ok: true });
    expect(browsers.fact("t1")).not.toHaveProperty("reach");
    expect(probe(page, LISTENING)).toBe(false);
    await flush();
    expect(tried).toEqual([LISTENING]);
    expect(browsers.fact("t1")).not.toHaveProperty("reach");
  });

  it("is asked again after the captain takes control again", async () => {
    const { browsers, page, handle } = await held();
    probe(page, LISTENING);
    await flush();
    await browsers.answerAsk("t1", handle, 1, "not-now");
    await browsers.returnControl("t1", handle);
    expect(await browsers.takeControl("t1", handle)).toEqual({ ok: true });
    probe(page, LISTENING);
    await flush();
    expect(reachOf(browsers)).toEqual({ id: 2, site: SITE, port: "127.0.0.1:65112" });
  });

  it("refuses an answer to a number the page no longer asks", async () => {
    const { browsers, page, handle } = await held();
    probe(page, LISTENING);
    await flush();
    expect(await browsers.answerAsk("t1", handle, 2, "allow")).toEqual({
      ok: false,
      text: "The page no longer asks for that.",
    });
    expect(probe(page, LISTENING)).toBe(false);
  });
});

describe("a page's calls to many ports while the captain holds it", () => {
  it("tries one port at a time and keeps at most sixteen waiting, so a page cannot open thousands of connections", async () => {
    const tried: number[] = [];
    const answers: ((reading: AnswerReading) => void)[] = [];
    const h = harness({
      probe: (_host, port) =>
        new Promise<AnswerReading>((resolve) => {
          tried.push(port);
          answers.push(resolve);
        }),
    });
    await h.browsers.forTask("t1").navigate({ url: PAGE });
    const page = h.pages[0] as FakePage;
    expect(
      await h.browsers.takeControl("t1", { session: h.browsers.session, generation: 1 }),
    ).toEqual({ ok: true });
    for (let port = 20_000; port < 21_000; port++) probe(page, port);
    await flush();
    expect(tried).toEqual([20_000]);
    for (let answered = 0; answered < 20; answered++) {
      answers[answered]?.("refused");
      await flush();
    }
    expect(tried).toEqual(Array.from({ length: 16 }, (_, index) => 20_000 + index));
  });
});

describe("a frame's move to a port on the browser's computer while the captain holds it", () => {
  /** Intent: the captain's choice that Allow once never reaches a frame's own move, which Okta's fetch never needs. */
  it("is refused without trying the port, and Allow once for the page never lets it through", async () => {
    const { browsers, page, handle, tried } = await held();
    const move = {
      url: `http://127.0.0.1:${LISTENING}/challenge`,
      topLevel: false,
      frame: true,
      page: PAGE,
    };
    expect(page.opened.allow(move)).toBe(false);
    await flush();
    expect(tried).toEqual([]);
    probe(page, LISTENING);
    await flush();
    expect(await browsers.answerAsk("t1", handle, 1, "allow")).toEqual({ ok: true });
    expect(probe(page, LISTENING)).toBe(true);
    expect(page.opened.allow(move)).toBe(false);
  });
});

describe("a page's call to a port while the crewmate drives", () => {
  it("is refused without trying the port or asking anyone", async () => {
    const tried: number[] = [];
    const { browsers, pages } = harness({
      probe: async (_host, port) => {
        tried.push(port);
        return "answered";
      },
    });
    await browsers.forTask("t1").navigate({ url: PAGE });
    expect(probe(pages[0] as FakePage, LISTENING)).toBe(false);
    await flush();
    expect(tried).toEqual([]);
    expect(browsers.fact("t1")).not.toHaveProperty("reach");
  });
});

describe("a page's move to an app link while the captain holds it", () => {
  it("asks by the link's scheme, and Allow once opens the whole link once", async () => {
    const opened: string[] = [];
    const { browsers, page, handle } = await held({
      openApp: async (url) => {
        opened.push(url);
      },
    });
    expect(page.opened.allow({ url: APP_LINK, topLevel: true })).toBe(false);
    expect(reachOf(browsers)).toEqual({
      id: 1,
      site: SITE,
      app: "com-okta-authenticator",
    });
    expect(await browsers.answerAsk("t1", handle, 1, "allow")).toEqual({ ok: true });
    expect(opened).toEqual([APP_LINK]);
    expect(browsers.fact("t1")).not.toHaveProperty("reach");
    expect(browsers.fact("t1")).not.toHaveProperty("toldApp");
  });

  it("keeps the ask when the computer could not open the app", async () => {
    const { browsers, page, handle } = await held({
      openApp: async () => {
        throw new Error("no app claims it");
      },
    });
    page.opened.allow({ url: APP_LINK, topLevel: true });
    expect(await browsers.answerAsk("t1", handle, 1, "allow")).toEqual({
      ok: false,
      text: "The computer could not open that app.",
    });
    expect(reachOf(browsers)).toMatchObject({ id: 1, app: "com-okta-authenticator" });
  });

  it("is only told, as before, on a host that cannot open an app", async () => {
    const { browsers, page } = await held();
    page.opened.allow({ url: APP_LINK, topLevel: true });
    expect(browsers.fact("t1")).not.toHaveProperty("reach");
    expect(browsers.fact("t1")).toMatchObject({ toldApp: { site: SITE } });
  });

  it("asks for a listening port the page calls again once an app link before it is answered", async () => {
    const { browsers, page, handle } = await held({ openApp: async () => undefined });
    page.opened.allow({ url: APP_LINK, topLevel: true });
    probe(page, LISTENING);
    await flush();
    expect(reachOf(browsers)).toEqual({ id: 1, site: SITE, app: "com-okta-authenticator" });
    expect(await browsers.answerAsk("t1", handle, 1, "not-now")).toEqual({ ok: true });
    probe(page, LISTENING);
    await flush();
    expect(reachOf(browsers)).toEqual({ id: 2, site: SITE, port: "127.0.0.1:65112" });
  });

  it("asks for another authenticator's link the same way", async () => {
    const opened: string[] = [];
    const { browsers, page, handle } = await held({
      openApp: async (url) => {
        opened.push(url);
      },
    });
    page.opened.allow({ url: "msauth://auth?request=eyJraWQiOiJzZWNyZXQifQ", topLevel: true });
    expect(reachOf(browsers)).toEqual({ id: 1, site: SITE, app: "msauth" });
    expect(await browsers.answerAsk("t1", handle, 1, "allow")).toEqual({ ok: true });
    expect(opened).toEqual(["msauth://auth?request=eyJraWQiOiJzZWNyZXQifQ"]);
  });

  it.each([
    "ms-msdt:/id PCWDiagnostic /skip force",
    "search-ms:query=invoice&crumb=location:\\\\files.example.com\\share",
    "smb://files.example.com/share",
    "c:/Windows/System32/calc.exe",
    "shell:startup",
  ])("only tells %s, which runs a command, searches or opens a network share", async (url) => {
    const opened: string[] = [];
    const { browsers, page } = await held({
      openApp: async (link) => {
        opened.push(link);
      },
    });
    page.opened.allow({ url, topLevel: true });
    expect(reachOf(browsers)).toBeUndefined();
    expect(browsers.fact("t1")).toMatchObject({ toldApp: { site: SITE } });
    expect(opened).toEqual([]);
  });

  it("only tells a local+ link, whose app keeps it from web pages", async () => {
    const opened: string[] = [];
    const { browsers, page } = await held({
      openApp: async (link) => {
        opened.push(link);
      },
    });
    page.opened.allow({ url: "local+vscode://open?folder=/home", topLevel: true });
    expect(reachOf(browsers)).toBeUndefined();
    expect(browsers.fact("t1")).toMatchObject({ toldApp: { site: SITE } });
    expect(opened).toEqual([]);
  });

  it("asks for a frame of the page's own site, as Okta's sign-in widget opens its link", async () => {
    const { browsers, page } = await held({ openApp: async () => undefined });
    page.opened.allow({ url: APP_LINK, topLevel: false, page: `https://${SITE}` });
    expect(reachOf(browsers)).toEqual({ id: 1, site: SITE, app: "com-okta-authenticator" });
  });

  it.each([
    ["a frame of another site", { page: "https://ads.example.net" }],
    ["a frame whose maker the engine does not know", { frame: true }],
  ])("only tells %s, which the row would name as the page", async (_who, from) => {
    const { browsers, page } = await held({ openApp: async () => undefined });
    page.opened.allow({
      url: "ms-word:ofe|u|https://ads.example.net/a.docx",
      topLevel: false,
      ...from,
    });
    expect(reachOf(browsers)).toBeUndefined();
    expect(browsers.fact("t1")).toMatchObject({ toldApp: { site: SITE } });
  });

  it("only tells a new window's app link, whose opener the engine does not name", async () => {
    const { browsers, page } = await held({ openApp: async () => undefined });
    expect(page.opened.onPopup(APP_LINK)).toBeUndefined();
    expect(reachOf(browsers)).toBeUndefined();
    expect(browsers.fact("t1")).toMatchObject({ toldApp: { site: SITE } });
  });

  it("waits behind a port of the same site the captain has not answered", async () => {
    const { browsers, page } = await held({ openApp: async () => undefined });
    probe(page, LISTENING);
    await flush();
    page.opened.allow({ url: APP_LINK, topLevel: true });
    expect(reachOf(browsers)).toEqual({ id: 1, site: SITE, port: "127.0.0.1:65112" });
  });
});

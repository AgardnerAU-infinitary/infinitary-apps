import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { addressKind } from "../../src/core/browser/addresses";
import {
  ALLOW_ONCE_LABEL,
  RETURN_CONTROL_LABEL,
  TAKE_CONTROL_LABEL,
} from "../../src/shared/taskBrowser";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot } from "./pictures";
import { promptInput } from "./prompt";
import { expandDock, expectRecordBody, pressRow, recordCard, taskFact } from "./rails";
import { TASK_BROWSER_TAKE_MARKER, taskBrowserJourneys } from "./scenarios/taskBrowserJourneys";
import {
  clickOnPage,
  closeSite,
  onPage,
  pageSays,
  stopTaskBrowsers,
  browserView as view,
} from "./taskBrowser";
import { pressWindowKey, typeInto } from "./windowKeys";

/**
 * A sign-in page's call to an authenticator app on the browser's computer
 * while the captain holds a task's browser (docs/task-browser.md, "A program
 * on the browser's computer"), on the built-in engine. Its intent is pull
 * request #2381's need: a sign-in whose only way to confirm is an
 * authenticator app on the computer finishes in a task's browser, with Allow
 * once for the page's call to the port where the app listens, found by
 * trying each port the page called and asking only where a program listens,
 * and for the app's own link.
 *
 * The sign-in page is on a name off this computer, as Okta's is, so the
 * built-in engine is shown letting a page that is not on loopback reach it:
 * the name is the captain's private site and leads to this computer's own
 * private network address, the nearest to a public page a run with no
 * network can serve, and the browser reaches it through its guard as it
 * reaches a public one.
 *
 * The promised result: the page's probe of two ports is refused and one row
 * names the port where the stand-in authenticator listens; after Allow once
 * the page's next try reaches it and its challenge arrives; an app link
 * asks by its scheme and Allow once hands the whole link to the system's
 * opener; Return control takes the port back. The data is a sign-in page
 * and a stand-in authenticator this computer serves on loopback ports,
 * answering as Okta's sign-in widget expects (a `/probe`, then a POST to
 * `/challenge`); it needs no Mac and shares nothing but the hermetic
 * launcher's throwaway home. The crewmate is the take journey's script.
 */

const APP_LINK =
  "com-okta-authenticator:/deviceChallenge?challengeRequest=eyJraWQiOiJzdGFuZC1pbiJ9";

function signInPage(ports: number[]): string {
  return `<!doctype html><html><head><title>Sign in</title>
<style>body{background:rgb(240,242,245);color:rgb(30,30,30);font:28px sans-serif;padding:24px}button{font:inherit;margin:6px}</style></head><body>
<h1>Verify it's you</h1>
<p><button id="push">Sign in with the authenticator app</button></p>
<p id="verified">Not tried</p>
<p><button id="app">Open the authenticator app</button></p>
<script>
const say = (words) => { document.getElementById('verified').textContent = words; };
document.getElementById('push').addEventListener('click', async () => {
  for (const port of ${JSON.stringify(ports)}) {
    try {
      const probe = await fetch('http://127.0.0.1:' + port + '/probe');
      if (!probe.ok) continue;
      const challenge = await fetch('http://127.0.0.1:' + port + '/challenge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challengeRequest: 'eyJraWQiOiJzdGFuZC1pbiJ9' }),
      });
      say(challenge.ok ? 'Verified through port ' + port : 'Challenge refused');
      return;
    } catch {}
  }
  say('No authenticator answered');
});
document.getElementById('app').addEventListener('click', () => { location.href = ${JSON.stringify(APP_LINK)}; });
</script></body></html>`;
}

const listen = async (
  server: ReturnType<typeof createServer>,
  host = "127.0.0.1",
): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return (server.address() as AddressInfo).port;
};

const SIGN_IN_NAME = "signin.example";

/** This computer's own address on a private network, which a listed name may lead to. */
const PRIVATE_ADDRESS = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry?.family === "IPv4" && addressKind(entry.address) === "private")?.address;

test("a sign-in's call to an authenticator app asks Allow once for the port where it listens, and for its app link", async () => {
  test.skip(
    !PRIVATE_ADDRESS,
    "this computer has no address on a private network to serve the sign-in page's name",
  );
  test.setTimeout(180_000);
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [taskBrowserJourneys],
    env: {
      INFINITARY_TASK_BROWSER_HOSTS: JSON.stringify({ [SIGN_IN_NAME]: [PRIVATE_ADDRESS] }),
    },
  });
  const { page, app } = launched;
  const challenges: string[] = [];
  const authenticator = createServer((request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-headers", "content-type");
    if (request.method === "OPTIONS") {
      response.end();
      return;
    }
    if (request.url === "/challenge") {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        challenges.push(body);
        response.end("{}");
      });
      return;
    }
    response.end("{}");
  });
  const authenticatorPort = await listen(authenticator);
  // A port nothing listens on: the widget tries it first and it refuses.
  const closed = createServer();
  const closedPort = await listen(closed);
  await closeSite(closed);
  const pageHtml = signInPage([closedPort, authenticatorPort]);
  const site = createServer((request, response) => {
    if (request.url === "/ready") {
      response.end("no");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(pageHtml);
  });
  const port = await listen(site, "0.0.0.0");
  const start = `http://127.0.0.1:${port}/`;
  const siteName = `${SIGN_IN_NAME}:${port}`;
  const url = `http://${siteName}/`;
  const authenticatorName = `127.0.0.1:${authenticatorPort}`;
  const title = `${TASK_BROWSER_TAKE_MARKER}${start} open`;
  const detail = async (): Promise<TaskDetail> =>
    page.evaluate(async (wanted) => {
      const row = (await window.infinitary.tasks.board()).tasks.find((t) => t.title === wanted);
      return (row ? await window.infinitary.tasks.detail(row.id) : null) as TaskDetail;
    }, title);
  await app.evaluate(({ shell }) => {
    const recorded: string[] = [];
    (globalThis as { __opened?: string[] }).__opened = recorded;
    shell.openExternal = async (target: string) => {
      recorded.push(target);
    };
  });
  const opened = () => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []);
  try {
    await resizeWindow(app, page, { width: 1280, height: 900 });
    const task =
      await test.step("the captain takes a task's browser on the sign-in page", async () => {
        await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
        await promptInput(page).press("Enter");
        await expect
          .poll(async () => (await detail().catch(() => null))?.browser, { timeout: 60_000 })
          .toMatchObject({ state: "open" });
        const shown = await detail();
        await expandDock(page, "now");
        await pressRow(page, shown.key);
        await expectRecordBody(page);
        await taskFact(recordCard(page), "browser").locator("[data-browser-open]").click();
        await view(page, shown.id)
          .locator("[data-browser-chrome]")
          .getByRole("button", { name: TAKE_CONTROL_LABEL })
          .click();
        await expect(view(page, shown.id)).toHaveAttribute("data-browser-state", "captain", {
          timeout: 30_000,
        });
        await page.evaluate((name) => window.infinitary.browser.addPrivateSite(name), SIGN_IN_NAME);
        const chrome = view(page, shown.id).locator("[data-browser-chrome]");
        await pressWindowKey(app, "l", ["alt", "meta"]);
        await typeInto(chrome.getByRole("textbox", { name: m.cardBrowserAddress() }), url);
        await page.keyboard.press("Enter");
        await expect
          .poll(() => pageSays(app, url, "verified"), { timeout: 30_000 })
          .toBe("Not tried");
        return shown;
      });
    const shown = view(page, task.id);
    const reach = shown.locator("[data-browser-reach]");

    await test.step("the page's probes are refused, and one row names the listening port", async () => {
      await clickOnPage(app, page, task.id, url, "push");
      await expect.poll(() => pageSays(app, url, "verified")).toBe("No authenticator answered");
      await expect(reach).toHaveAttribute("data-browser-reach", "port");
      await expect(reach).toHaveAccessibleName(
        m.cardBrowserReachPort({ site: siteName, port: authenticatorName }),
      );
      await expect(reach).toHaveCount(1);
      expect(challenges).toEqual([]);
      await heroShot(app, page, {
        region: reach,
        anchors: [shown.locator("[data-browser-chrome]")],
        name: "browser-allow-once-reach-app",
      });
    });

    await test.step("after Allow once, the page's next try reaches the authenticator", async () => {
      await reach.getByRole("button", { name: ALLOW_ONCE_LABEL }).click();
      await expect(reach).toHaveCount(0);
      await expect(shown.locator("[data-browser-told]")).toHaveText(
        m.cardBrowserReachAllowed({ site: siteName, port: authenticatorName }),
      );
      await clickOnPage(app, page, task.id, url, "push");
      await expect
        .poll(() => pageSays(app, url, "verified"))
        .toBe(`Verified through port ${authenticatorPort}`);
      expect(challenges).toEqual([
        JSON.stringify({ challengeRequest: "eyJraWQiOiJzdGFuZC1pbiJ9" }),
      ]);
    });

    await test.step("an app link asks by its scheme, and Allow once opens the whole link", async () => {
      await clickOnPage(app, page, task.id, url, "app");
      await expect(reach).toHaveAttribute("data-browser-reach", "app");
      await expect(reach).toHaveAccessibleName(
        m.cardBrowserReachApp({ site: siteName, app: "com-okta-authenticator" }),
      );
      expect(await opened()).toEqual([]);
      await reach.getByRole("button", { name: ALLOW_ONCE_LABEL }).click();
      await expect.poll(opened).toEqual([APP_LINK]);
      await expect(reach).toHaveCount(0);
      expect(await onPage(app, url, "location.href")).toBe(url);
    });

    await test.step("Return control takes the port back", async () => {
      await shown
        .locator("[data-browser-chrome]")
        .getByRole("button", { name: RETURN_CONTROL_LABEL })
        .click();
      await expect(shown).not.toHaveAttribute("data-browser-state", "captain");
      expect(
        await onPage(
          app,
          url,
          `fetch('http://127.0.0.1:${authenticatorPort}/probe').then(() => 'reached', () => 'refused')`,
        ),
      ).toBe("refused");
    });
  } finally {
    await stopTaskBrowsers(page);
    await closeSite(site);
    await closeSite(authenticator);
    await launched.close();
  }
});

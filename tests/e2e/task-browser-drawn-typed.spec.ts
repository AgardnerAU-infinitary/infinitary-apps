import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { scratchDir } from "../helpers/scratchDirs";
import { drawnCases, TYPED_WORDS } from "./drawnTypedCases";
import { launchApp } from "./launch";
import { closeSite } from "./taskBrowser";

/**
 * Once the captain has held a browser, no picture is taken of a page that
 * draws typed text the crewmate did not type, whether or not screen readers
 * can see the field, and a page that keeps such a field from people's sight
 * is still photographed (docs/task-browser.md, "A signed-in page"), for every
 * pairing of a kind of field and a way it is placed (`drawnCases`).
 * INF-17774: a card number in a field hidden from screen readers was
 * photographed. The engine alone decides what its tree lists, so it draws
 * every case here; the refusal's words are `taskBrowsers.drawnTyped.test.ts`'s.
 */

test("no picture shows what was typed on a page the captain handed back, however the page places the field", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(180_000);
  const dir = scratchDir("infinitary-drawn-typed-");
  const require = createRequire(import.meta.url);
  const fromVite = createRequire(require.resolve("vite"));
  const { build } = fromVite("esbuild") as { build: (options: unknown) => Promise<unknown> };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers'; export { createTaskBrowserHost } from './src/main/host/taskBrowser';`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: bundle,
  });
  const cases = drawnCases();
  const site = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    const asked = request.url ?? "/";
    if (asked.startsWith("/frame?")) {
      response.end(`<!doctype html>${decodeURIComponent(asked.slice("/frame?".length))}`);
      return;
    }
    const { port } = site.address() as AddressInfo;
    const html = cases[Number(asked.slice(1))]?.html ?? "";
    response.end(
      `<!doctype html><title>Card</title><h1>Card</h1>${html.replace("ORIGIN", `http://localhost:${port}`)}`,
    );
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const { port } = site.address() as AddressInfo;
  const launched = await launchApp();
  let answers: { photographed: boolean; text: string }[] = [];
  try {
    answers = await launched.app.evaluate(
      async ({ app }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const require = createRequire(`${app.getAppPath()}/package.json`);
        const { TaskBrowsers, createTaskBrowserHost } = require(input.bundle);
        const browsers: TaskBrowsers = new TaskBrowsers({
          host: createTaskBrowserHost(),
          evidenceDir: () => input.dir,
        });
        try {
          const crewmate = browsers.forTask("drawn");
          // Opening the other site's name first lets a page here show a frame from it.
          await crewmate.navigate({ url: `http://localhost:${input.port}/none` });
          await crewmate.navigate({ url: `http://127.0.0.1:${input.port}/none` });
          const handle = { session: browsers.session, generation: 1 };
          const held = await browsers.takeControl("drawn", handle);
          const returned = await browsers.returnControl("drawn", handle);
          if (!held.ok || !returned.ok) throw new Error("the page was not held and handed back");
          const read = [];
          for (let at = 0; at < input.count; at += 1) {
            await crewmate.navigate({ url: `http://127.0.0.1:${input.port}/${at}` });
            const shot = await crewmate.capture({ reason: "the task needs the page" });
            read.push({ photographed: shot.image !== undefined, text: shot.text });
          }
          return read;
        } finally {
          browsers.closeAll();
        }
      },
      { bundle, dir, port, count: cases.length },
    );
  } finally {
    await launched.close();
    await closeSite(site);
  }
  const said = cases.map(({ way, field, drawn }, at) => ({ way, field, drawn, ...answers[at] }));
  writeFileSync(
    info.outputPath("answers.txt"),
    said.map((each) => `${each.way}: ${each.field}: ${each.text}`).join("\n"),
  );
  const names = (list: typeof said) => list.map(({ way, field }) => `${way}: ${field}`);
  expect(names(said.filter((each) => each.drawn && each.photographed))).toEqual([]);
  expect(names(said.filter((each) => !each.drawn && !each.photographed))).toEqual([]);
  expect(names(said.filter((each) => each.text?.includes(TYPED_WORDS)))).toEqual([]);
});

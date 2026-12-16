/**
 * Stages the fork's Mac channel feed (`alpha-mac.yml`) for a finished archive from the build copy's own update code, so the
 * download address is the one compiled into the app: <work folder> <zip> <version> <feed folder>. It runs with no credentials.
 * The exact-version manifest is not staged: its reader requires a disk image the fork's Mac release does not make.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { FORK_ORIGIN } from "./mac.ts";

const [work, zip, version, feeds] = process.argv.slice(2);
if (!work || !zip || !version || !feeds) throw new Error("usage: mac-feed.ts <work> <zip> <version> <feed folder>");
const at = (path: string) => import(pathToFileURL(join(work, path)).href);
const { openModuleRunner, REPO_ROOT } = await at("scripts/moduleRunner.ts");
const modules = await openModuleRunner();
try {
  const { macFeed } = await modules.import(join(REPO_ROOT, "src/core/update/releaseFeeds.ts"));
  const bytes = readFileSync(zip);
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  const text: string = macFeed({ version, zip: { asset: basename(zip), size: statSync(zip).size, sha512 } });
  const feed = JSON.parse(text) as { version: string; path: string; sha512: string; files: { sha512: string; size: number }[] };
  // The saved build copy supplies the update code on a resume, so the feed is judged against the approved origin, not what that copy compiled in.
  const url = `${FORK_ORIGIN}releases/v${version}/${basename(zip)}`;
  const entry = feed.files[0] as { url?: string; sha512: string; size: number } | undefined;
  if (feed.files.length !== 1 || feed.version !== version || feed.sha512 !== sha512 || feed.path !== url || entry?.url !== url || entry.sha512 !== sha512 || entry.size !== bytes.length)
    throw new Error("the staged feed does not describe the final archive at the approved origin");
  mkdirSync(feeds, { recursive: true });
  writeFileSync(join(feeds, "alpha-mac.yml"), text);
} finally {
  await modules.close();
}

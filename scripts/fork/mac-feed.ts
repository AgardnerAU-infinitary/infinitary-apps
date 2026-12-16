/**
 * Stages the fork's Mac channel feed (`alpha-mac.yml`) for a finished archive: <zip> <version> <feed folder>. It runs with no
 * credentials and loads no module from any build copy, because on a resume that copy is the unchecked saved one and this runs
 * in the guest that holds the release files. The feed is the one `macFeed` (src/core/update/releaseFeeds.ts) writes for the fork's
 * origin; tests/fork-mac.test.ts compares the two byte for byte, so a change to that format fails there.
 * The exact-version manifest is not staged: its reader requires a disk image the fork's Mac release does not make.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { FORK_ORIGIN } from "./mac.ts";

const [zip, version, feeds] = process.argv.slice(2);
if (!zip || !version || !feeds) throw new Error("usage: mac-feed.ts <zip> <version> <feed folder>");
if (!/^\d+\.\d+\.\d+-alpha\.\d+$/.test(version)) throw new Error(`${version} is not an alpha version`);
const bytes = readFileSync(zip);
const sha512 = createHash("sha512").update(bytes).digest("base64");
const url = `${FORK_ORIGIN}releases/v${version}/${basename(zip)}`;
const text = `${JSON.stringify(
  {
    version,
    files: [{ url, sha512, size: bytes.length }],
    path: url,
    sha512,
    // electron-updater compares this with os.release(): Electron's macOS 12 floor is Darwin 21.
    minimumSystemVersion: "21.0.0",
  },
  null,
  2,
)}\n`;
mkdirSync(feeds, { recursive: true });
writeFileSync(join(feeds, "alpha-mac.yml"), text);

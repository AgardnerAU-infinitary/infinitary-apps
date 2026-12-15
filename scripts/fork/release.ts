/**
 * The real fork release (docs/fork-rehearsal.md, "The real fork release"): one signed release of the approved source,
 * built as x64 .deb and .rpm for the fork's own download origin, ready to publish. It reuses the native rehearsal's
 * build and evidence steps with the release's own version and origin.
 *
 *   keygen    makes the publisher key once, in a kept folder outside the repository and the release folders
 *   build     builds the packages from a fresh checkout of the approved source with the origin written in
 *   evidence  checks the build receipt, writes the build-result file and prints its digest, which only the caller keeps
 *   stage     signs and stages the release with the existing key, against the digest evidence printed
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { NATIVE_TARGETS, buildRelease, writeEvidence } from "./native.ts";
import { type ApprovedPair, BUILD_EVIDENCE_FILE, assertStageRequest, loadEndings, readKeyFile, readRecord, targetName, trustedTree } from "./rehearsal.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REHEARSAL = join(HERE, "rehearsal.ts");

const flags = (argv: string[]): Map<string, string> & { has(name: string): boolean } => {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) map.set((argv[i] ?? "").replace(/^--/, ""), argv[i + 1] ?? "");
  return map;
};

/** A path with every link on its existing part resolved, so a link cannot carry a folder into another. */
const resolved = (path: string): string => {
  let head = resolve(path);
  const tail: string[] = [];
  while (!existsSync(head)) {
    tail.unshift(head.slice(head.lastIndexOf(sep) + 1));
    head = dirname(head);
  }
  return join(realpathSync(head), ...tail);
};

/** Whether `child` is `parent` or below it, by path component: a child named `..x` is below, a sibling is not. */
const within = (parent: string, child: string): boolean => {
  const r = relative(resolved(parent), resolved(child));
  return r === "" || (r.split(sep)[0] !== ".." && !r.startsWith(sep));
};

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const f = flags(rest);
  const need = (name: string): string => {
    const v = f.get(name);
    if (!v) throw new Error(`missing --${name}`);
    return v;
  };
  const work = resolve(need("work"));
  const keyFolder = (): string => {
    const keys = resolve(need("keys"));
    // The private key lives in a kept folder of its own: never in a checkout, the work folder or a release folder.
    const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: HERE, encoding: "utf8" }).trim();
    const guarded = [work, repo, ...(f.get("out") ? [resolve(f.get("out") as string)] : [])];
    if (guarded.some((g) => within(g, keys))) throw new Error(`${keys} is inside the work folder, the repository or a release folder; the publisher key needs a kept folder of its own`);
    return keys;
  };
  if (command === "keygen") {
    const keys = keyFolder();
    const made = execFileSync("node", [REHEARSAL, "keygen", "--dir", keys], { encoding: "utf8" });
    writeFileSync(join(keys, "fingerprint.json"), made);
    console.log(made.trim());
    return 0;
  }
  // Every input is checked before a path is made from it or a container starts, by the rules staging itself applies.
  const treeName = need("tree");
  if (!/^s[12]$/.test(treeName)) throw new Error(`--tree is s1 or s2, not ${treeName}`);
  const tree = join(work, "clean", treeName);
  const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
  const source = trustedTree(tree, approved);
  const pair = approved.find((p) => p.source === source);
  if (!pair) throw new Error(`${source} is not an approved source`);
  const version = need("version");
  const origin = need("origin");
  const releaseId = Number(need("release-id"));
  assertStageRequest({
    repo: tree, tree, sourceSha: source, upstreamSha: pair.upstream, approved, version, releaseId, downloadBase: origin, artifacts: [],
    previous: f.has("previous") ? readRecord(need("previous")) : null, out: "",
  });
  const dir = join(work, "pkg", version);
  if (command === "build") {
    console.log(version, await buildRelease({ work, tree, version, pair, origin }));
    return 0;
  }
  if (command === "evidence") {
    console.log(version, await writeEvidence({ dir, tree, version, pair, origin }));
    return 0;
  }
  if (command === "stage") {
    const keys = keyFolder();
    if (!existsSync(join(keys, "release-key.pem"))) throw new Error(`no publisher key in ${keys}: make it first with keygen`);
    readKeyFile(join(keys, "release-key.pem"));
    // The digest comes from the evidence command's own output, kept by the caller; the file beside the packages cannot vouch for itself.
    const pin = need("evidence-sha256");
    if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error("--evidence-sha256 is the 64-digit digest `evidence` printed");
    const evidence = join(dir, BUILD_EVIDENCE_FILE);
    if (createHash("sha256").update(readFileSync(evidence)).digest("hex") !== pin) throw new Error("the build-result file is not the one evidence printed the digest of");
    const endings = await loadEndings(tree);
    const args = [
      REHEARSAL, "stage", "--tree", tree, "--source", source, "--upstream", pair.upstream,
      "--approved", approved.map((p) => `${p.source}:${p.upstream}`).join(","),
      "--version", version, "--release-id", String(releaseId), "--base", origin, "--key-dir", keys, "--out", resolve(need("out")),
      "--build-evidence", evidence, "--build-evidence-sha256", pin,
    ];
    if (f.has("previous")) args.push("--previous", resolve(need("previous")));
    for (const t of NATIVE_TARGETS) args.push("--artifact", `${t.platform}:${t.arch}:${t.kind}:${join(dir, targetName(t, version, endings) as string)}`);
    const done = spawnSync("node", args, { encoding: "utf8" });
    console.log(version, done.status, (done.stdout + done.stderr).trim().slice(-400));
    return done.status ?? 1;
  }
  console.error("usage: release.ts keygen --work <folder> --keys <folder> | build|evidence|stage --work <folder> --tree s1|s2 --version <v> --origin <url> --release-id <n> [--keys <folder> --out <folder> --evidence-sha256 <digest>]");
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);

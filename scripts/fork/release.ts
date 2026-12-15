/**
 * The real fork release (docs/fork-rehearsal.md, "The real fork release"): one signed release of the approved source, built as x64 .deb and .rpm
 * for the fork's own download origin, ready to publish. It reuses the native rehearsal's build, receipt and evidence
 * steps with the real origin and version in place of the rehearsal's.
 *
 *   build     builds the packages from a fresh checkout of the approved source with the origin written in
 *   evidence  checks the build receipt, then writes the build-result file and prints its digest
 *   stage     makes the publisher key once (keygen, in a folder outside the repository), then signs and stages the release
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type BuildReceipt, NATIVE_TARGETS, buildEvidence, makeReceipt, overlayOf, requireLocalRootless } from "./native.ts";
import { type ApprovedPair, BUILD_EVIDENCE_FILE, loadEndings, targetName, trustedTree } from "./rehearsal.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REHEARSAL = join(HERE, "rehearsal.ts");
const RECEIPT = "build-receipt.json";

const flags = (argv: string[]): Map<string, string> => {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) map.set((argv[i] ?? "").replace(/^--/, ""), argv[i + 1] ?? "");
  return map;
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
  const version = need("version");
  const origin = need("origin");
  const releaseId = Number(need("release-id"));
  const tree = join(work, "clean", need("tree"));
  const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
  // The checkout must sit at an approved source; that source's pair names the base.
  const source = trustedTree(tree, approved);
  const pair = approved.find((p) => p.source === source);
  if (!pair) throw new Error(`${source} is not an approved source`);
  const dir = join(work, "pkg", version);
  const endings = await loadEndings(tree);
  if (command === "build") {
    requireLocalRootless();
    // Creating the folder is the claim: it fails when another build or an earlier result holds it.
    mkdirSync(dirname(dir), { recursive: true });
    mkdirSync(dir);
    const build = join(work, "builds", `${version}-${randomBytes(3).toString("hex")}`);
    mkdirSync(dirname(build), { recursive: true });
    try {
      // The build reads the shared history through a read-only object store, so nothing it runs can write to it.
      const guard = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: tree, encoding: "utf8" }).trim();
      const objects = join(resolve(tree, guard), "objects");
      execFileSync("git", ["clone", "--quiet", "--shared", "--no-checkout", tree, build], { stdio: "pipe" });
      execFileSync("git", ["checkout", "--quiet", "--detach", source], { cwd: build, stdio: "pipe" });
      writeFileSync(join(build, "packaging/release-source.json"), overlayOf(build, source, origin));
      mkdirSync(join(work, "cache"), { recursive: true });
      const built = spawnSync(
        "podman",
        [
          "run", "--rm", "--label", "inf4.owner=build", "-e", "CI=1",
          "-v", `${build}:/src`, "-v", `${objects}:${objects}:ro`, "-v", `${join(work, "cache")}:/cache`, "-v", `${dir}:/out`,
          "-v", `${join(HERE, "native", "build.sh")}:/build.sh:ro`, "localhost/inf4-build:1", "bash", "/build.sh", version,
        ],
        { stdio: "inherit" },
      );
      if (built.status !== 0) throw new Error(`the build of ${version} failed`);
      const receipt = makeReceipt(build, dir, version, pair.upstream, endings, false, origin);
      writeFileSync(join(dir, RECEIPT), `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(version, receipt.sourceSha);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(build, { recursive: true, force: true });
    }
    return 0;
  }
  if (command === "evidence") {
    const receipt = JSON.parse(readFileSync(join(dir, RECEIPT), "utf8")) as BuildReceipt;
    const bound = [
      receipt.version === version,
      receipt.sourceSha === source,
      receipt.upstreamSha === pair.upstream,
      receipt.overlaySha256 === createHash("sha256").update(overlayOf(tree, source, origin)).digest("hex"),
      NATIVE_TARGETS.every((t) => (targetName(t, version, endings) as string) in receipt.packages),
    ];
    if (bound.includes(false)) throw new Error(`${version}: the build receipt does not bind these packages to the approved source, base and origin overlay (${bound.join(",")})`);
    const e = buildEvidence(dir, version, source, pair.upstream, endings);
    for (const a of e.artifacts) if (receipt.packages[a.name] !== a.sha256) throw new Error(`${version}: ${a.name} changed after the build receipt`);
    const text = `${JSON.stringify(e, null, 2)}\n`;
    const digest = createHash("sha256").update(text).digest("hex");
    writeFileSync(join(dir, BUILD_EVIDENCE_FILE), text);
    writeFileSync(join(dir, "build-evidence.sha256"), `${digest}\n`);
    console.log(version, digest);
    return 0;
  }
  if (command === "stage") {
    const keys = resolve(need("keys"));
    if (!existsSync(join(keys, "release-key.pem"))) {
      const made = execFileSync("node", [REHEARSAL, "keygen", "--dir", keys], { encoding: "utf8" });
      writeFileSync(join(keys, "fingerprint.json"), made);
    }
    const args = [
      REHEARSAL, "stage", "--tree", tree, "--source", source, "--upstream", pair.upstream,
      "--approved", approved.map((p) => `${p.source}:${p.upstream}`).join(","),
      "--version", version, "--release-id", String(releaseId), "--base", origin, "--key-dir", keys, "--out", resolve(need("out")),
      "--build-evidence", join(dir, BUILD_EVIDENCE_FILE),
      "--build-evidence-sha256", readFileSync(join(dir, "build-evidence.sha256"), "utf8").trim(),
    ];
    for (const t of NATIVE_TARGETS) args.push("--artifact", `${t.platform}:${t.arch}:${t.kind}:${join(dir, targetName(t, version, endings) as string)}`);
    const done = spawnSync("node", args, { encoding: "utf8" });
    console.log(version, done.status, (done.stdout + done.stderr).trim().slice(-400));
    return done.status ?? 1;
  }
  console.error("usage: release.ts build|evidence|stage --work <folder> --tree s1|s2 --version <v> --origin <url> --release-id <n> [--keys <folder> --out <folder>]");
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);

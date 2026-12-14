/**
 * The native fork rehearsal (docs/fork-rehearsal.md, "The native rehearsal"): the fork's staged releases as real
 * Ubuntu and Fedora packages, installed and run in disposable systemd containers under rootless podman.
 *
 *   evidence  writes each release's build-result file from the packages a build left and prints its digest
 *   stage     keygen, then `rehearsal.ts stage` for the three releases (first, second, forward recovery)
 *   run       drives one distribution's container through the scenarios and writes what it saw as JSON
 *
 * Every container, network and file this makes starts with `inf4-`. It never lists, enters or changes a container
 * it did not make. Nothing here installs on a live computer.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ApprovedPair,
  BUILD_EVIDENCE_FILE,
  type BuildEvidence,
  type SignedRecord,
  installVerified,
  loadEndings,
  readRecord,
  targetName,
  targetsOf,
  trustedTree,
} from "./rehearsal.ts";

/** The host is x64, so the native rehearsal packages and installs the x64 deb and rpm only (`--chips x64`). */
export const NATIVE_TARGETS = targetsOf(undefined, "x64");
export const ORIGIN_HOST = "fork-origin.test";
export const ORIGIN = `https://${ORIGIN_HOST}/`;
export const NETWORK = "inf4-net";
const HERE = dirname(fileURLToPath(import.meta.url));
const REHEARSAL = join(HERE, "rehearsal.ts");

/** What one scenario saw: the claim, the facts it read and whether they held. */
export type Observation = { id: string; ok: boolean; facts: Record<string, unknown> };

/** The three releases of the rehearsal: the update's two and the forward recovery, which re-stages the first one's source. */
export const RELEASES = [
  { id: 1, version: "0.8.18-alpha.901", tree: "s1" },
  { id: 2, version: "0.8.18-alpha.902", tree: "s2" },
  { id: 3, version: "0.8.18-alpha.903", tree: "s1" },
] as const;

const flags = (argv: string[]): Map<string, string[]> => {
  const map = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "") ?? "";
    map.set(key, [...(map.get(key) ?? []), argv[i + 1] ?? ""]);
  }
  return map;
};

const digestOf = (path: string): string => {
  const hash = createHash("sha256");
  hash.update(readFileSync(path));
  return hash.digest("hex");
};

/** The version and download origin a package's updater was rendered with, or null when its text names neither once. */
export function parseUpdater(text: string): { version: string; downloadBase: string } | null {
  const one = (name: string): string | null => {
    const found = [...text.matchAll(new RegExp(`^${name} = "([^"\n]*)"$`, "gm"))];
    return found.length === 1 ? (found[0]?.[1] ?? null) : null;
  };
  const version = one("VERSION");
  const downloadBase = one("DOWNLOAD_BASE");
  return version && downloadBase ? { version, downloadBase } : null;
}

/** What the built Ubuntu package's own updater reads, taken from the package file rather than from the build tree. */
export function packagedReading(deb: string): { version: string; downloadBase: string } {
  const text = execFileSync("sh", ["-c", 'dpkg-deb --fsys-tarfile "$1" | tar -xO ./opt/infinitary/resources/updater/infinitary-update', "sh", deb], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const read = parseUpdater(text);
  if (!read) throw new Error(`${deb}'s updater names no version and origin`);
  return read;
}

/** The build-result file a release's packages make: the source and base they came from and each package's digest and target. */
export function buildEvidence(
  dir: string,
  version: string,
  sourceSha: string,
  upstreamSha: string,
  endings: Awaited<ReturnType<typeof loadEndings>>,
  packaged: BuildEvidence["packaged"],
): BuildEvidence {
  const artifacts = NATIVE_TARGETS.map((t) => {
    const name = targetName(t, version, endings) as string;
    return { ...t, name, sha256: digestOf(join(dir, name)) };
  });
  return { sourceSha, upstreamSha, packaged, artifacts };
}

function run(cmd: string, args: string[], input?: string): { code: number; out: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
const podman = (args: string[], input?: string) => run("podman", args, input);

/** A command inside a container, as a user, through a shell that does not read the user's startup files. */
function inside(container: string, user: string, script: string, env: Record<string, string> = {}) {
  const e = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return podman(["exec", "-u", user, ...e, container, "bash", "-c", script]);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    if (check()) return true;
    await wait(1000);
  }
  return check();
}

const ORIGIN_SERVER = `
import http.server, ssl, os, sys
os.chdir("/srv/origin")
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("origin " + (fmt % args) + "\\n")
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain("/tls/server.crt", "/tls/server.key")
server = http.server.ThreadingHTTPServer(("0.0.0.0", 443), Quiet)
server.socket = ctx.wrap_socket(server.socket, server_side=True)
server.serve_forever()
`;

/** A private CA and a server certificate for the fork origin's name, with the key-usage extensions that strict verifiers (Python 3.13 and later) require; the containers trust only this CA. */
function makeTls(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const ssl = (args: string[], cwd = dir) => execFileSync("openssl", args, { cwd, stdio: "pipe" });
  ssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-subj", "/CN=inf4 rehearsal CA", "-addext", "basicConstraints=critical,CA:true", "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-addext", "subjectKeyIdentifier=hash"]);
  ssl(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", `/CN=${ORIGIN_HOST}`]);
  writeFileSync(join(dir, "san.cnf"), `subjectAltName=DNS:${ORIGIN_HOST}\nauthorityKeyIdentifier=keyid\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`);
  ssl(["x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.crt", "-days", "2", "-extfile", "san.cnf"]);
  writeFileSync(join(dir, "origin.py"), ORIGIN_SERVER);
}

type Run = { work: string; distro: "ubuntu" | "fedora"; evidence: string };

const fact = (obs: Observation[], id: string, ok: boolean, facts: Record<string, unknown>): void => {
  obs.push({ id, ok, facts });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${JSON.stringify(facts)}`);
};

function sample(c: string): Record<string, string> {
  const r = inside(c, "worker", "bash /opt/inf4/inside.sh sample", { HOME: "/home/worker" });
  const out: Record<string, string> = { raw: r.out.trim() };
  for (const line of r.out.split("\n")) {
    const m = /^service (\S+) active=(\S+) runs=(\S+) no-sandbox=(\S+) pid=(\d+) sandboxed=(\d+)/.exec(line);
    if (m) Object.assign(out, { label: m[1], active: m[2], runs: m[3], noSandbox: m[4], pid: m[5], sandboxed: m[6] });
    const p = /^package: (.*)$/.exec(line);
    if (p) out.package = p[1] ?? "";
    const h = /^helper: (.*)$/.exec(line);
    if (h) out.helper = h[1] ?? "";
  }
  return out;
}

async function execute(o: Run): Promise<Observation[]> {
  const obs: Observation[] = [];
  const staged = join(o.work, "staged");
  const keys = join(o.work, "keys");
  const tls = join(o.work, "tls");
  const originRoot = join(o.work, `origin-${o.distro}`);
  const c = `inf4-${o.distro}`;
  const originName = `inf4-origin-${o.distro}`;
  const approved = JSON.parse(readFileSync(join(o.work, "approved.json"), "utf8")) as ApprovedPair[];
  const trusted = JSON.parse(readFileSync(join(keys, "fingerprint.json"), "utf8")).fingerprint as string;
  const forkDefault = readFileSync(join(o.work, "fork-default.txt"), "utf8").trim();
  const rec = (n: 1 | 2 | 3): SignedRecord => readRecord(join(staged, "releases", `v${RELEASES[n - 1]?.version}`, "release.json"));
  const dirOf = (n: 1 | 2 | 3) => join(staged, "releases", `v${RELEASES[n - 1]?.version}`);
  const treeOf = (n: 1 | 2 | 3) => join(o.work, "clean", RELEASES[n - 1]?.tree ?? "");
  const kindOf: "deb" | "rpm" = o.distro === "ubuntu" ? "deb" : "rpm";
  const target = { platform: "linux" as const, arch: "x64" as const, kind: kindOf };
  const endingsByRelease: Record<number, Awaited<ReturnType<typeof loadEndings>>> = {};
  for (const n of [1, 2, 3] as const) endingsByRelease[n] = await loadEndings(treeOf(n));
  const nameOf = (n: 1 | 2 | 3) => targetName(target, RELEASES[n - 1]?.version ?? "", endingsByRelease[n] as never) as string;
  const verifyFor = (n: 1 | 2 | 3, artifactDir = dirOf(n)) => ({
    signed: rec(n),
    trustedKeys: [trusted],
    approved,
    forkDefaultSha: forkDefault,
    forkBase: ORIGIN,
    repo: treeOf(n),
    previous: n === 1 ? null : rec(1),
    installed: n === 1 ? null : rec((n - 1) as 1 | 2),
    targets: NATIVE_TARGETS,
    endings: endingsByRelease[n] as never,
    artifactDir,
  });

  if (!existsSync(join(tls, "ca.crt"))) makeTls(tls);
  mkdirSync(originRoot, { recursive: true });
  podman(["network", "create", NETWORK]);
  podman(["rm", "-f", c, originName]);
  const started = podman([
    "run", "-d", "--name", originName, "--network", NETWORK, "--network-alias", ORIGIN_HOST,
    "-v", `${tls}:/tls:ro`, "-v", `${originRoot}:/srv/origin:ro`, "localhost/inf4-ubuntu:1", "python3", "/tls/origin.py",
  ]);
  if (started.code !== 0) throw new Error(`the origin did not start: ${started.out}`);
  const up = podman([
    "run", "-d", "--name", c, "--systemd=always", "--network", NETWORK, "--security-opt", "label=disable",
    "-v", `${tls}/ca.crt:/ca/ca.crt:ro`, "-v", `${join(o.work, "node")}:/opt/node:ro`,
    "-v", `${join(o.work, "src", "r1")}:/opt/home-src:O`, "-v", `${join(HERE, "native")}:/opt/inf4:ro`,
    `localhost/inf4-${o.distro}:1`,
  ]);
  if (up.code !== 0) throw new Error(`the container did not start: ${up.out}`);
  const label = "com.getinfinitary.infinitary.work.service";
  const reachedCount = () => {
    const text = inside(c, "root", "cat /run/inf4/home.json").out;
    try {
      return (JSON.parse(text).reached as unknown[]).length;
    } catch {
      return 0;
    }
  };
  const installedVersion = () => inside(c, "worker", "/opt/infinitary/infinitary work version 2>&1 | head -n 1", { HOME: "/home/worker" }).out.trim();
  const asWorker = (script: string) => inside(c, "worker", script, userEnv());

  try {
    const boot = inside(c, "root", "bash /opt/inf4/inside.sh boot");
    const trust =
      o.distro === "ubuntu"
        ? "cp /ca/ca.crt /usr/local/share/ca-certificates/inf4.crt && update-ca-certificates >/dev/null && apt-get update -q >/dev/null 2>&1"
        : "cp /ca/ca.crt /etc/pki/ca-trust/source/anchors/inf4.crt && update-ca-trust";
    const trusted0 = inside(c, "root", trust);
    fact(obs, "container-ready", /systemd: (running|degraded)/.test(boot.out) && trusted0.code === 0, {
      boot: boot.out.trim(),
      os: inside(c, "root", ". /etc/os-release; echo $PRETTY_NAME").out.trim(),
    });

    // The stand-in home is a system unit, so it is up at every boot before anyone logs in.
    const homeUnit = [
      "[Unit]", "Description=Stand-in home of the native fork rehearsal", "After=network.target",
      "[Service]", "WorkingDirectory=/opt/home-src", "Environment=PATH=/opt/node/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      "ExecStart=/opt/node/bin/node node_modules/@playwright/test/cli.js test --config playwright.wsl.config.ts --timeout 21600000 tests/wsl/inf4-home.spec.ts",
      "ExecStartPre=/bin/cp /opt/inf4/home.spec.ts /opt/home-src/tests/wsl/inf4-home.spec.ts", "Restart=on-failure", "[Install]", "WantedBy=multi-user.target", "",
    ].join("\n");
    writeFileSync(join(o.work, "inf4-home.service"), homeUnit);
    podman(["cp", join(o.work, "inf4-home.service"), `${c}:/etc/systemd/system/inf4-home.service`]);
    inside(c, "root", "mkdir -p /run/inf4 && systemctl daemon-reload && systemctl enable --now inf4-home.service");
    const homeUp = await until(() => inside(c, "root", "test -f /run/inf4/home-ready").code === 0, 240);
    fact(obs, "home-ready", homeUp, { unit: inside(c, "root", "systemctl is-active inf4-home.service").out.trim() });

    // The first release goes through the verified path: the gate, then the real root installer under sudo.
    const installScript = (await import(join(treeOf(1), "src/core/update/rootInstall.ts"))).rootInstallScript({ work: true }) as string;
    const installRun = (n: 1 | 2 | 3, observed: { version: string } | "fresh") => {
      const seen: { code?: number; out?: string } = {};
      const verdict = installVerified({
        verify: verifyFor(n),
        target,
        observed,
        install: (file, sha, kind) => {
          inside(c, "root", "mkdir -p /var/tmp/inf4-pkg && chmod 755 /var/tmp/inf4-pkg");
          podman(["cp", file, `${c}:/var/tmp/inf4-pkg/pkg.${kind}`]);
          inside(c, "root", `chmod 644 /var/tmp/inf4-pkg/pkg.${kind}`);
          const r = inside(c, "worker", `sudo sh -c ${shellQuote(installScript)} sh /var/tmp/inf4-pkg/pkg.${kind} ${sha} ${kind}`);
          seen.code = r.code;
          seen.out = r.out.slice(-2000);
          return r.code === 0;
        },
      });
      return { verdict, seen };
    };
    trustedTree(treeOf(1), approved);
    const lingerBefore = inside(c, "root", "loginctl show-user worker -p Linger --value 2>&1").out.trim();
    const first = installRun(1, "fresh");
    fact(obs, "install-first", first.verdict.ok && first.seen.code === 0 && installedVersion().includes("901"), {
      verdict: first.verdict.ok,
      installerExit: first.seen.code,
      tail: first.seen.out?.split("\n").slice(-4),
      version: installedVersion(),
      packageType: inside(c, "root", "cat /opt/infinitary/resources/package-type").out.trim(),
    });
    const linger = inside(c, "root", "loginctl show-user worker -p Linger --value").out.trim();
    fact(obs, "linger-from-install", lingerBefore !== "yes" && linger === "yes", { lingerBefore, linger });

    // The origin and version the installed updater reads are the release's own, read from the guest's package.
    const updaterText = inside(c, "root", "cat /opt/infinitary/resources/updater/infinitary-update").out;
    const read = parseUpdater(updaterText);
    fact(obs, "installed-updater-origin", read?.downloadBase === ORIGIN && read?.version === RELEASES[0].version, { read });

    // A package that fails a check never reaches the installer.
    const tampered = join(o.work, `tampered-${o.distro}`);
    rmSync(tampered, { recursive: true, force: true });
    cpSync(dirOf(2), tampered, { recursive: true });
    const victim = join(tampered, nameOf(2));
    const bytes = readFileSync(victim);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    writeFileSync(victim, bytes);
    let reachedInstaller = false;
    const refused = installVerified({
      verify: verifyFor(2, tampered),
      target,
      observed: { version: RELEASES[0].version },
      install: () => {
        reachedInstaller = true;
        return true;
      },
    });
    rmSync(tampered, { recursive: true, force: true });
    fact(obs, "tampered-never-installs", !refused.ok && !reachedInstaller, { failures: refused.ok ? [] : refused.failures.map((f) => f.code) });

    // The package's own program joins the stand-in home; the user's service must then run with the sandbox on.
    inside(c, "worker", "bash /opt/inf4/inside.sh join", { HOME: "/home/worker" });
    const joinedAt = await until(() => reachedCount() > 0, 180);
    let s = sample(c);
    fact(obs, "service-up", joinedAt && s.active === "active" && s.runs === "package" && s.noSandbox === "no" && Number(s.sandboxed) > 0, {
      reached: reachedCount(), ...pick(s),
    });

    // Cold start: the container's systemd boots again and nobody logs in. The service must start on its own and
    // connect to the home, which is also started at boot, with no session of the worker's ever opened.
    const before = sample(c);
    const reachedBefore = reachedCount();
    const initStartBefore = inside(c, "root", "awk '{ print $22 }' /proc/1/stat").out.trim();
    podman(["restart", "-t", "30", c]);
    const back = inside(c, "root", "bash /opt/inf4/inside.sh boot");
    const connected = await until(() => sample(c).active === "active" && reachedCount() > 0, 180);
    s = sample(c);
    const sessions = inside(c, "root", "for id in $(loginctl list-sessions --no-legend | awk '{ print $1 }'); do loginctl show-session $id -p Class --value; done | grep -c '^user$' || true").out.trim();
    const initStart = inside(c, "root", "awk '{ print $22 }' /proc/1/stat").out.trim();
    fact(obs, "boot-without-login", connected && sessions === "0" && initStart !== initStartBefore && s.runs === "package" && s.pid !== before.pid && Number(s.sandboxed) > 0, {
      reachedBeforeBoot: reachedBefore, reachedAfterBoot: reachedCount(), sessions, pidBefore: before.pid, initStart, initStartBefore, boot: back.out.trim(), ...pick(s),
    });

    // A sandboxed restart: the user's own systemd restarts the service, which comes back with the sandbox enforced.
    const beforeRestart = sample(c);
    const restart = asWorker(`systemctl --user restart ${label}`);
    await until(() => sample(c).active === "active" && sample(c).pid !== beforeRestart.pid && Number(sample(c).sandboxed) > 0, 90);
    s = sample(c);
    fact(obs, "sandboxed-restart", restart.code === 0 && s.active === "active" && s.pid !== beforeRestart.pid && s.noSandbox === "no" && Number(s.sandboxed) > 0, {
      pidBefore: beforeRestart.pid, sandboxedBefore: beforeRestart.sandboxed, ...pick(s),
    });

    // A failed start and its recovery in place: the program cannot run, then it can.
    inside(c, "root", "chmod 000 /opt/infinitary/infinitary");
    asWorker(`systemctl --user restart ${label}`);
    const failedFor = await until(() => sample(c).active !== "active", 30);
    const failed = sample(c);
    inside(c, "root", "chmod 755 /opt/infinitary/infinitary");
    asWorker(`systemctl --user reset-failed ${label}; systemctl --user restart ${label}`);
    const recovered = await until(() => sample(c).active === "active" && Number(sample(c).sandboxed) > 0, 120);
    s = sample(c);
    fact(obs, "failed-start-recovers", failedFor && recovered && s.runs === "package" && s.noSandbox === "no", {
      duringFault: failed.active, afterRecovery: s.active, ...pick(s),
    });

    // The update: nothing newer is published, then release 2 is, after its gate.
    const updater = "/opt/infinitary/resources/updater/infinitary-update";
    const publish = (n: 1 | 2 | 3, mutate?: (file: string) => void) => {
      const version = RELEASES[n - 1]?.version ?? "";
      const to = join(originRoot, "releases", `v${version}`);
      rmSync(to, { recursive: true, force: true });
      mkdirSync(dirname(to), { recursive: true });
      cpSync(dirOf(n), to, { recursive: true });
      mutate?.(join(to, nameOf(n)));
    };
    const update = (n: 1 | 2 | 3) => inside(c, "root", `${updater} alpha ${RELEASES[n - 1]?.version}`);
    const none = update(2);
    fact(obs, "update-unpublished-refused", none.code !== 0 && installedVersion().includes("901"), { exit: none.code, said: none.out.trim().split("\n").pop() });

    const gate2 = installVerified({ verify: verifyFor(2), target, observed: { version: RELEASES[0].version }, install: () => true });
    publish(2);
    const took2 = update(2);
    fact(obs, "update-to-second", gate2.ok && took2.code === 0 && /installed=0\.8\.18-alpha\.902/.test(took2.out) && installedVersion().includes("902"), {
      gate: gate2.ok, exit: took2.code, said: took2.out.trim().split("\n").slice(-2), version: installedVersion(),
    });
    asWorker(`systemctl --user restart ${label}`);
    await until(() => sample(c).active === "active" && Number(sample(c).sandboxed) > 0, 90);
    s = sample(c);
    fact(obs, "second-runs", s.active === "active" && s.runs === "package" && s.noSandbox === "no" && Number(s.sandboxed) > 0, {
      version: installedVersion(), ...pick(s),
    });
    const same = update(2);
    publish(1);
    const older = update(1);
    fact(obs, "never-goes-back", same.code === 3 && older.code === 3 && installedVersion().includes("902"), { sameExit: same.code, olderExit: older.code });

    // A published package that differs from its checksum stops the updater with the installed release unchanged.
    publish(3, (file) => {
      const b = readFileSync(file);
      b[b.length - 1] = (b[b.length - 1] ?? 0) ^ 0xff;
      writeFileSync(file, b);
    });
    const changed = update(3);
    fact(obs, "changed-package-refused", changed.code === 65 && installedVersion().includes("902"), { exit: changed.code, version: installedVersion() });

    // Release 2 will not start; the forward recovery release (release 1's source, a higher version) replaces it.
    inside(c, "root", "chmod 000 /opt/infinitary/infinitary");
    asWorker(`systemctl --user restart ${label}`);
    await until(() => sample(c).active !== "active", 30);
    const broken = sample(c);
    const gate3 = installVerified({ verify: verifyFor(3), target, observed: { version: RELEASES[1].version }, install: () => true });
    publish(3);
    const took3 = update(3);
    asWorker(`systemctl --user reset-failed ${label}; systemctl --user restart ${label}`);
    await until(() => sample(c).active === "active" && Number(sample(c).sandboxed) > 0, 120);
    s = sample(c);
    fact(
      obs,
      "rollback-as-forward-release",
      gate3.ok && broken.active !== "active" && took3.code === 0 && s.active === "active" && s.runs === "package" && Number(s.sandboxed) > 0 && installedVersion().includes("903"),
      { gate: gate3.ok, whileBroken: broken.active, exit: took3.code, version: installedVersion(), ...pick(s) },
    );
  } finally {
    const logs = podman(["logs", c]).out;
    writeFileSync(join(o.evidence, `container-${o.distro}.log`), logs.slice(-200000));
    inside(c, "root", "journalctl --no-pager -o short-iso 2>&1 | tail -n 30000 > /var/tmp/journal.txt");
    podman(["cp", `${c}:/var/tmp/journal.txt`, join(o.evidence, `journal-${o.distro}.txt`)]);
    if (!process.env.INF4_KEEP) podman(["rm", "-f", c, originName]);
  }
  return obs;
}

const userEnv = () => ({ XDG_RUNTIME_DIR: "/run/user/1000", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", HOME: "/home/worker" });
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const pick = (s: Record<string, string>) => ({ active: s.active, runs: s.runs, noSandbox: s.noSandbox, sandboxed: s.sandboxed, pid: s.pid, package: s.package, helper: s.helper });

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const f = flags(rest);
  const work = resolve(f.get("work")?.[0] ?? "");
  if (command === "evidence") {
    const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
    for (const r of RELEASES) {
      const tree = join(work, "clean", r.tree);
      const pair = approved.find((p) => p.source === trustedTree(tree, approved)) as ApprovedPair;
      const dir = join(work, "pkg", r.version);
      const endings = await loadEndings(tree);
      const deb = join(dir, targetName({ platform: "linux", arch: "x64", kind: "deb" }, r.version, endings) as string);
      const e = buildEvidence(dir, r.version, pair.source, pair.upstream, endings, packagedReading(deb));
      const text = `${JSON.stringify(e, null, 2)}\n`;
      writeFileSync(join(dir, BUILD_EVIDENCE_FILE), text);
      writeFileSync(join(dir, "build-evidence.sha256"), `${createHash("sha256").update(text).digest("hex")}\n`);
      console.log(r.version, createHash("sha256").update(text).digest("hex"));
    }
    return 0;
  }
  if (command === "stage") {
    const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
    const keys = join(work, "keys");
    if (!existsSync(join(keys, "release-key.pem"))) {
      const made = execFileSync("node", [REHEARSAL, "keygen", "--dir", keys], { encoding: "utf8" });
      writeFileSync(join(keys, "fingerprint.json"), made);
    }
    const approvedArg = approved.map((p) => `${p.source}:${p.upstream}`).join(",");
    const out = join(work, "staged");
    for (const r of RELEASES) {
      const tree = join(work, "clean", r.tree);
      const source = trustedTree(tree, approved);
      const pair = approved.find((p) => p.source === source) as ApprovedPair;
      const dir = join(work, "pkg", r.version);
      const endings = await loadEndings(tree);
      const args = [
        REHEARSAL, "stage", "--tree", tree, "--source", source, "--upstream", pair.upstream, "--approved", approvedArg,
        "--version", r.version, "--release-id", String(r.id), "--base", ORIGIN, "--key-dir", keys, "--out", out,
        "--build-evidence", join(dir, BUILD_EVIDENCE_FILE),
        "--build-evidence-sha256", readFileSync(join(dir, "build-evidence.sha256"), "utf8").trim(),
      ];
      for (const t of NATIVE_TARGETS) args.push("--artifact", `${t.platform}:${t.arch}:${t.kind}:${join(dir, targetName(t, r.version, endings) as string)}`);
      if (r.id >= 2) args.push("--previous", join(out, "releases", `v${RELEASES[0].version}`, "release.json"));
      if (r.id === 3) args.push("--installed", join(out, "releases", `v${RELEASES[1].version}`, "release.json"));
      const done = spawnSync("node", args, { encoding: "utf8" });
      console.log(r.version, done.status, (done.stdout + done.stderr).trim().slice(-300));
      if (done.status !== 0) return 1;
    }
    return 0;
  }
  if (command === "run") {
    const distro = (f.get("distro")?.[0] ?? "ubuntu") as "ubuntu" | "fedora";
    const evidence = resolve(f.get("evidence")?.[0] ?? join(work, "evidence"));
    mkdirSync(evidence, { recursive: true });
    const obs = await execute({ work, distro, evidence });
    writeFileSync(join(evidence, `native-${distro}.json`), `${JSON.stringify(obs, null, 2)}\n`);
    return obs.every((o) => o.ok) ? 0 : 1;
  }
  console.error("usage: native.ts evidence|stage|run --work <folder> [--distro ubuntu|fedora] [--evidence <folder>]");
  return 2;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.stack : String(error));
      process.exitCode = 1;
    },
  );
}

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { hostEnv } from "../hostEnv";
import { hostPlatform, thisDeviceSystem } from "../platform";

export const LINUX_SOURCE_TOOLS = {
  node: "/opt/infinitary-source-worker/bin/node",
  pnpm: "/opt/infinitary-source-worker/bin/pnpm",
} as const;

const PROFILE = "/etc/apparmor.d/infinitary-source-worker";
export const LINUX_SOURCE_PROFILE_SHA256 =
  "2cee0f113b98ab9e3c78e860c9f65a17409b293c126a84ee5f33701e848265e2";

function probeCommand(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  capture = false,
): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn(program, args, {
      env,
      stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"],
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > 4096) child.kill("SIGKILL");
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.once("error", () => {
      clearTimeout(timer);
      done(null);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      done(code === 0 && output.length <= 4096 ? output : null);
    });
  });
}

export async function linuxSourceBootstrapReady(dataDir: string): Promise<boolean> {
  if (
    hostPlatform() !== "linux" ||
    thisDeviceSystem().chip !== "x64" ||
    process.getuid?.() === 0 ||
    process.geteuid?.() === 0
  )
    return false;
  let probe = "";
  try {
    const home = realpathSync(homedir());
    if (!/^\/home\/[a-z_][a-z0-9_-]*$/.test(home)) return false;
    if (realpathSync(dataDir) !== resolve(home, ".config/infinitary/work")) return false;
    for (const directory of [
      home,
      join(home, ".config"),
      join(home, ".config/infinitary"),
      dataDir,
    ]) {
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0)
        return false;
    }
    const profile = lstatSync(PROFILE);
    if (!profile.isFile() || profile.uid !== 0 || (profile.mode & 0o022) !== 0) return false;
    const policy = readFileSync(PROFILE, "utf8");
    const template = policy.replace(
      `${home}/.config/infinitary/work/`,
      "/home/@WORKER@/.config/infinitary/work/",
    );
    if (
      template === policy ||
      createHash("sha256").update(template).digest("hex") !== LINUX_SOURCE_PROFILE_SHA256
    )
      return false;
    accessSync("/usr/bin/systemd-run", constants.X_OK);
    for (const tool of Object.values(LINUX_SOURCE_TOOLS)) {
      const target = realpathSync(tool);
      if (!target.startsWith("/opt/infinitary-source-worker/")) return false;
      const file = statSync(target);
      if (!file.isFile() || file.uid !== 0 || (file.mode & 0o022) !== 0) return false;
      for (let parent = dirname(target); parent !== "/"; parent = dirname(parent)) {
        const directory = statSync(parent);
        if (!directory.isDirectory() || directory.uid !== 0 || (directory.mode & 0o022) !== 0)
          return false;
      }
      accessSync(target, constants.X_OK);
    }
    const env = hostEnv({
      PATH: `/opt/infinitary-source-worker/bin:${hostEnv().PATH ?? ""}`,
    });
    const node = await probeCommand(LINUX_SOURCE_TOOLS.node, ["--version"], env, true);
    const pnpm = await probeCommand(LINUX_SOURCE_TOOLS.pnpm, ["--version"], env, true);
    const nodeMajor = node && /^v(\d+)\./.exec(node)?.[1];
    if (!nodeMajor || Number(nodeMajor) < 24 || pnpm?.trim() !== "11.1.2") return false;
    if ((await probeCommand("/usr/bin/systemctl", ["--user", "show-environment"], env)) === null)
      return false;
    const source = join(dataDir, "source");
    mkdirSync(source, { recursive: true, mode: 0o700 });
    const sourceInfo = lstatSync(source);
    if (
      !sourceInfo.isDirectory() ||
      sourceInfo.uid !== process.getuid?.() ||
      (sourceInfo.mode & 0o022) !== 0 ||
      realpathSync(source) !== join(dataDir, "source")
    )
      return false;
    probe = mkdtempSync(join(source, ".sandbox-probe-"));
    const dist = join(probe, "node_modules/.pnpm/electron@bootstrap/node_modules/electron/dist");
    mkdirSync(dist, { recursive: true, mode: 0o700 });
    const executable = join(dist, "electron");
    copyFileSync("/usr/bin/cat", executable);
    const attachment = await probeCommand(executable, ["/proc/self/attr/current"], env, true);
    if (!attachment?.startsWith("infinitary-source-worker ")) return false;
    copyFileSync("/usr/bin/unshare", executable);
    return (
      (await probeCommand(
        executable,
        ["--user", "--map-root-user", "--", "/usr/bin/true"],
        env,
      )) !== null
    );
  } catch {
    return false;
  } finally {
    if (probe) rmSync(probe, { recursive: true, force: true });
  }
}

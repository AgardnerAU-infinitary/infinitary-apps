import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LINUX_SOURCE_PROFILE_SHA256, linuxSourceBootstrapReady } from "./linuxSourceBootstrap";
import {
  beginTrial,
  setAside,
  setAsidePath,
  type TrialWatch,
  trialPathOf,
  watcherScript,
  watchTrial,
} from "./updateTrial";

describe("the approved Linux source update rollback", () => {
  it("refuses an unprepared computer before claiming Linux source capability", async () => {
    const messages: string[] = [];
    await expect(
      linuxSourceBootstrapReady(scratchDir("infinitary-unsupported-source-"), (line) =>
        messages.push(line),
      ),
    ).resolves.toBe(false);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^Linux source bootstrap not ready: .+/);
  });

  it("pins the bootstrap profile that permits its sandbox", () => {
    const profile = readFileSync("packaging/linux/source-worker/infinitary-source-worker.apparmor");
    const hash = createHash("sha256").update(profile).digest("hex");
    expect(LINUX_SOURCE_PROFILE_SHA256).toBe(hash);
  });

  it("restores the previous service after an unconfirmed trial", () => {
    const dataDir = scratchDir("infinitary-linux-rollback-");
    const appDir = join(dataDir, "app");
    const service = join(dataDir, "infinitary.work.service");
    const installed = join(dataDir, "installed.json");
    const build = join(dataDir, "source", "new");
    mkdirSync(appDir);
    mkdirSync(build, { recursive: true });
    writeFileSync(service, "[Service]\nExecStart=/usr/bin/infinitary --work\n");
    writeFileSync(installed, '{"version":"1.0.0"}\n');
    const previous = setAsidePath(dataDir);
    const pairs = setAside(previous, [{ path: service }, { path: installed }]);
    writeFileSync(service, "[Service]\nExecStart=/usr/local/bin/infinitary --work\n");
    writeFileSync(installed, '{"version":"1.1.0"}\n');
    beginTrial(dataDir, build, previous);
    const trial = trialPathOf(dataDir);
    const { id } = JSON.parse(readFileSync(trial, "utf8")) as { id?: string };
    const script = watcherScript(
      {
        trial,
        claim: id ? `${trial}.${id}` : trial,
        previous,
        back: join(appDir, "went-back.json"),
        seconds: 0,
      },
      { restore: pairs, remove: [build], commands: [] },
    );

    const outcome = spawnSync("/bin/sh", ["-c", script]);

    expect(outcome.status).toBe(0);
    expect(readFileSync(service, "utf8")).toBe("[Service]\nExecStart=/usr/bin/infinitary --work\n");
    expect(readFileSync(installed, "utf8")).toBe('{"version":"1.0.0"}\n');
    expect(existsSync(build)).toBe(false);
    expect(existsSync(trialPathOf(dataDir))).toBe(false);
    expect(existsSync(join(appDir, "went-back.json"))).toBe(true);
  });

  it("refuses an unsupervised watcher before launching it", async () => {
    const dataDir = scratchDir("infinitary-unsupervised-trial-");
    mkdirSync(join(dataDir, "app"));
    beginTrial(dataDir, join(dataDir, "source", "new"), join(dataDir, "app", "before-update"));
    const watch: TrialWatch = { wrap: [], restart: [], reload: () => [], unload: () => [] };

    await expect(watchTrial(dataDir, watch, { required: true })).rejects.toThrow(
      "Trial watcher is not supervised",
    );
    expect(existsSync(trialPathOf(dataDir))).toBe(true);
  });

  it("refuses to start a trial when its systemd watcher cannot be launched", async () => {
    const dataDir = scratchDir("infinitary-linux-trial-");
    mkdirSync(join(dataDir, "app"));
    beginTrial(dataDir, join(dataDir, "source", "new"), join(dataDir, "app", "before-update"));
    const watch: TrialWatch = {
      wrap: [join(dataDir, "missing-systemd-run"), "--user", "--"],
      restart: ["systemctl", "--user", "restart", "infinitary.work.service"],
      reload: () => [],
      unload: () => [],
    };

    await expect(watchTrial(dataDir, watch, { required: true })).rejects.toThrow();
    expect(existsSync(trialPathOf(dataDir))).toBe(true);
  });
});

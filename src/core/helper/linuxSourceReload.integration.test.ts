import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DeviceGrant } from "@shared/devices";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type BackgroundContext, rewriteInBackground, type Systemctl } from "./background";
import { buildSourceHere, SOURCE_BUILD_FILE, sourceBuildDir } from "./sourceBuild";

vi.mock("./linuxSourceBootstrap", async (original) => ({
  ...(await original<typeof import("./linuxSourceBootstrap")>()),
  linuxSourceBootstrapReady: async () => true,
}));

it.each(["loaded", "reload fails"] as const)(
  "handles the Linux source trial when %s",
  async (outcome) => {
    const root = scratchDir("infinitary-source-systemd-");
    const dataDir = join(root, "work");
    const bin = join(root, "bin");
    mkdirSync(join(dataDir, "app"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(join(bin, "systemd-run"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const calls: string[][] = [];
    const systemctl: Systemctl = Object.assign(
      async (args: readonly string[]) => {
        calls.push([...args]);
        return { ok: outcome === "loaded" || calls.length > 1, output: "" };
      },
      { program: join(bin, "systemctl") },
    );
    const context: BackgroundContext = {
      flavor: "dev",
      dataDir,
      homeDir: root,
      uid: 1000,
      configHome: join(root, "config"),
      systemctl,
    };
    const service = {
      label: "infinitary.work.service",
      file: join(root, "config", "systemd", "user", "infinitary.work.service"),
    };
    rewriteInBackground(context, service, {
      launcher: { executable: "/usr/bin/infinitary", args: [] },
      env: {},
      app: null,
    });
    const commit = "ad8054fc58b8f82c4c324c0c6ff509e06429c5e3";
    const dir = sourceBuildDir(dataDir, commit);
    mkdirSync(join(dir, "node_modules", "electron"), { recursive: true });
    writeFileSync(join(dir, SOURCE_BUILD_FILE), JSON.stringify({ version: 1, commit }));
    writeFileSync(join(dir, "node_modules", "electron", "path.txt"), "electron");

    const built = await buildSourceHere({
      dataDir,
      commit,
      grant: {
        deviceId: "ubuntu-worker",
        at: "127.0.0.1:1",
        homeKey: "k",
      } as unknown as DeviceGrant,
      background: { context, env: {} },
      platform: "linux",
      tools: { node: "/usr/bin/node", pnpm: "/usr/bin/pnpm" },
    });
    expect(built).toEqual(expect.objectContaining({ restarts: true }));
    if (!("afterRun" in built)) throw new Error("The source trial did not start");
    await built.afterRun?.();
    if (outcome === "loaded") {
      expect(calls).toEqual([["--user", "daemon-reload"]]);
      expect(readFileSync(service.file, "utf8")).toContain(
        join(dir, "node_modules", "electron", "dist", "electron"),
      );
    } else {
      expect(calls).toEqual([
        ["--user", "daemon-reload"],
        ["--user", "daemon-reload"],
      ]);
      expect(readFileSync(service.file, "utf8")).toContain("/usr/bin/infinitary");
    }
  },
);

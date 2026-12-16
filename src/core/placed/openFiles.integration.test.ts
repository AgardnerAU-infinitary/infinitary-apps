import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { readLsof } from "./openFiles";

it.skipIf(process.platform !== "darwin")(
  "bounds only the sets a reading keeps, so folders a program holds leave its open file listed",
  async () => {
    // The disk reader once read nothing on a busy Mac: every set lsof listed counted toward its
    // bound, though it keeps only regular files, so a program's held folders could fill it.
    const root = realpathSync(scratchDir("infinitary-lsof-keep-"));
    let folder = root;
    while (folder.length < 900) folder = join(folder, "a-folder-a-watcher-holds-open");
    mkdirSync(folder, { recursive: true });
    const log = join(root, "build.log");
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `
      const fs = require('node:fs');
      for (let i = 0; i < 200; i++) fs.openSync(process.argv[1], 'r');
      fs.openSync(process.argv[2], 'a');
      console.log('open');
      process.stdin.resume();
    `,
        folder,
        log,
      ],
      { env: hostEnv(), stdio: ["pipe", "pipe", "inherit"] },
    );
    const exited = once(holder, "exit");
    try {
      const said = createInterface({ input: holder.stdout });
      expect((await once(said, "line", { signal: AbortSignal.timeout(4000) }))[0]).toBe("open");
      const select = ["-a", "-p", String(holder.pid), "-d", "^txt", "-F0pftn"];
      const bound = 64 * 1024;
      expect(await readLsof(select, { timeoutMs: 3000, maxBuffer: bound })).toBeNull();
      const kept = await readLsof(select, {
        timeoutMs: 3000,
        maxBuffer: bound,
        keep: /^(?!.*\0tDIR\0)/s,
      });
      expect(kept).toContain(`\0tREG\0n${log}\0`);
      expect(kept).not.toContain("\0tDIR\0");
    } finally {
      holder.stdin.end();
      await exited;
    }
  },
);

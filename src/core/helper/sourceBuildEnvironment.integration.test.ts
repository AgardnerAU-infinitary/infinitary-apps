import { execFileSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { findOnPath } from "../userBin";
import { sourceBuildEnvironment } from "./sourceBuild";

// The Ubuntu source Match rehearsal found that a dependency's postinstall could not find Node.
it("lets source build scripts find the selected Node and pnpm", () => {
  const pnpmInstalled = findOnPath("pnpm", hostEnv());
  if (!pnpmInstalled) throw new Error("The source-build test needs pnpm on the host path");
  const node = join(scratchDir("source-node-"), "node");
  const pnpm = join(scratchDir("source-pnpm-"), "pnpm");
  symlinkSync(process.execPath, node);
  symlinkSync(pnpmInstalled, pnpm);
  const env = sourceBuildEnvironment({ node, pnpm });
  const lines = execFileSync(
    "/bin/sh",
    ["-c", "command -v node; command -v pnpm; node --version"],
    {
      env,
      encoding: "utf8",
    },
  )
    .trim()
    .split("\n");
  expect(lines).toEqual([node, pnpm, process.version]);
});

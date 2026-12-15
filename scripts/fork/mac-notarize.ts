/**
 * The one-upload notarization of the fork's Mac build, run from the fork's own checked-in code and loading the build copy's
 * `notarizeArtifact` with its default budgets: <approved source checkout> <upload zip> <app> <journal>. The notary key, its ID and the
 * issuer arrive as APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER from scripts/fork/mac.ts alone. The first argument is the
 * approved, clean source checkout, never a saved build folder, so no resumed state supplies the code that holds the key.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [work, upload, target, journal] = process.argv.slice(2);
if (!work || !upload || !target || !journal) throw new Error("usage: mac-notarize.ts <source checkout> <upload.zip> <app> <journal>");
const at = (path: string) => import(pathToFileURL(join(work, path)).href);
const { openModuleRunner, REPO_ROOT } = await at("scripts/moduleRunner.ts");
const { notarizationRunner, notarizeArtifact, recordNotarizationNetwork } = await at("scripts/notarize.ts");
const auth = ["--key", process.env.APPLE_API_KEY, "--key-id", process.env.APPLE_API_KEY_ID, "--issuer", process.env.APPLE_API_ISSUER];
// Only the notarytool arguments carry the key; stapler and the network probes get an environment without it.
for (const name of Object.keys(process.env)) if (/^(APPLE_|CSC_|FORK_|NOTARY)/.test(name)) delete process.env[name];
const modules = await openModuleRunner();
try {
  const { hostEnv } = await modules.import(join(REPO_ROOT, "src/core/hostEnv.ts"));
  const env = hostEnv();
  await notarizeArtifact(
    { upload, target, journal },
    {
      run: notarizationRunner(env),
      auth,
      now: Date.now,
      pause: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
      recordNetwork: (operation: string, attempt: number, result: unknown) =>
        recordNotarizationNetwork(journal, operation, attempt, result, (command: string, args: string[]) =>
          spawnSync(command, args, { env, encoding: "utf8", timeout: 10_000 }),
        ),
    },
  );
} finally {
  await modules.close();
}

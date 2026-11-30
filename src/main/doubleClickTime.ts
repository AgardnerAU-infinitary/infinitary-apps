import { execFile } from "node:child_process";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";

/** What a click waits for the second of a double-click where the system gives no time: Chromium's own default on Windows and the Mac. */
export const DOUBLE_CLICK_FALLBACK_MS = 500;
const SHORTEST_MS = 200;
const LONGEST_MS = 3000;
const KEPT_MS = 10_000;

const within = (ms: number) => Math.min(LONGEST_MS, Math.max(SHORTEST_MS, Math.round(ms)));

/** The double-click time in milliseconds from what the system printed, or undefined when it says none. */
export function parseDoubleClickMs(platform: NodeJS.Platform, output: string): number | undefined {
  // Windows prints `DoubleClickSpeed    REG_SZ    500`; GNOME prints `uint32 400`.
  const found =
    platform === "win32"
      ? /DoubleClickSpeed\s+REG_SZ\s+(\d+)/i.exec(output)
      : /(\d+)\s*$/.exec(output.trim());
  const ms = found ? Number(found[1]) : Number.NaN;
  return Number.isFinite(ms) && ms > 0 ? within(ms) : undefined;
}

const print = (file: string, args: string[]): Promise<string> =>
  new Promise((done) =>
    execFile(
      file,
      args,
      { env: hostEnv(), encoding: "utf8", timeout: 2_000, windowsHide: true },
      (error, out) => done(error ? "" : out),
    ),
  );

async function readSystem(platform: NodeJS.Platform): Promise<number | undefined> {
  if (platform === "darwin") {
    const { systemPreferences } = await import("electron");
    // i18n-exempt: a settings key given to the system, read by no person
    const seconds = systemPreferences.getUserDefault(
      "com.apple.mouse.doubleClickThreshold",
      "double",
    );
    return typeof seconds === "number" && seconds > 0 ? within(seconds * 1000) : undefined;
  }
  if (platform === "win32")
    return parseDoubleClickMs(
      platform,
      // i18n-exempt: a registry path given to the system, read by no person
      await print("reg", ["query", "HKCU\\Control Panel\\Mouse", "/v", "DoubleClickSpeed"]),
    );
  return parseDoubleClickMs(
    platform,
    // i18n-exempt: a settings schema given to the system, read by no person
    await print("gsettings", ["get", "org.gnome.desktop.peripherals.mouse", "double-click"]),
  );
}

let kept: { ms: number; at: number } | null = null;

/**
 * How long this computer lets the second click of a double-click follow the first, as its own setting
 * says (docs/copy-on-select.md): a link waits that long before it opens, so a double-click the person's
 * system times slower than Chromium's default still copies. Read at most every ten seconds.
 */
export async function systemDoubleClickMs(
  read: (platform: NodeJS.Platform) => Promise<number | undefined> = readSystem,
  now = Date.now(),
): Promise<number> {
  if (kept && now >= kept.at && now - kept.at < KEPT_MS) return kept.ms;
  const ms = (await read(hostPlatform()).catch(() => undefined)) ?? DOUBLE_CLICK_FALLBACK_MS;
  kept = { ms, at: now };
  return ms;
}

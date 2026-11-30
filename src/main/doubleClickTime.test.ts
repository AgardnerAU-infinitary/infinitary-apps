import { describe, expect, it } from "vitest";
import {
  DOUBLE_CLICK_FALLBACK_MS,
  parseDoubleClickMs,
  systemDoubleClickMs,
} from "./doubleClickTime";

// Intent (INA-37, captain's links choice): a link waits for the double-click time this computer's own setting gives.
describe("this computer's double-click time", () => {
  it("reads what Windows and GNOME print, and says none for anything else", () => {
    expect(
      parseDoubleClickMs(
        "win32",
        "\r\nHKEY_CURRENT_USER\\Control Panel\\Mouse\r\n    DoubleClickSpeed    REG_SZ    900\r\n\r\n",
      ),
    ).toBe(900);
    expect(parseDoubleClickMs("linux", "uint32 400\n")).toBe(400);
    expect(parseDoubleClickMs("linux", "")).toBeUndefined();
    expect(
      parseDoubleClickMs(
        "win32",
        "ERROR: The system was unable to find the specified registry key",
      ),
    ).toBeUndefined();
  });

  it("keeps the answer for ten seconds, and falls back to half a second when the system gives none", async () => {
    let reads = 0;
    const slow = async () => {
      reads += 1;
      return 1200;
    };
    expect(await systemDoubleClickMs(slow, 1_000_000)).toBe(1200);
    expect(await systemDoubleClickMs(slow, 1_005_000)).toBe(1200);
    expect(reads).toBe(1);
    expect(await systemDoubleClickMs(async () => undefined, 1_020_000)).toBe(500);
  });

  // Intent: a backwards timestamp must not make an old system answer fresh after the captain's repeated-test failure.
  it("reads again when the timestamp moves behind the cached answer", async () => {
    let reads = 0;
    const latest = Date.now() + 20_000;
    expect(
      await systemDoubleClickMs(async () => {
        reads += 1;
        return 1200;
      }, latest),
    ).toBe(1200);
    expect(
      await systemDoubleClickMs(async () => {
        reads += 1;
        return undefined;
      }, latest - 1),
    ).toBe(DOUBLE_CLICK_FALLBACK_MS);
    expect(reads).toBe(2);
  });
});

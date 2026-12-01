import type { DeviceChip, DeviceSystem } from "./devices";

export const LINUX_SOURCE_BUILDS_CHANGE = "linux-source-builds";

export function canBuildLinuxSource(
  system: DeviceSystem | undefined,
  chip: DeviceChip | undefined,
  changes: readonly string[] | undefined,
): boolean {
  return (
    system === "linux" && chip === "x64" && changes?.includes(LINUX_SOURCE_BUILDS_CHANGE) === true
  );
}

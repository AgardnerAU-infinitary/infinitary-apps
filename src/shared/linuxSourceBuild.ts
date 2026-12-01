import { buildsSourceThere, type DeviceChip, type DeviceSystem } from "./devices";

export function canAskSource(
  system: DeviceSystem | undefined,
  chip: DeviceChip | undefined,
): boolean {
  return buildsSourceThere(system) || (system === "linux" && chip === "x64");
}

export const LINUX_SOURCE_BUILDS_CHANGE = "linux-source-builds";
export const LINUX_SOURCE_READY = "linux-source-bootstrap-ready";

export function sourceHelloChanges(names: readonly string[], ready: boolean): readonly string[] {
  return ready ? [...names, LINUX_SOURCE_READY] : names;
}

export function canBuildLinuxSource(
  system: DeviceSystem | undefined,
  chip: DeviceChip | undefined,
  changes: readonly string[] | undefined,
): boolean {
  return (
    system === "linux" &&
    chip === "x64" &&
    changes?.includes(LINUX_SOURCE_BUILDS_CHANGE) === true &&
    changes.includes(LINUX_SOURCE_READY)
  );
}

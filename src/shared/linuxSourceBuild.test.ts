import { describe, expect, it } from "vitest";
import {
  canBuildLinuxSource,
  LINUX_SOURCE_BUILDS_CHANGE,
  LINUX_SOURCE_READY,
  sourceHelloChanges,
} from "./linuxSourceBuild";

describe("the approved Ubuntu source Match capability", () => {
  it("adds the runtime marker only after the worker is ready", () => {
    const changes = ["source-builds", LINUX_SOURCE_BUILDS_CHANGE];
    expect(sourceHelloChanges(changes, false)).toEqual([
      "source-builds",
      LINUX_SOURCE_BUILDS_CHANGE,
    ]);
    expect(sourceHelloChanges(changes, true)).toEqual([
      "source-builds",
      LINUX_SOURCE_BUILDS_CHANGE,
      LINUX_SOURCE_READY,
    ]);
  });

  it("requires the Linux x64 worker to advertise its own capability", () => {
    expect(
      canBuildLinuxSource("linux", "x64", [LINUX_SOURCE_BUILDS_CHANGE, LINUX_SOURCE_READY]),
    ).toBe(true);
    expect(canBuildLinuxSource("linux", "x64", [LINUX_SOURCE_BUILDS_CHANGE])).toBe(false);
    expect(canBuildLinuxSource("linux", "x64", [LINUX_SOURCE_READY])).toBe(false);
    expect(canBuildLinuxSource("linux", "x64", ["source-builds"])).toBe(false);
    expect(canBuildLinuxSource("linux", "x64", undefined)).toBe(false);
    expect(canBuildLinuxSource("linux", "arm64", [LINUX_SOURCE_BUILDS_CHANGE])).toBe(false);
    expect(canBuildLinuxSource("macos", "x64", [LINUX_SOURCE_BUILDS_CHANGE])).toBe(false);
    expect(canBuildLinuxSource(undefined, "x64", [LINUX_SOURCE_BUILDS_CHANGE])).toBe(false);
  });
});

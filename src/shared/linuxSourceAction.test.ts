import { describe, expect, it } from "vitest";
import { ACTIONS } from "./actions";
import * as m from "./i18n/messages.generated";

const device = {
  id: "ubuntu-worker",
  kind: "work" as const,
  name: "Ubuntu worker",
  pairedAt: 1,
  system: "linux" as const,
  chip: "x64" as const,
  inReach: true,
  otherVersion: {
    app: "0.8.10",
    takesWork: true,
    updateBy: "connection" as const,
    source: { commit: "ad8054fc58b8f82c4c324c0c6ff509e06429c5e3" },
  },
};

describe("the approved Linux source Match action", () => {
  it("offers Match for Ubuntu amd64 and refuses an unsupported architecture", () => {
    const offer = ACTIONS["device-update"].offer;
    if (!offer) throw new Error("The device update action must offer Match");

    expect(offer({ deviceId: device.id }, [device], { platform: "darwin" }).label).toBe("Match it");
    expect(() =>
      offer({ deviceId: device.id }, [{ ...device, chip: "arm64" }], { platform: "darwin" }),
    ).toThrow(m.devicesSourceNotMac({ device: "Ubuntu worker" }));
  });
});

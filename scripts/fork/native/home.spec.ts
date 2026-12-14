import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "@playwright/test";
import { startConnection } from "../../src/core/connection/connection";
import { DevicePairing } from "../../src/core/devices/pairing";
import type { CoreDispatch } from "../../src/core/dispatcher";
import { CoreEventBus } from "../../src/core/events";

/**
 * The stand-in home of the native fork rehearsal (docs/fork-rehearsal.md, "The native rehearsal"). It plays the
 * home as the project's tests/wsl/wslComputer.ts does, from the release's own checkout on the container's loopback,
 * with two differences the rehearsal needs: a fixed port and a pairing folder that survive the container's restart,
 * so the joined service can find its home again after a cold start. A system unit starts it at boot. It writes
 * every computer that reached it to /run/inf4/home.json, and one link a computer can join with to /run/inf4/link.
 * The driver copies it into the checkout's tests/wsl folder inside the container, never into the approved source.
 */
const PORT = Number(process.env.INF4_HOME_PORT ?? 47001);

test("a stand-in home answers the package's join and lists who reached it", async () => {
  mkdirSync("/run/inf4", { recursive: true });
  mkdirSync("/var/lib/inf4-home", { recursive: true });
  const pairing = new DevicePairing({
    dir: "/var/lib/inf4-home/devices",
    onProblem: () => {},
    interfaces: () => ({}),
    port: PORT,
    joinsFromAnotherMac: true,
  });
  const connection = startConnection({
    dispatch: (async (channel) => {
      throw new Error(`Rejected ${channel}`);
    }) as CoreDispatch,
    events: new CoreEventBus(),
    devices: pairing,
    port: PORT,
    name: () => "Rehearsal home",
  });
  const reached: { device: string; at: number }[] = [];
  connection.onWorkDevice((contact) => {
    if (contact.contact === "in-reach") reached.push({ device: contact.deviceId, at: Date.now() });
  });
  await connection.settled();
  const write = () =>
    writeFileSync("/run/inf4/home.json", `${JSON.stringify({ reached, devices: pairing.list() }, null, 2)}\n`);
  try {
    if (pairing.list().length === 0) {
      const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${PORT}` });
      writeFileSync("/run/inf4/link", `${link}\n`, { mode: 0o644 });
      await connection.settled();
    }
    writeFileSync("/run/inf4/home-ready", "1");
    // Until the container stops: the file below is how the driver reads who reached this home.
    for (;;) {
      write();
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  } finally {
    await connection.close();
    pairing.dispose();
  }
});

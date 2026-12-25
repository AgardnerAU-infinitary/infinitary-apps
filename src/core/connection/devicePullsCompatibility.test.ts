import { type DeviceView, deviceViewSchema } from "@shared/devices";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// A computer's live tasks with an open pull request (`device-pull-requests`;
// docs/devices.md, "Remove"): a view from before reads a device strictly, so
// it is never sent a device's `pulls`; a view naming the change reads it.
it("leaves a computer's pull request count out of the list for a view without the change", async () => {
  const mini: DeviceView = {
    id: "mini",
    kind: "mac",
    name: "Mac mini",
    system: "macos",
    tasks: 2,
    pulls: 1,
    pairedAt: 1_000,
    inReach: true,
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:devices:list") return [mini];
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: [] });
  const current = await connectClient(grant, { changes: ["device-pull-requests"] });
  const olderList = z.array(deviceViewSchema.omit({ pulls: true }));
  const { pulls: _said, ...without } = mini;
  expect(olderList.parse(await older.invoke("inf:devices:list", []))).toEqual([without]);
  expect(await current.invoke("inf:devices:list", [])).toEqual([mini]);
  at.events.emit("inf:devices", [mini]);
  const pushed = await older.push((push) => push.channel === "inf:devices");
  expect(olderList.parse(pushed.payload)).toEqual([without]);
  expect((await current.push((push) => push.channel === "inf:devices")).payload).toEqual([mini]);
  await older.close();
  await current.close();
});

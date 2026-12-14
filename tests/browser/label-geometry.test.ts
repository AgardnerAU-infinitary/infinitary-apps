import { afterEach, expect, test } from "vitest";
import "../../src/renderer/src/character/crew/modelLabels.css";
import "../../src/renderer/src/character/crew/computers.css";
import {
  type Box,
  clearLabel,
  type LabelPose,
  type SummaryLayout,
} from "../../src/renderer/src/character/crew/hover";

/**
 * INA-167's approved layout rule: a summary keeps clear of a crewmate's name
 * without measuring it on every paint. The name's box is read once and moved
 * by the pose the frame gives it (clearLabel); here that move is checked
 * against the real stylesheet's answer in a layer scaled as a crowded
 * formation is, for a text name and for a glyph target, with the text name
 * narrowed as it is near the window's edge.
 */

let host: HTMLElement | null = null;
afterEach(() => host?.remove());

function setup(scale: number, glyph: boolean) {
  host = document.createElement("div");
  host.style.cssText = `position:absolute;left:200px;top:200px;width:0;height:0;transform:scale(${scale});transform-origin:0 0;--crew-fit-scale:${scale};--crew-name-gap:6px`;
  const anchor = document.createElement("div");
  anchor.className = "fm-crew-model-anchor";
  const name = document.createElement("button");
  name.className = `fm-crew-model-name${glyph ? " fm-computer-crew-target" : ""}`;
  name.style.animation = "none";
  name.textContent = "A crewmate's name";
  anchor.append(name);
  host.append(anchor);
  document.body.append(host);
  const apply = (pose: LabelPose) => {
    anchor.style.transform = `translate(${pose.x}px, ${pose.y}px)`;
    name.style.width = `${pose.width}px`;
    name.style.height = glyph ? `${pose.height}px` : "";
  };
  const rect = (): Box => {
    const r = name.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  return { apply, rect };
}

const pose = (x: number, y: number, width: number, scale: number, glyph: boolean): LabelPose => ({
  x,
  y,
  width,
  height: glyph ? width : 0,
  glyph,
  scale,
});

for (const scale of [1, 0.6]) {
  for (const glyph of [false, true]) {
    test(`a name moved and narrowed by the frame is where clearLabel puts it (${glyph ? "glyph target" : "text name"}, formation scale ${scale})`, () => {
      const { apply, rect } = setup(scale, glyph);
      const read = pose(40, 60, glyph ? 24 : 120, scale, glyph);
      apply(read);
      const layout = { revision: 0 } as SummaryLayout;
      const first: Box = { left: 1e9, top: 1e9, right: -1e9, bottom: -1e9 };
      clearLabel(layout, "a", true, read, first, rect);
      const later = pose(150, 20, glyph ? 40 : 70, scale, glyph);
      apply(later);
      const predicted: Box = { left: 1e9, top: 1e9, right: -1e9, bottom: -1e9 };
      let reads = 0;
      clearLabel(layout, "a", true, later, predicted, () => {
        reads++;
        return null;
      });
      const actual = rect();
      expect(reads, "no new layout read").toBe(0);
      for (const side of ["left", "top", "right", "bottom"] as const)
        expect(predicted[side], side).toBeCloseTo(actual[side], 0);
    });
  }
}

import { describe, expect, it } from "vitest";
import { contractChange } from "../connection/contractChanges";
import { declaredAtHome } from "./declaredBranches";

/**
 * What a work computer's git endpoint asks its home before a push to a
 * branch it does not know as the task's (docs/forge.md, "Crew git through
 * the app"). Goal: a crewmate there pushes to a branch it declared, as on
 * the home computer, and a home that cannot say never widens what may move.
 */
describe("the branches a task declared, asked of the home", () => {
  const ASKED = { task: "t-1", host: "github.com", repository: "octo/journey.git" };
  const lists = [contractChange("task-declared-branches")];
  const home = (changes: readonly string[] | null, said: () => Promise<unknown>) => {
    const asked: unknown[] = [];
    const tell = (channel: string, args: unknown) => {
      asked.push([channel, args]);
      return said();
    };
    return { asked, reach: { tell, changes } };
  };

  it("sends an older home no request it does not know", async () => {
    const older = home([], async () => ({ branches: ["inf/adopted"], workingBranches: [] }));
    await expect(declaredAtHome(ASKED, older.reach)).resolves.toEqual({
      branches: [],
      workingBranches: [],
    });
    expect(older.asked).toEqual([]);
  });

  it("does not call the branch undeclared before the home was ever reached", async () => {
    const unmet = home(null, async () => ({ branches: [], workingBranches: [] }));
    await expect(declaredAtHome(ASKED, unmet.reach)).rejects.toThrow("not been reached yet");
    expect(unmet.asked).toEqual([]);
  });

  it("stops waiting on a home that does not answer", async () => {
    const hung = home(lists, () => new Promise(() => {}));
    await expect(declaredAtHome(ASKED, hung.reach, 20)).rejects.toThrow("did not answer in 0.02");
    expect(hung.asked).toEqual([["inf:work:declared-branches", [ASKED]]]);
  });
});

import { writeFileSync } from "node:fs";
import { browserShellMessages } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

/**
 * A crewmate that takes over an open pull request (docs/forge.md, "Crew git
 * through the app"): a brief carrying this marker first reviews someone
 * else's pull request (`REVIEWED_PULL`, after which `reviewed` runs), then
 * checks out the branch of the one it takes over, pushes a commit to it,
 * opens its change from that branch and pushes again. It pushes to the branch
 * it only reviewed, to the same name in another repository and to `main`.
 * It then waits for the test to take the home away (`home-away`), pushes its
 * own branch and the pull request's, waits for the home (`home-back`) and
 * pushes the pull request's once more, then again once that branch is the
 * project's working branch (`now-working`). Once the project is at another
 * address (`project-moved`), it reviews the pull request that has the first
 * one's number there and pushes to both repositories; it pushes again once
 * the task keeps its own address (`address-kept`), and once the project is at
 * another host (`host-moved`). Git's words for each push go to `pushes.txt`
 * in `dir`, where the test's signals are files too.
 */
export const DECLARED_BRANCH_MARKER = "carry on the open pull request";
export const DECLARED_BRANCH_REPORT = "The pull request's branch has the new commits";
export const PULL_BRANCH = "inf/open-pull";
/** The branch of a pull request the crewmate reviews and never opens its change from. */
export const OTHER_BRANCH = "inf/someone-elses";
/** The pull request the crewmate takes over, and its number in the repository the project moves to. */
export const TAKEN_OVER_PULL = 7;
export const REVIEWED_PULL = 8;
/** Another repository on the same host, with a branch of the same name. */
export const OTHER_REPOSITORY = "https://github.com/octo/other.git";

const commit = "git -c user.name=Crew -c user.email=crew@localhost commit -q --allow-empty -m";

export function declaredBranchPush(dir: string, reviewed: () => void): Scenario {
  const push = (heading: string, refspec: string) =>
    `{ echo "== ${heading}"; git push origin ${refspec}; } >> '${dir}/pushes.txt' 2>&1`;
  const pushElsewhere = (heading: string) =>
    `{ echo "== ${heading}"; git push --force ${OTHER_REPOSITORY} HEAD:refs/heads/${PULL_BRANCH}; } >> '${dir}/pushes.txt' 2>&1`;
  const until = (signal: string) => `until [ -e '${dir}/${signal}' ]; do sleep 0.1; done`;
  const before = [
    "own=$(git symbolic-ref --short HEAD)",
    `echo "$own" > '${dir}/own-branch.txt'`,
    `git push -q origin "$own" 2>/dev/null`,
    "git fetch -q origin",
    `git checkout -q -b ${PULL_BRANCH} origin/${PULL_BRANCH}`,
    `${commit} "fix: the first repair"`,
    push("before declaring", PULL_BRANCH),
    "echo pushed before declaring",
  ].join("\n");
  const after = [
    push("declared", PULL_BRANCH),
    `next=$(git -c user.name=Crew -c user.email=crew@localhost commit-tree -p origin/${OTHER_BRANCH} -m "on top" "origin/${OTHER_BRANCH}^{tree}")`,
    push("only reviewed", `"$next":refs/heads/${OTHER_BRANCH}`),
    'top=$(git -c user.name=Crew -c user.email=crew@localhost commit-tree -p origin/main -m "on top" "origin/main^{tree}")',
    push("main", '"$top":refs/heads/main'),
    pushElsewhere("same name elsewhere"),
    `echo done > '${dir}/declared'`,
    until("home-away"),
    `${commit} "fix: the second repair"`,
    push("own, home away", `HEAD:refs/heads/"$(cat '${dir}/own-branch.txt')"`),
    push("declared, home away", PULL_BRANCH),
    `echo done > '${dir}/away-pushed'`,
    until("home-back"),
    push("declared, home back", PULL_BRANCH),
    `echo done > '${dir}/back-pushed'`,
    until("now-working"),
    `${commit} "fix: the third repair"`,
    push("declared, now a working branch", PULL_BRANCH),
    `echo done > '${dir}/working-pushed'`,
    until("project-moved"),
    "echo pushed before the move",
  ].join("\n");
  const moved = [
    push("project moved, former address", PULL_BRANCH),
    pushElsewhere("project moved, same number there"),
    `echo done > '${dir}/moved-pushed'`,
    until("address-kept"),
    push("project moved, address kept", PULL_BRANCH),
    `echo done > '${dir}/kept-pushed'`,
    until("host-moved"),
    `${commit} "fix: the fourth repair"`,
    push("project at another host, address kept", PULL_BRANCH),
    `echo "== end" >> '${dir}/pushes.txt'`,
    "echo pushed every branch",
  ].join("\n");
  return () =>
    ({ body, isFirstmate, wantsStream, latestUserTail }) => {
      if (isFirstmate || !wantsStream) return undefined;
      const messages = providerMessages(body);
      const assignment = messages.findLastIndex(
        (message) => message.role === "user" && message.text.includes(DECLARED_BRANCH_MARKER),
      );
      if (assignment < 0) return undefined;
      if (latestUserTail.includes(DECLARED_BRANCH_REPORT) || calledTool(body, "report"))
        return { text: "done" };
      // A command past the shell's limit answers with its job's receipt first.
      const { readings, pending } = browserShellMessages(messages);
      if (pending) return { text: "" };
      const said = readings
        .slice(assignment + 1)
        .filter((message) => message.role === "tool")
        .map((message) => message.text);
      if (said.some((text) => text.includes("pushed every branch")))
        return { calls: [{ name: "report", args: { text: `${DECLARED_BRANCH_REPORT}.` } }] };
      if (said.some((text) => text.includes("pushed before the move"))) {
        const again = said.at(-1) ?? "";
        if (again.includes("pushed before the move"))
          return { calls: [{ name: "check_change", args: { pull: TAKEN_OVER_PULL } }] };
        writeFileSync(`${dir}/check-change-moved.txt`, again);
        return { calls: [{ name: "bash", args: { command: moved } }] };
      }
      if (calledTool(body, "open_change")) {
        writeFileSync(`${dir}/open-change.txt`, said.at(-1) ?? "");
        return { calls: [{ name: "bash", args: { command: after } }] };
      }
      if (said.some((text) => text.includes("pushed before declaring")))
        return {
          calls: [
            {
              name: "open_change",
              args: { title: "fix: the open pull request", branch: PULL_BRANCH },
            },
          ],
        };
      if (!calledTool(body, "check_change"))
        return { calls: [{ name: "check_change", args: { pull: REVIEWED_PULL } }] };
      writeFileSync(`${dir}/check-change.txt`, said.at(-1) ?? "");
      reviewed();
      return { calls: [{ name: "bash", args: { command: before } }] };
    };
}

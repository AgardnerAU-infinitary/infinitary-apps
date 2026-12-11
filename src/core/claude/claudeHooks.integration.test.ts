import { existsSync } from "node:fs";
import { join } from "node:path";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import {
  afterLastToolCall,
  answersTool,
  type ClaudeSeatBox,
  claudeSeatBox,
  seatBoxesFlushed,
} from "../../../tests/helpers/claudeSeatHarness";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { appPathsFor } from "../paths";
import { actionKey } from "../policy/actionOrder";
import type { SessionSpec } from "../session/session";
import { resetStoreLeasesForTest } from "./claudeStoreLease";

/**
 * INF-11292's approved plan, part personal-hooks, its tests: "a real exit-2
 * script on the boxed Claude client". The SDK's own client runs boxed on the
 * seat's harness against a local stub API (`claudeSeatBox`), in permission
 * bypass as a crewmate under Full access does, so only the app's own
 * `PreToolUse` and `PostToolUse` hooks stand between the model and the
 * command. Each hook is a real shell command reading Claude Code's input.
 */

vi.setConfig({ testTimeout: 15_000 });

const ACCOUNT = "acct_claude";
const MODEL = "claude-opus-5-5";
const CREW_INSTRUCTION = "You are a crewmate whose captain turned their own hooks on.";

/** Refuses a `touch`, read from Claude Code's input. */
const GUARD: HookRun = {
  id: "user-guard",
  name: "Claude Code user settings: guard",
  event: "PreToolUse",
  matcher: "Bash",
  timeout: 10,
  parts: [
    `input=$(cat); case "$input" in *'"tool_name":"Bash"'*touch*) echo "no new files from the shell" >&2; exit 2;; esac; exit 0`,
  ],
  files: [],
};

/** Fails every shell command's result, as a check after each call that fails does. */
const CHECK: HookRun = {
  id: "user-check",
  name: "Claude Code user settings: check",
  event: "PostToolUse",
  matcher: "Bash",
  timeout: 10,
  parts: [`cat >/dev/null; echo "type check failed: 3 errors" >&2; exit 2`],
  files: [],
};

/** The home's gate under Full access: a hook's stop is its stop too, anything else runs. */
function home() {
  const asked: GateAction[] = [];
  const ask = async (action: GateAction): Promise<GateVerdict> => {
    asked.push(action);
    if (action.hook && action.hook.answer !== "fail-result")
      return {
        run: false,
        step: "hook",
        key: actionKey(action),
        text: `stopped: ${action.hook.words}`,
      };
    return { run: true, step: "full", key: actionKey(action) };
  };
  return { asked, ask };
}

let api: StubApi;

beforeAll(async () => {
  api = await startStubApi((body) =>
    (body.system ?? []).some((block) => block.text?.includes(CREW_INSTRUCTION)),
  );
  return () => api.close();
});

afterEach(async () => {
  await seatBoxesFlushed();
  resetStoreLeasesForTest();
});

/** A crewmate's turn whose one call is the shell `command`: whether it ran, and what the model read after it. */
async function crewRuns(b: ClaudeSeatBox, command: string, runs: HookRun[]) {
  const marker = join(b.cwd, "ran.txt");
  let result = "";
  api.answer((request, res) => {
    if (answersTool(request)) {
      result = afterLastToolCall(request);
      return answerText(request, res, "Done.");
    }
    beginAnthropicStream(res, 42, request.n);
    writeAnthropicToolUse(res, 0, {
      id: `toolu_${request.n}`,
      name: "Bash",
      args: { command: command.replace("MARKER", `'${marker}'`) },
    });
    finishAnthropicStream(res, "tool_use", 7);
  });
  const gate = home();
  const hooks: NonNullable<SessionSpec["hooks"]> = {
    runs: () => runs,
    context: { copies: undefined, owner: "task-1" },
  };
  const session = await b.sessions.open({
    ...codingSpec({
      binding: { backend: "claude", accountId: ACCOUNT },
      cwd: b.cwd,
      model: { provider: "anthropic-claude", id: MODEL },
      instructions: CREW_INSTRUCTION,
      recordDir: appPathsFor(b.home).firstmateClaudeDir,
    }),
    approval: () => ({ mode: "full" }),
    actionGate: gate.ask,
    hooks,
  });
  await session.prompt("Write the marker file.").catch(() => undefined);
  return { result, ran: existsSync(marker), asked: gate.asked };
}

describe("a person's hooks on the boxed Claude client", () => {
  it("stops a command an exit-2 hook denies, and the model reads the hook's words", async () => {
    const run = await crewRuns(claudeSeatBox(api), "touch MARKER", [GUARD]);
    expect(run.ran).toBe(false);
    expect(run.result).toContain("no new files from the shell");
    expect(run.asked.map((action) => action.hook?.answer)).toEqual(["deny"]);
  });

  it("lets a command the hook allows run", async () => {
    const run = await crewRuns(claudeSeatBox(api), "echo ok > MARKER", [GUARD]);
    expect(run.ran).toBe(true);
  });

  it("gives the model an after-call hook's words with the command's result", async () => {
    const run = await crewRuns(claudeSeatBox(api), "echo ok > MARKER", [CHECK]);
    expect(run.ran).toBe(true);
    expect(run.result).toContain("type check failed: 3 errors");
    expect(run.asked.map((action) => action.hook?.answer)).toContain("fail-result");
  });
});

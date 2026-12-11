# Hooks

A person's own hooks hold for crew work on every model: Claude's client, Pi and Antigravity.
A hook is a command written for Claude Code's hooks, and Infinitary runs it itself at the action gate ([action gate](action-gate.md)), before each crewmate call and after it.
A hook before a call can stop it, or hold it for the captain's yes; a hook after a call can fail its result, and its words reach the crewmate with that result.

## The Hooks row

Settings, General has a Hooks row under Crew actions, off by default (`HooksRow.tsx`).
Turned on, it lists every hook found, each with:

- when it runs, before or after a call, and which calls it covers on every model, read from its matcher;
- its exact command;
- each file the command names, with the first 16 hex characters of the SHA-256 of its bytes and a Read button that shows its text, as the source holds it at that fingerprint or as its kept copy (`inf:settings:hooks:file`);
- its time limit, its own or 60 seconds, at most 10 minutes;
- where it was found.

Above the list, a line says hooks run on the computer that runs the crewmate, in its working copy, and that what the programs a command starts do is not kept.
No hook runs until the person presses its Turn on.
A hook Infinitary does not run is listed as Not run, with the reason: another event than `PreToolUse` or `PostToolUse` (`Stop`, `SessionStart` and the rest), a hook type other than `command`, a command longer than 8,192 characters, a command naming a file over 1 MiB under the home or project folder, a command naming a file from the project's folder that has no kept copy, which would run what the crewmate's working copy holds (a user hook's `$CLAUDE_PROJECT_DIR/...`, `./...` or `../...` anywhere in the line, or a relative path where the line names its program or the script a shell or interpreter runs, such as `.claude/hooks/guard.sh` or `bash scripts/check.sh`; for a project hook, such a file missing from the project's folder), a matcher that is not a regular expression, a time limit that is not between 1 second and 10 minutes, or more than 64 hooks.
Turning the row off stops every hook at once and keeps what was turned on, so turning it on again restores them.

## Where hooks come from

`findHooks` (`src/core/hooks/hookSources.ts`) reads three sources, each time the list is read:

- The `hooks` key of the person's Claude Code user settings, read through the client library's own settings reader, its user tier alone.
- Each project's `.claude/settings.json` and `.claude/settings.local.json`, read from the project's own folder, never a task's working copy; a project's hook covers only that project's tasks.
- Hooks written in the row's Add a hook form, kept in Settings.

A crewmate cannot add, change or turn on a hook: it writes only in its working copy, which is never a source.
The first mate reads the list through the `hooks` catalog line and says which hooks are on; its offer opens Settings, General, and it never turns one on.
Plugin hooks never reach a crewmate.

## Kept copies

Turning a hook on keeps a copy of its command and of each file its command names (`HomeHooks`, `src/core/hooks/homeHooks.ts`, the one writer, under `userData/hooks/files/<sha256>/<name>`).
A file counts when a word of the command, quotes taken off, names a regular file under the home folder or the project's folder, directly or through `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (`hookCommandFiles`, `src/core/hooks/hookCommand.ts`).
The command that runs names each kept copy in place of the file; what the named programs read when they run is not kept.
Only kept copies run.
A source that changed since, in its command, matcher, time limit or any file's bytes, shows Changed beside the approved copy, which keeps running until the person presses Turn on again; a hook no longer found shows Removed and keeps running until turned off.
Turn on names the fingerprint of what the person saw, and the home refuses it when the source changed since.
The kept copies cross with the record in a home move and stream to each computer that keeps a copy of it (`RECORD_ROOTS`, [devices](devices.md)).

## The wire

A hook reads Claude Code's hook input on standard input and answers as Claude Code reads an answer, so a script written for Claude Code works unchanged on every model (`src/core/hooks/hookWire.ts`).
Each runtime's calls are named as Claude Code names them: Pi's `bash`, `read`, `write`, `edit`, `grep`, `find` and `ls` become `Bash`, `Read`, `Write`, `Edit` or `MultiEdit`, `Grep`, `Glob` and `LS` with Claude Code's field names, Antigravity's calls by their protocol kind, and the app's own tools `mcp__infinitary__<name>`.
A path is absolute, from the working copy when the call named it relative.
`cwd` and `CLAUDE_PROJECT_DIR` are the task's working copy, and `session_id` is the crewmate's conversation.

## Answers

Every turned-on hook whose matcher covers the call runs at once (`beforeCall`, `afterCall`, `src/core/hooks/hookStep.ts`).

Before a call:

- Exit 2, `deny`, `block` or `continue: false` stops the call, and no yes lifts it.
- `ask` stops the call until the captain's yes on a consent card covers that exact call, once, as any gate stop's yes does.
- `allow` never skips a later step of the gate.
- Any other non-zero exit lets the call go on to the gate, as Claude Code does, and the crewmate reads the hook's words: with the call's result on Claude and Pi, or with the gate's stop, and leading the next prompt on Antigravity.
- A hook that cannot start, whose kept copy is missing, or that runs past its time limit stops the call.

When hooks disagree, a stop wins over an ask.
After a call, exit 2, `decision: "block"`, `continue: false`, a hook that cannot start or one past its limit fails the result: the crewmate reads the call as failed with the hook's words.
`additionalContext` joins the result's words.

A hook's stop, ask or failed result is a line on the task's timeline, with step `hook`, the hook's source and command, and its answer.

## Where it runs

Hooks run on the computer that runs the crewmate, under its task's process root, with the system shell (`runHook`, `src/core/hooks/hookRunner.ts`).

- Claude: the crewmate's `PreToolUse` hook runs them before the gate, and an in-app `PostToolUse` hook runs the after-call ones, whose failure the model reads after the call (`claudeActionGate`).
  The client waits for both callbacks as long as a timer can, since a callback it gives up on lets its call run (`GATE_HOOK_TIMEOUT_SECONDS`).
- Pi: `beforeToolCall` and `afterToolCall` (`gatePiCalls`); a failed result is an error carrying the hook's words.
- Antigravity: the permission ask the program sends before every call runs them first, and a stopped call's words lead the next prompt (`CrewGate`).
  The program's own after-call hook can only replace a call's result, is not given the result, and leaves the result as it was when it fails to run or times out, so it cannot fail a result as a hook that cannot start must here.
  The app runs the after-call hooks itself when the program reports a call done; one that fails the result ends the turn, and its words lead the next prompt.

### On another computer

The approved copies travel in the personal set under `.infinitary-hooks/<sha256>/<name>` ([personal resources](personal-resources.md), "One set, kept on each computer"), sent while Hooks is on, whether or not the personal instructions and skills are.
Each prompt carries the task's turned-on hooks as they stand (`hooks`, `personal-hooks` contract change), and the computer runs them from the set it keeps.
A copy the computer does not keep yet stops the call it covers, with words saying so.
A computer without the change is sent no message while the task has a hook turned on, so the task waits there until it updates (`hooksRefusal`).
An administrator's policy that keeps personal resources off a computer keeps the copies off too, so a covered call stops there.

## Cost

A hook runs outside the heavy-run line, so a slow one, such as a whole-project type check after every edit, slows every call it covers.

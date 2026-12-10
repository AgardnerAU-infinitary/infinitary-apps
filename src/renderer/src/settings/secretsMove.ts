import * as m from "@shared/i18n/messages.generated";
import { SECRETS_CREW_OFF_WORDS } from "@shared/secrets";
import { mainMessageRefusal } from "../app/composer";
import { type ShellState, useShellStore } from "../app/store";
import { isSettingsWindowPage } from "./settingsWindowPage";

/**
 * Why Move from another tool cannot start, from Settings or its command:
 * where no crewmate's use that needs a new approval can be allowed, the move
 * the crewmate would make cannot run, as every move needs one (docs/secrets.md, "On a computer that cannot confirm you").
 */
export function secretsMoveRefusal(s: Pick<ShellState, "secretsCrewOff">): string | null {
  return s.secretsCrewOff ? SECRETS_CREW_OFF_WORDS.note : null;
}

/**
 * Settings → Secrets' Move from another tool, and the command of the same
 * name (INF-4718's plan, piece 2; docs/secrets.md, "Bringing secrets from
 * another tool"): home, with the message box starting the ask to the first
 * mate and the caret after it, for the captain to name the tool. The first
 * mate starts the crewmate that moves them; nothing is sent from here.
 * Refused, as Go to the main message is, while the box is held. Returns the
 * words of the refusal, or null once it started.
 */
export async function moveSecrets(): Promise<string | null> {
  const shell = useShellStore.getState();
  const crewOff = secretsMoveRefusal(shell);
  if (crewOff !== null) return crewOff;
  // The message box is the main window's: it asks there, where its own holds apply.
  if (isSettingsWindowPage()) {
    try {
      const { outcome } = await window.infinitary.settingsWindow.showMain({
        draft: "secrets-move",
      });
      if (outcome === undefined || outcome.kind === "unreached") return m.settingsMainNotReached();
      return outcome.kind === "refused" ? outcome.text : null;
    } catch {
      return m.settingsMainNotReached();
    }
  }
  const held = mainMessageRefusal(shell);
  if (held !== null) return held;
  shell.focusMainMessage();
  shell.beginDraft(m.settingsSecretsMoveDraft());
  return null;
}

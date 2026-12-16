import * as m from "@shared/i18n/messages.generated";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { CommitsAs } from "../../src/renderer/src/settings/CommitsAs";
import { fakeBridge } from "./bridge";
import { held } from "./devicesTab";

/**
 * Review of INA-121, "Commits as": Change stays put while the name and email are being saved, so
 * the form, what was typed in it and a refusal are still there when the write answers, and the
 * Settings window's unsaved-edits guard keeps finding the form's dirty marker until then.
 */

const REVISION = "a".repeat(64);

test("Change is disabled while a save is held, and a refused save keeps the typed values and the error", async () => {
  const bridge = fakeBridge();
  const write = held<never>();
  bridge.answer("inf:forges:commit-identity", () => write.promise);
  Object.defineProperty(window, "infinitary", { value: bridge.api, configurable: true });
  const mount = document.createElement("div");
  document.body.append(mount);
  createRoot(mount).render(
    <CommitsAs
      connection={{ host: "github.com", commitIdentity: null, identityRevision: REVISION }}
      hostName="GitHub"
      where="on this computer"
    />,
  );
  const change = () => mount.querySelector("[data-commit-identity-change]") as HTMLButtonElement;
  const form = () => mount.querySelector("[data-commit-identity-form]") as HTMLElement | null;
  await expect.poll(change).not.toBeNull();
  await userEvent.click(change());
  await expect.poll(form).not.toBeNull();
  const name = mount.querySelector("form input") as HTMLInputElement;
  await userEvent.fill(name, "Ada Example");
  const email = form()?.querySelectorAll("input")[1] as HTMLInputElement;
  await userEvent.fill(email, "ada@example.invalid");
  expect(form()?.getAttribute("data-settings-draft")).toBe("dirty");

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:forges:commit-identity").length).toBe(1);
  expect(change().disabled).toBe(true);
  expect(form()?.getAttribute("data-settings-draft")).toBe("dirty");

  write.reject(new Error("the write was refused"));
  await expect.poll(() => change().disabled).toBe(false);
  expect(form()).not.toBeNull();
  expect(name.value).toBe("Ada Example");
  expect(email.value).toBe("ada@example.invalid");
  expect(form()?.textContent).toContain(m.settingsForgeCommitSaveFailed());
  expect(form()?.getAttribute("data-settings-draft")).toBe("dirty");
});

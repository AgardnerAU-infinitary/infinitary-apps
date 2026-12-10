import type { OpenEffect } from "@shared/cardEffects";
import type { ShellEffect } from "@shared/cards";

/** Whether a click's value asks only to show Settings, answering nothing (`opensSettingsOnly`). */
export function isNavigation(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && "navigate" in value && value.navigate === true
  );
}

/** The shell's effect for a card's open effect: what Settings is shown at, and what it starts on arrival. */
export function shellOpenEffect(effect: OpenEffect): ShellEffect {
  return {
    kind: "open",
    target: effect.target,
    ...(effect.signIn ? { signIn: effect.signIn } : {}),
    ...(effect.make ? { make: effect.make } : {}),
    ...(effect.remove ? { remove: effect.remove } : {}),
    ...(effect.add ? { add: effect.add } : {}),
    ...(effect.addressForm ? { addressForm: effect.addressForm } : {}),
    ...(effect.addFormCan ? { addFormCan: effect.addFormCan } : {}),
    ...(effect.update ? { update: effect.update } : {}),
    ...(effect.ability ? { ability: effect.ability } : {}),
    ...(effect.updateNow ? { updateNow: effect.updateNow } : {}),
    ...(typeof effect.tailscale === "boolean" ? { tailscale: effect.tailscale } : {}),
    ...(effect.privateSite ? { privateSite: effect.privateSite } : {}),
    ...(effect.signInOn ? { signInOn: effect.signInOn } : {}),
    ...(effect.forgeSignInOn ? { forgeSignInOn: effect.forgeSignInOn } : {}),
    ...(effect.addAccount ? { addAccount: effect.addAccount } : {}),
    ...(effect.section ? { section: effect.section } : {}),
    ...(effect.item ? { item: effect.item } : {}),
    ...(effect.readerCommand ? { readerCommand: effect.readerCommand } : {}),
    ...(effect.phone ? { phone: effect.phone } : {}),
  };
}

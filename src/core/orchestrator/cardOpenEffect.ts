import { type OpenEffect, opensSettingsOnly } from "@shared/cardEffects";
import type { Card, CardAction, ShellEffect } from "@shared/cards";
import { gestureSchema } from "./cardSubmissionValue";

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

/**
 * What a Settings press apart from its answer may do, after the checks every click clears:
 * the open effect itself, or why it is refused. The press names the offer it was drawn from,
 * so a replacement under the same action id, or a press that names none, opens nothing and the card is drawn again. The
 * sign-in it names is kept for the first mate by the caller, as a choice's would be.
 */
export function pressApart(
  card: Card,
  chosen: CardAction,
  submission: unknown,
): { refused: "undeclared" | "action-changed" } | { effect: ShellEffect; signIn?: string } {
  const effect = chosen.effect;
  if (effect?.kind !== "open" || !opensSettingsOnly(effect)) return { refused: "undeclared" };
  // The press always names the offer and opening it was drawn from; one that names none, or
  // another, was not drawn from this card.
  const gesture = submission === undefined ? undefined : gestureSchema.safeParse(submission);
  if (
    !gesture?.success ||
    gesture.data.remounted ||
    gesture.data.offerId !== card.offerId ||
    gesture.data.lifecycleId !== card.lifecycleId
  )
    return { refused: "action-changed" };
  return {
    effect: shellOpenEffect(effect),
    ...(card.author === "firstmate" && effect.signIn ? { signIn: effect.signIn } : {}),
  };
}

import { z } from "zod";

/**
 * The Image generation list in Settings → Intelligence (INF-11689's approved
 * plan; docs/image-generation.md): the places a crewmate's `generate_image`
 * may make a picture. Codex is the one row, the person's own Codex plan,
 * shown while a Codex account that can make pictures is connected here or on
 * a computer that runs work.
 */
export const IMAGE_GENERATION_ROWS = ["codex"] as const;
export type ImageGenerationRow = (typeof IMAGE_GENERATION_ROWS)[number];
export const imageGenerationRowSchema = z.enum(IMAGE_GENERATION_ROWS);

/**
 * The choice: each row's switch, a row never switched absent. An absent
 * switch is on: the captain's `image_default` answer on the plan, "On, like
 * the Web search rows".
 */
export const imageGenerationChoiceSchema = z.object({ codex: z.boolean() }).partial();
export type ImageGenerationChoice = z.infer<typeof imageGenerationChoiceSchema>;

/** Whether a row's switch is on under a choice. */
export function imageRowAllowed(choice: ImageGenerationChoice, row: ImageGenerationRow): boolean {
  return choice[row] !== false;
}

/** The list as Settings draws it: the rows shown, in order, each with its switch. */
export const imageGenerationViewSchema = z.object({
  rows: z.array(z.object({ id: imageGenerationRowSchema, allowed: z.boolean() })),
});
export type ImageGenerationView = z.infer<typeof imageGenerationViewSchema>;

/** The list shown: the Codex row only while a Codex account that can make pictures is connected. */
export function imageGenerationView(
  choice: ImageGenerationChoice,
  connected: (row: ImageGenerationRow) => boolean,
): ImageGenerationView {
  return {
    rows: IMAGE_GENERATION_ROWS.filter(connected).map((id) => ({
      id,
      allowed: imageRowAllowed(choice, id),
    })),
  };
}

/**
 * What the app knows of one Codex account for pictures, read from its
 * account and its allowance reading: whether it is on, its plan as the
 * reading names it (absent before a reading), whether its allowance is
 * spent, and whether it keeps going on credits (`answersOnCredits`).
 */
export type ImageAccount = {
  id: string;
  enabled: boolean;
  plan?: string;
  spent: boolean;
  onCredits: boolean;
  /** A picture request on it met OpenAI's refusal for its plan, and its plan reading has not changed since. */
  planRefused?: boolean;
};

/**
 * OpenAI's Free plans make no pictures ("Image generation isn't available on
 * the Free plan", OpenAI's Codex pricing page). The Codex usage reading names
 * them `free`, and a free workspace seat `free_workspace`.
 */
export function isFreePlan(plan: string | undefined): boolean {
  return plan !== undefined && /^free(\b|_)/i.test(plan.trim());
}

/**
 * Whether an account is served the tool as a session opens: it is on, its
 * plan is not a Free plan, the Codex switch is on, and no request on it met
 * a refusal for its plan since its plan was last read. A plan not yet read
 * is not called Free; the provider's refusal is what stops it then, and
 * marks it.
 */
export function imageAccountServes(choice: ImageGenerationChoice, account: ImageAccount): boolean {
  return (
    imageRowAllowed(choice, "codex") &&
    account.enabled &&
    !isFreePlan(account.plan) &&
    account.planRefused !== true
  );
}

/**
 * Whether one call may send a picture request to an account, read at the
 * call: it is served, and its allowance is left or it keeps going on
 * credits. This is the rule that no picture request reaches an account
 * whose switch is off, whose plan is Free, or whose allowance is spent
 * without Keep going on credits (`src/core/image/imageService.test.ts`
 * checks it in every case up to its bound).
 */
export function imageAccountDraws(choice: ImageGenerationChoice, account: ImageAccount): boolean {
  return imageAccountServes(choice, account) && (!account.spent || account.onCredits);
}

/**
 * The accounts one call may try, in order: only those that may draw, the
 * crewmate's own Codex account first, then those with allowance left
 * before those on credits, each group in the order given.
 */
export function imageAccountsToTry(
  choice: ImageGenerationChoice,
  accounts: readonly ImageAccount[],
  own?: string,
): ImageAccount[] {
  const drawing = accounts.filter((account) => imageAccountDraws(choice, account));
  const rank = (account: ImageAccount) => (account.id === own ? 0 : account.spent ? 2 : 1);
  return drawing
    .map((account, index) => ({ account, index }))
    .sort((a, b) => rank(a.account) - rank(b.account) || a.index - b.index)
    .map(({ account }) => account);
}

/** Why a call found no account to draw on, in the order a person would fix it. */
export type ImageRefusal = "off" | "none" | "free" | "plan" | "spent";

/** The first reason no account may draw, read off the accounts as they stand. */
export function imageRefusal(
  choice: ImageGenerationChoice,
  accounts: readonly ImageAccount[],
): ImageRefusal {
  if (!imageRowAllowed(choice, "codex")) return "off";
  const on = accounts.filter((account) => account.enabled);
  if (on.length === 0) return "none";
  if (on.every((account) => isFreePlan(account.plan) || account.planRefused))
    return on.some((account) => account.planRefused) ? "plan" : "free";
  return "spent";
}

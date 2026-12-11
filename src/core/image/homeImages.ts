import type { FmUsage } from "@shared/events";
import {
  type ImageAccount,
  type ImageGenerationChoice,
  type ImageGenerationView,
  imageAccountServes,
  imageGenerationView,
} from "@shared/imageGeneration";
import { CODEX_PROVIDER_ID } from "@shared/providers";
import type { CatalogModelView, QuotaSnapshotView, Slot } from "@shared/quota";
import type { AccountNow } from "../computers/computers";
import { orderCandidates } from "../routing/candidates";
import type { PiModelRef } from "../routing/routingEngine";
import { LOCAL_MACHINE_ID, type SessionBinding, type SessionFactory } from "../session/session";
import type { ToolOutput } from "../session/tools";
import {
  type GenerateImageInput,
  generateImage,
  type ImageCaller,
  imageAccountsOf,
  PlanRefusals,
} from "./imageService";

/**
 * The home's image generation (docs/image-generation.md): the Image
 * generation switch is the home's, a crewmate here makes pictures on this
 * home's Codex accounts, and a crewmate on a computer that runs work makes
 * them there, on that computer's accounts, asking the home only the switch
 * and the model (`inf:work:image-choice`).
 */

export type HomeImagesOptions = {
  choice(): ImageGenerationChoice;
  /**
   * A computer's accounts and allowance as they stand now, through the
   * computer port's `signIns` side (`SignInsNow`): this home's own for
   * `LOCAL_MACHINE_ID`, another computer's as it last said them, null while
   * it has said nothing.
   */
  signIns(machineId: string): {
    accounts: readonly Pick<AccountNow, "id" | "providerId" | "enabled">[];
    allowance: QuotaSnapshotView | null;
  } | null;
  /** The device ids of the computers that run work. */
  workComputers(): readonly string[];
  sessions: Partial<Record<"pi", SessionFactory>>;
  bindAccount(accountId: string): Promise<SessionBinding>;
  availableModels(): Array<PiModelRef & { slot?: Slot }>;
  catalog(): CatalogModelView[];
  recordUsage(input: {
    taskId: string;
    accountId?: string;
    model?: { provider: string; id: string };
    usage: FmUsage;
  }): void;
  now?: () => number;
};

export class HomeImages {
  /** This home's accounts a request met OpenAI's refusal for the plan on. */
  private readonly refusals = new PlanRefusals();

  constructor(private readonly options: HomeImagesOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** The Codex accounts of one computer, read now: this home's own, or what that computer last said. */
  accountsOn(machineId: string): ImageAccount[] {
    const now = this.options.signIns(machineId);
    // Only this home's own pictures mark an account, so another computer's
    // accounts carry none here; that computer keeps its own (`PlanRefusals`).
    return this.refusals.apply(
      now ? imageAccountsOf(now.accounts, now.allowance, this.now(), CODEX_PROVIDER_ID) : [],
    );
  }

  /**
   * Whether a crewmate session opening now on a computer is served
   * `generate_image`: the switch is on and that computer has a Codex account
   * that is on and whose plan is not Free. The allowance is read at each call.
   */
  served(machineId: string): boolean {
    const choice = this.options.choice();
    return this.accountsOn(machineId).some((account) => imageAccountServes(choice, account));
  }

  /** The list as Settings draws it: the Codex row while any computer has an account that may be served. */
  view(): ImageGenerationView {
    const choice = this.options.choice();
    const serves = (account: ImageAccount) => imageAccountServes({}, account);
    return imageGenerationView(
      choice,
      () =>
        this.accountsOn(LOCAL_MACHINE_ID).some(serves) ||
        this.options.workComputers().some((deviceId) => this.accountsOn(deviceId).some(serves)),
    );
  }

  /** The cheapest Codex model work may use, as a question's walk orders them. */
  model(): { provider: string; id: string } | undefined {
    const model = orderCandidates({
      available: this.options
        .availableModels()
        .filter((model) => model.provider === CODEX_PROVIDER_ID),
      catalog: this.options.catalog(),
      buckets: ["low", "medium", "high"],
    }).models[0];
    return model && { provider: model.provider, id: model.id };
  }

  /** A picture for a crewmate here, on this home's Codex accounts. */
  generate(
    caller: ImageCaller,
    input: GenerateImageInput,
    signal?: AbortSignal,
  ): Promise<ToolOutput & { isError?: true }> {
    return generateImage(
      {
        choice: () => this.options.choice(),
        accounts: () => this.accountsOn(LOCAL_MACHINE_ID),
        bind: (accountId) => this.options.bindAccount(accountId),
        open: this.options.sessions.pi?.open,
        model: () => this.model(),
        recordUsage: (spent) => this.options.recordUsage(spent),
        onPlanRefused: (account) => this.refusals.mark(account),
      },
      caller,
      input,
      signal,
    );
  }

  /** What a computer that runs work is answered before each call (`inf:work:image-choice`). */
  answer(): { choice: ImageGenerationChoice; model?: { provider: string; id: string } } {
    const model = this.model();
    return { choice: this.options.choice(), ...(model ? { model } : {}) };
  }

  /** A picture a computer that runs work made, booked here on the account it ran on there. */
  book(input: {
    taskId: string;
    accountId: string;
    model: { provider: string; id: string };
    usage: FmUsage;
  }): void {
    this.options.recordUsage(input);
  }
}

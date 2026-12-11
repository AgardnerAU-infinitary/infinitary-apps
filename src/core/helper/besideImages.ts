import type { FmUsage } from "@shared/events";
import type { ImageAccount, ImageGenerationChoice } from "@shared/imageGeneration";
import { CODEX_PROVIDER_ID } from "@shared/providers";
import type { QuotaSnapshotView } from "@shared/quota";
import type { PlacedSpec } from "@shared/work";
import {
  type GenerateImageInput,
  generateImage,
  imageAccountsOf,
  type PlanRefusals,
} from "../image/imageService";
import { GENERATE_IMAGE_TOOL_NAME } from "../pi/generateImageTool";
import type { SessionBinding, SessionFactory } from "../session/session";
import type { ToolOutput } from "../session/tools";

/**
 * A crewmate's `generate_image` on this computer, made here beside it on this
 * computer's own Codex accounts (docs/image-generation.md): the home answers
 * only its Image generation switch and the model to use, before each call;
 * this computer reads its own accounts and allowance; what a picture spent
 * is booked at the home.
 */

/** The home's answer to `inf:work:image-choice`. */
export type HomeImageChoice = {
  choice: ImageGenerationChoice;
  model?: { provider: string; id: string };
};

/** What this computer gives its pictures: its own accounts and allowance. */
export type BesideImagesHere = {
  accounts: () => Promise<readonly { id: string; providerId: string; enabled: boolean }[]>;
  allowance: () => Promise<QuotaSnapshotView | null | undefined>;
  /** The accounts here a request met OpenAI's refusal for the plan on (`PlanRefusals`). */
  refusals: PlanRefusals;
};

type AskHome = (
  channel: "inf:work:image-choice" | "inf:work:image-usage",
  args: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The `generate_image` a conversation opening here is bound: only when the
 * home named the tool and this computer makes pictures.
 */
export function conversationImages(
  host: {
    images?: BesideImagesHere | undefined;
    factories: { pi?: SessionFactory | undefined };
    bind: (binding: PlacedSpec["binding"], model?: PlacedSpec["model"]) => Promise<SessionBinding>;
  },
  spec: Pick<PlacedSpec, "tools" | "model"> & { binding: Pick<PlacedSpec["binding"], "project"> },
  input: {
    ask: AskHome;
    log: (line: string) => void;
    taskId: string;
    binding: SessionBinding;
    cwd: string;
    taskFolder: string;
  },
):
  | ((input: GenerateImageInput, signal?: AbortSignal) => Promise<ToolOutput & { isError?: true }>)
  | undefined {
  const here = host.images;
  if (!here || !spec.tools.includes(GENERATE_IMAGE_TOOL_NAME)) return undefined;
  const own =
    input.binding.backend === "pi" && spec.model?.provider === CODEX_PROVIDER_ID
      ? input.binding.accountId
      : undefined;
  const refusals = here.refusals;
  return async (asked, signal) => {
    let model: HomeImageChoice["model"];
    const choice = async (): Promise<ImageGenerationChoice> => {
      try {
        const answer = (await input.ask("inf:work:image-choice", {})) as HomeImageChoice;
        model = answer.model;
        return answer.choice;
      } catch (error) {
        // i18n-exempt: a line in this computer's own log, read in English like its others
        input.log(`the Image generation switch could not be read: ${messageOf(error)}`);
        // generateImage reads a throw as the home out of reach, and sends nothing.
        throw error;
      }
    };
    const accounts = async (): Promise<ImageAccount[]> =>
      refusals.apply(
        imageAccountsOf(
          await here.accounts().catch(() => []),
          await here.allowance().catch(() => undefined),
          Date.now(),
          CODEX_PROVIDER_ID,
        ),
      );
    return generateImage(
      {
        choice,
        accounts,
        bind: (accountId) =>
          host.bind({
            backend: "pi",
            provider: CODEX_PROVIDER_ID,
            accountId,
            ...(spec.binding.project !== undefined ? { project: spec.binding.project } : {}),
          }),
        open: host.factories.pi?.open,
        model: () => model,
        onPlanRefused: (account) => refusals.mark(account),
        recordUsage: ({ taskId: _task, ...spent }: { taskId: string } & SpentPicture) => {
          void input.ask("inf:work:image-usage", { ...spent }).catch((error: unknown) =>
            // i18n-exempt: a line in this computer's own log, read in English like its others
            input.log(`a picture's usage could not be booked: ${messageOf(error)}`),
          );
        },
      },
      {
        taskId: input.taskId,
        cwd: input.cwd,
        roots: [input.cwd, input.taskFolder],
        ...(own ? { own } : {}),
      },
      asked,
      signal,
    );
  };
}

type SpentPicture = { accountId: string; model: { provider: string; id: string }; usage: FmUsage };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

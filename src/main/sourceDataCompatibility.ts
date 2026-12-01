import { appPathsFor } from "@core/paths";
import { assertSavedDataCompatible } from "@core/storage/db";
import { assertKnowledgeCompatible, KnowledgeUnavailableError } from "@core/storage/knowledgeStore";
import {
  SAVED_DATA_REFUSAL_MESSAGE,
  SAVED_DATA_REFUSAL_TITLE,
  UnsupportedSavedDataError,
} from "@core/storage/savedDataCompatibility";
import type { ResetAnswer } from "@shared/reset";
import { RUN_INCOMPATIBLE_EXIT, RUN_WORDS } from "./runCommand";
import { showSavedDataRefusal } from "./savedDataRefusal";

type RefusalOptions = {
  windowless: boolean;
  hidden: boolean;
  reset: () => Promise<ResetAnswer>;
  end: (code: number, lines: readonly string[]) => void;
};

export async function refuseUnsupportedData(
  message: string,
  options: RefusalOptions,
): Promise<void> {
  if (options.windowless) {
    options.end(
      RUN_INCOMPATIBLE_EXIT,
      RUN_WORDS.refusal({ title: SAVED_DATA_REFUSAL_TITLE, message }),
    );
  } else {
    await showSavedDataRefusal(options.hidden, options.reset);
  }
}

export async function checkSourceData(dataDir: string, options: RefusalOptions): Promise<boolean> {
  try {
    assertSavedDataCompatible(dataDir);
    assertKnowledgeCompatible(appPathsFor(dataDir).knowledgeDir);
    return true;
  } catch (error) {
    if (error instanceof KnowledgeUnavailableError && error.reason === "unreadable") return true;
    if (
      !(error instanceof KnowledgeUnavailableError) &&
      !(error instanceof UnsupportedSavedDataError)
    )
      throw error;
    await refuseUnsupportedData(
      error instanceof UnsupportedSavedDataError ? error.message : SAVED_DATA_REFUSAL_MESSAGE,
      options,
    );
    return false;
  }
}

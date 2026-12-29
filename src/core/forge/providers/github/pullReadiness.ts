import type { ForgeReadiness } from "../../forge";

// GitHub's `unstable` can mean a failed check it does not hold this sign-in to.
// This reads host readiness only; the app applies its own all-checks rule separately.
export function readinessOf(pull: {
  draft?: boolean;
  mergeable?: boolean | null;
  mergeable_state?: string;
}): ForgeReadiness {
  if (pull.draft === true || pull.mergeable_state === "draft") return "draft";
  switch (pull.mergeable_state) {
    case "dirty":
      return "conflict";
    case "behind":
      return "behind";
    case "blocked":
      return "blocked";
    case "clean":
    case "unstable":
    case "has_hooks":
      return pull.mergeable === true
        ? "clean"
        : pull.mergeable === false
          ? "conflict"
          : "computing";
    default:
      return pull.mergeable === false ? "conflict" : "computing";
  }
}

import {
  type DecisionAnswer,
  type DecisionCaller,
  type DecisionModelCatalogRow,
  type DecisionQuestion,
  type DecisionState,
  decisionModelRow,
} from "@shared/decisions";
import type { FmUsage } from "@shared/events";
import {
  createQuotaHttp,
  isRateLimited,
  isSuccess,
  type QuotaHttp,
  QuotaTransportError,
} from "../../quota/http";
import {
  abstentionOf,
  type DecisionModel,
  type DecisionRun,
  failedAnswer,
  questionVersion,
} from "../decisionModel";

/**
 * Google's Gemini Decision 1, natively. The Decisions API takes one text
 * `input` and a map of typed questions, and answers each choice with its
 * option, a probability per option and a confidence. Pi has no adapter for
 * it, so the request and the reply are read here, with the rules `JevDecisionModel`
 * keeps: one bounded request, an unrecognised body is `schema` and never an
 * answer, certainty stays inside, and the abstention is withheld from the model.
 *
 * The key is the user's own, placed in `x-goog-api-key` and nowhere else.
 */

/** Google's list price for the model, dollars per million input tokens; output is always zero. */
export const GEMINI_INPUT_PRICE_PER_MTOK = decisionModelRow("gemini").inputPrice;

const MAX_OPTIONS = 255;
const QUESTION_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const MAX_OPTION_CHARS = 128;

export type GeminiDecisionModelOptions = {
  row: DecisionModelCatalogRow;
  /** Reads the user's own key. Undefined means no key, which means no request. */
  key: () => string | undefined;
  /** Dev/e2e endpoint override; a packaged build never reaches this. */
  endpoint?: string;
  http?: QuotaHttp;
};

type ServedQuestion = {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reasonOf(json: unknown): string | undefined {
  if (!isRecord(json) || !isRecord(json.error) || !Array.isArray(json.error.details))
    return undefined;
  for (const detail of json.error.details)
    if (isRecord(detail) && typeof detail.reason === "string") return detail.reason;
  return undefined;
}

function usageOf(json: unknown): FmUsage | undefined {
  if (!isRecord(json) || !isRecord(json.usage)) return undefined;
  const tokens = json.usage.total_input_tokens;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return undefined;
  return {
    input: tokens,
    cost: (tokens * GEMINI_INPUT_PRICE_PER_MTOK) / 1_000_000,
    costSource: "listed-prices",
  };
}

export class GeminiDecisionModel implements DecisionModel {
  readonly native = true;
  private readonly http: QuotaHttp;

  constructor(private readonly options: GeminiDecisionModelOptions) {
    this.http = options.http ?? createQuotaHttp();
  }

  get id(): string {
    return this.options.row.id;
  }

  async decide(
    _caller: DecisionCaller,
    state: DecisionState,
    questions: Record<string, DecisionQuestion>,
    signal: AbortSignal,
  ): Promise<DecisionRun> {
    const { row } = this.options;
    const source = `${row.id}/${row.model}`;
    const served: Record<string, ServedQuestion> = Object.fromEntries(
      Object.entries(questions).map(([id, question]) => [
        id,
        {
          type: "choice" as const,
          instructions: question.instructions,
          criteria: Object.fromEntries(
            Object.entries(question.criteria).filter(([option]) => option !== question.abstain),
          ),
        },
      ]),
    );
    const versions = Object.fromEntries(
      Object.entries(questions).map(([id, question]) => [
        id,
        questionVersion(question, JSON.stringify(served[id] ?? {})),
      ]),
    );
    const fail = (reason: string): DecisionRun => ({
      answers: Object.fromEntries(
        Object.entries(questions).map(([id, question]) => [
          id,
          failedAnswer(question, reason, versions[id] ?? question.version, source),
        ]),
      ),
      usage: [],
    });

    const key = this.options.key();
    if (!key) return fail("no-key");
    if (signal.aborted) return fail("aborted");
    if (Object.values(questions).some((question) => question.type !== "choice"))
      return fail("unsupported-question");
    if (Object.values(served).some((q) => Object.keys(q.criteria).length > MAX_OPTIONS))
      return fail("too-many-options");
    const ids = Object.keys(questions);
    if (
      ids.length === 0 ||
      ids.some((id) => !QUESTION_ID.test(id)) ||
      Object.values(served).some((q) =>
        Object.keys(q.criteria).some(
          (option) => option.length < 1 || option.length > MAX_OPTION_CHARS,
        ),
      )
    )
      return fail("invalid-question");

    const facts = Object.fromEntries(
      Object.entries(state.facts).filter(([, value]) => value !== null && value !== ""),
    );
    const bound = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    let response: Awaited<ReturnType<QuotaHttp>>;
    try {
      response = await this.http(this.options.endpoint ?? row.endpoint, {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: new TextEncoder().encode(
          JSON.stringify({ model: row.model, input: JSON.stringify(facts), questions: served }),
        ),
        signal: bound,
      });
    } catch (error) {
      if (bound.aborted)
        return fail(
          signal.aborted && signal.reason?.name !== "TimeoutError" ? "aborted" : "timeout",
        );
      return fail(error instanceof QuotaTransportError ? error.failure : "network");
    }
    if (bound.aborted)
      return fail(signal.aborted && signal.reason?.name !== "TimeoutError" ? "aborted" : "timeout");

    const { status, json } = response;
    // Only an authentication failure condemns the key: a 403 (project not yet
    // verified, billing needed) and a 402 are passing states of the account.
    if (status === 401 || reasonOf(json) === "API_KEY_INVALID") return fail("key-rejected");
    if (isRateLimited(status)) return fail("rate-limited");
    if (status === 400) return fail("rejected");
    if (!isSuccess(status)) return fail(`http-${status}`);

    const usage = usageOf(json);
    const burned = usage ? [{ model: { provider: "google", id: row.model }, usage }] : [];
    const replied = isRecord(json) && isRecord(json.answers) ? json.answers : undefined;
    if (!replied) return { ...fail("schema"), usage: burned };

    const answers: Record<string, DecisionAnswer> = {};
    for (const [id, question] of Object.entries(questions)) {
      const version = versions[id] ?? question.version;
      const answer = replied[id];
      if (
        !isRecord(answer) ||
        answer.type !== "choice" ||
        typeof answer.choice !== "string" ||
        !Object.hasOwn(served[id]?.criteria ?? {}, answer.choice) ||
        typeof answer.confidence !== "number" ||
        !Number.isFinite(answer.confidence) ||
        answer.confidence < 0 ||
        answer.confidence > 1
      ) {
        answers[id] = failedAnswer(question, "schema", version, source);
        continue;
      }
      const detail = `p=${answer.confidence.toFixed(2)}`;
      answers[id] =
        answer.confidence < row.abstainBelow
          ? {
              value: abstentionOf(question),
              outcome: "abstained",
              source,
              version,
              // i18n-exempt: ledger detail for investigators, never shown
              detail: `${detail} below ${row.abstainBelow}`,
            }
          : { value: answer.choice, outcome: "answered", source, version, detail };
    }
    return { answers, usage: burned };
  }
}

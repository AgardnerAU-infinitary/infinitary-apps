# A status report leaves its review's findings in place

After a findings verdict the host returned the builder's next report to the reviewer as its answer, whatever the report said.
A builder that only reported a follow-up it had filed sent its reviewer round for another verdict at the same head and evidence, which the reviewer could not give without repeating, dropping or escalating findings that had not changed.
That return also used up the one a real answer at that version has.

What the host now does (`Reviews.returnToReview`, `Reviews.answerReturn`):

- A builder's report that passes `leaves_findings` returns to its reviewer only when it brings a new commit, evidence or validation state, or follows an answer of the captain's.
- Otherwise the verdict and its routed fixes stand, and the report does not count as the verdict's one returned answer.
- A report without the field returns as before, so an answer or dispute is never held back by default.
- Several `report` calls in one turn are one report, which holds the field only when each call passed it; a builder whose earlier call did not is told so in the later call's receipt.

The Firstmate's prompt and tools are unchanged; its fixed context does not grow.
Its `report` wake gains one line, `standing`: the builder says the report answers none of that verdict's findings, so the first mate steers the reviewer with it only when it carries an answer or dispute after all, as one marked by mistake does, and otherwise asks for no other verdict.

A builder reads the field on its `report` tool, about 50 tokens, and when to pass it in `REVIEW_HANDOFF_NEXT.fix`.
A reviewer reads in `REVIEW_HANDOFF_NEXT.reread` that a report answering none of its findings needs no new review record, for one that reaches it without the field.

Served sentences changed:

- `REVIEW_HANDOFF_NEXT.fix`, added: "A report that answers none of these findings, such as a follow-up you filed or a status you were asked for, passes leaves_findings: with no new commit, evidence or validation state and no new answer of the captain's it returns to no reviewer, and these findings stay yours to fix or answer."
  It follows the sentence on the captain's merge click, whose "it" stays the builder's answer.
  The sentence on that answer now opens "An answer to these findings with no new commit" where it said "A report with no new commit", and "a fix or answer without a check-back still returns" replaces "a report without a check-back still returns".
- `REVIEW_HANDOFF_NEXT.reread`: a new commit, evidence, validation state or answer of the captain's always takes a typed review; at an unchanged version only a report that answers the findings takes one, and "A report that answers none of them, such as a follow-up filed or a status, takes none: your verdict and the fixes already sent stand, so record no review and say that in one line."
  It said every unchanged report is the builder's answer.
- The reviewer's brief: "When the host returns a builder's report to you, the handoff beside it says whether it takes a verdict, at the same version too. A message that brings you the builder's answer to or dispute of a finding, which the first mate passes on when the host returned none, takes one too. Any other message with no changed head, evidence revision or validation state needs none: never restate one."
  It said a message with nothing changed takes no verdict and a report returned at the same version always takes one; the handoff now owns that rule, a new answer of the captain's included.
- The first mate's `returned` and `due` lines say the reviewer "records any verdict it calls for" where they said it records a verdict.

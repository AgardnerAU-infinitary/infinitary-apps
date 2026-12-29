# A status report leaves its review's findings in place

After a findings verdict the host returned the builder's next report to the reviewer as its answer, whatever the report said.
A builder that only reported a follow-up it had filed sent its reviewer round for another verdict at the same head and evidence, which the reviewer could not give without repeating, dropping or escalating findings that had not changed.
That return also used up the one a real answer at that version has.

What the host now does (`Reviews.returnToReview`, `Reviews.answerReturn`):

- A builder's report that passes `leaves_findings` returns to its reviewer only when it brings a new commit, evidence or validation state, or follows an answer of the captain's.
- Otherwise the verdict and its routed fixes stand, and the verdict's one return at that version still waits for the builder's answer.
- A report without the field returns as before, so an answer or dispute is never held back by default.

The Firstmate's prompt and tools are unchanged; its fixed context does not grow.
Its `report` wake gains one line, `standing`: the report answers none of that verdict's findings, so the first mate neither steers the reviewer with it nor asks for another verdict.

A builder reads the field on its `report` tool, about 50 tokens, and when to pass it in `REVIEW_HANDOFF_NEXT.fix`.
A reviewer reads in `REVIEW_HANDOFF_NEXT.reread` that a report answering none of its findings needs no new review record, for one that reaches it without the field.

Served sentences added, none removed or altered:

- `REVIEW_HANDOFF_NEXT.fix`: "A report that answers none of these findings, such as a follow-up you filed or a status you were asked for, passes leaves_findings: with no new commit or evidence it returns to no reviewer, and these findings stay yours to fix or answer."
- `REVIEW_HANDOFF_NEXT.reread`: "When it answers none of them, such as a follow-up filed or a status, your verdict and the fixes already sent stand: record no review, and report that in one line."

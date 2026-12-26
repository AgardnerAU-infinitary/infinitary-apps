# The repository an opened change's branch is in

A saved review that says the task's `open_change` opened its pull request (`MergeReview.opened`) also keeps the address of the repository the branch is in (`MergeReview.openedFrom`,
optional),
the contribution's fork where it came from one.
`ChangePublication.selectOpened` writes it, and a later review of the same pull request keeps it (`ChangeContext.select`).
A review saved before it has none, so a computer that runs work pushes nothing to that branch until `open_change` answers for it again; nothing rewrites the saved reviews.
An older build reads the field as an unknown key and keeps reading the review as before.

# The budgets of the registry's tests

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/registry-gone.integration.test.ts` | real git: a repository, a force push and three clones | 30 s |
| `tests/registry-pipeline.integration.test.ts` | the app's own listing check, which compiles a sample panel, in most cases | 30 s |

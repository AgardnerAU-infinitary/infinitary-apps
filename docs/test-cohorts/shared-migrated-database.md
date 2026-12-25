# The migrated test database

A test that needs the app's database, and does not test the migrations, opens it with `freshDatabase()` (`tests/helpers/database.ts`).
The first file of a run that loads that helper migrates one image while it loads, outside any case's time limit.
Every later file reads that image, so no case spends its limit running the migrations again.
`tests/helpers/vitestGlobalSetup.ts` names the run's file for the image and removes it.
Watch mode shares none, since an edited migration would leave it stale.

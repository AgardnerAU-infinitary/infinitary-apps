import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * When a person moved a project to Inactive
 * (docs/saved-data/inactive-projects.md), null for every project in the
 * project row, which every existing row reads as. `ProjectStore` is the only
 * writer. Dropping the column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "projects", "inactive_at", "INTEGER");

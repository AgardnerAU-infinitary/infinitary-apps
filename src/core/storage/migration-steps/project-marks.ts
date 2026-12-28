import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * A project's mark (docs/saved-data/project-marks.md): the color behind its
 * letters in task keys, the emoji beside them and the emoji's side, each null
 * on every existing row, which reads as no mark. `ProjectStore.setMark` is
 * the only writer. Dropping the three columns reverses it.
 */
export const migration: Migration = (db) => {
  addColumn(db, "projects", "mark_color", "TEXT");
  addColumn(db, "projects", "mark_emoji", "TEXT");
  addColumn(db, "projects", "mark_side", "TEXT");
};

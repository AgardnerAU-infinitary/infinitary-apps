import { z } from "zod";
import { slotSchema } from "./modelSlots";

/**
 * A switch of a started task to another model, asked while its crewmate's
 * turn runs (docs/task-record.md, "Switching a started task to another
 * model"): saved on the record so it survives a quit, and run once at the
 * end of that turn, or when the task next opens after a restart, before an
 * interrupted turn goes on. A new ask replaces it; Keep ends it. Written
 * only by the host.
 *
 * `model` is a named model (`provider/id` or a bare id), `level` the
 * Difficulty level whose app pick it takes; with neither it is the app's
 * pick with the provider it runs on left out (the sign-in card's Move).
 * `to` and `running` are the models as they stood when it was asked, by
 * `provider/id`, for the words that show it; the switch itself routes again
 * when it runs. `to` is absent only for an ask that met a turn begun while
 * it was being planned. `from`, `offered` and `keepCrashHold` carry the ask's own
 * conditions, as `MoveAsk` names them.
 */
export const modelSwitchSchema = z.object({
  at: z.number(),
  by: z.enum(["captain", "firstmate"]),
  model: z.string().min(1).optional(),
  level: slotSchema.optional(),
  to: z.string().min(1).optional(),
  running: z.string().min(1).optional(),
  from: z.string().min(1).optional(),
  offered: z.string().min(1).optional(),
  keepCrashHold: z.literal(true).optional(),
});
export type ModelSwitch = z.infer<typeof modelSwitchSchema>;

/**
 * A waiting switch as the record shows it, by the models' Settings names:
 * `waiting` until the turn ends, `switching` while the switch itself runs.
 * `to` is absent while no model is named yet: a level or the sign-in card's
 * Move before its switch has picked one.
 */
export const modelSwitchViewSchema = z.object({
  to: z.string().optional(),
  running: z.string(),
  state: z.enum(["waiting", "switching"]),
});
export type ModelSwitchView = z.infer<typeof modelSwitchViewSchema>;

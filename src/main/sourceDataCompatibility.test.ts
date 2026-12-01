import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWLEDGE_DB_FILE } from "@core/storage/knowledgeStore";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { checkSourceData } from "./sourceDataCompatibility";

vi.mock("./savedDataRefusal", () => ({ showSavedDataRefusal: vi.fn() }));

it("lets the source home start with unreadable knowledge, as the captain chose", async () => {
  const data = scratchDir("source-home-unreadable-");
  const dir = join(data, "knowledge");
  mkdirSync(dir);
  const file = join(dir, KNOWLEDGE_DB_FILE);
  writeFileSync(file, "SQLite format 3\0 cut short");
  const before = readFileSync(file);
  const end = vi.fn();
  const accepted = await checkSourceData(data, {
    windowless: true,
    hidden: true,
    reset: async () => {
      throw new Error("Unexpected reset");
    },
    end,
  });
  expect(accepted).toBe(true);
  expect(end).not.toHaveBeenCalled();
  expect(readFileSync(file)).toEqual(before);
});

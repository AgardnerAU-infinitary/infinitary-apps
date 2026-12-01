import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  KNOWLEDGE_DB_FILE,
  KNOWLEDGE_SCHEMA_VERSION,
  KnowledgeStore,
} from "@core/storage/knowledgeStore";
import {
  SAVED_DATA_REFUSAL_MESSAGE,
  SAVED_DATA_REFUSAL_TITLE,
} from "@core/storage/savedDataCompatibility";
import Database from "better-sqlite3";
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

it("refuses the source home for newer knowledge, as the source-home plan requires", async () => {
  const data = scratchDir("source-home-newer-");
  const dir = join(data, "knowledge");
  mkdirSync(dir);
  KnowledgeStore.open(dir).close();
  const file = join(dir, KNOWLEDGE_DB_FILE);
  const db = new Database(file);
  db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(
    KNOWLEDGE_SCHEMA_VERSION + 1,
  );
  db.close();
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
  expect(accepted).toBe(false);
  expect(end).toHaveBeenCalledOnce();
  expect(end).toHaveBeenCalledWith(78, [
    `${SAVED_DATA_REFUSAL_TITLE}.`,
    SAVED_DATA_REFUSAL_MESSAGE,
  ]);
  expect(readFileSync(file)).toEqual(before);
});

import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  assertKnowledgeCompatible,
  KNOWLEDGE_DB_FILE,
  KNOWLEDGE_SCHEMA_VERSION,
  KnowledgeStore,
  KnowledgeUnavailableError,
} from "./knowledgeStore";

it("refuses newer knowledge without changing the database or its WAL, as the source-home plan requires", () => {
  const dir = join(scratchDir("source-knowledge-"), "knowledge");
  mkdirSync(dir);
  KnowledgeStore.open(dir).close();
  const path = join(dir, KNOWLEDGE_DB_FILE);
  const db = new Database(path);
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("wal_autocheckpoint = 0");
    db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(
      KNOWLEDGE_SCHEMA_VERSION + 1,
    );
    const copyDir = join(scratchDir("source-knowledge-unclean-"), "knowledge");
    mkdirSync(copyDir);
    const copied = join(copyDir, KNOWLEDGE_DB_FILE);
    copyFileSync(path, copied);
    copyFileSync(`${path}-wal`, `${copied}-wal`);
    db.close();
    const before = readFileSync(copied);
    const walBefore = readFileSync(`${copied}-wal`);
    let refusal: unknown;
    try {
      assertKnowledgeCompatible(copyDir);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(KnowledgeUnavailableError);
    expect(refusal).toMatchObject({ reason: "newer" });
    expect(readFileSync(copied)).toEqual(before);
    expect(readFileSync(`${copied}-wal`)).toEqual(walBefore);
  } finally {
    if (db.open) db.close();
  }
});

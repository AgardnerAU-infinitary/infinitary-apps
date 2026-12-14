import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

/**
 * A spelling dictionary in Chromium's binary Hunspell format (`.bdic`), the one Chromium reads
 * from a window's `Dictionaries` folder on Windows and Linux, written from a list of words with
 * no affixes, as Chromium's own dictionary converter writes it (`third_party/hunspell/google/`
 * `bdict.h` and `bdict_writer.cc`). `rules` are the `.aff` file's other lines, such as `TRY`,
 * which names the letters Hunspell tries in place of each letter when it suggests a word.
 */
export function writeHunspellDictionary(path: string, words: string[], rules: string[]): void {
  const sorted = [...new Set(words)].map((word) => Buffer.from(word, "utf8")).sort(Buffer.compare);
  const root: TrieNode = { addition: 0, children: [], rest: Buffer.alloc(0), storage: "leaf" };
  buildTrie(sorted, 0, sorted.length, 0, root);
  storageSize(root);
  const aff = affSection(HEADER_SIZE, rules);
  const dic: number[] = [];
  serialize(root, dic);
  const data = Buffer.concat([aff, Buffer.from(dic)]);
  const header = Buffer.alloc(HEADER_SIZE);
  header.write("BDic", 0, "latin1");
  header.writeUInt16LE(2, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt32LE(HEADER_SIZE, 8);
  header.writeUInt32LE(HEADER_SIZE + aff.length, 12);
  createHash("md5").update(data).digest().copy(header, 16);
  writeFileSync(path, Buffer.concat([header, data]));
}

/** The signature, two versions, two offsets and the MD5 digest of what follows. */
const HEADER_SIZE = 32;

type TrieNode = {
  /** The letter this node adds to its parent's, or 0 for a word that ends there. */
  addition: number;
  children: TrieNode[];
  /** The letters a leaf adds after its own, where no other word shares them. */
  rest: Buffer;
  storage: "leaf" | "list8" | "list16" | "lookup16";
};

/** The affix section: no affix groups, rules or replacements, then `rules` as its other lines. */
function affSection(offset: number, rules: string[]): Buffer {
  const header = Buffer.alloc(16);
  const parts: Buffer[] = [header, Buffer.from("\n\n")];
  const at = () => offset + parts.reduce((sum, part) => sum + part.length, 0);
  const groups = at();
  parts.push(Buffer.from("AF 0\0\0"));
  const affixes = at();
  parts.push(Buffer.from("\0"));
  const replacements = at();
  parts.push(Buffer.from("\0"));
  const other = at();
  parts.push(Buffer.from(`${rules.map((rule) => `${rule}\0`).join("")}\0`));
  [groups, affixes, replacements, other].forEach((value, index) => {
    header.writeUInt32LE(value, index * 4);
  });
  return Buffer.concat(parts);
}

/** The letter at `n`, or 0 just past the word's end, as a C string reads it. */
function letterAt(word: Buffer | undefined, n: number): number | undefined {
  if (!word) return undefined;
  return n < word.length ? word[n] : n === word.length ? 0 : undefined;
}

function buildTrie(words: Buffer[], begin: number, end: number, depth: number, node: TrieNode) {
  const first = words[begin];
  if (!first) throw new Error("a dictionary needs a word");
  if (first.length < depth) {
    node.addition = 0;
    return begin + 1;
  }
  let matches = end - begin;
  if (depth > 0) {
    node.addition = first[depth - 1] ?? 0;
    matches = 0;
    while (begin + matches < end && letterAt(words[begin + matches], depth - 1) === node.addition)
      matches++;
  }
  if (matches === 1) {
    node.rest = first.subarray(depth);
    return begin + 1;
  }
  let at = begin;
  while (at < begin + matches) {
    const child: TrieNode = { addition: 0, children: [], rest: Buffer.alloc(0), storage: "leaf" };
    at = buildTrie(words, at, begin + matches, depth + 1, child);
    node.children.push(child);
  }
  return begin + matches;
}

/** The first letter a lookup node's table holds, its size, and whether it has a 0th entry. */
function lookupTable(node: TrieNode) {
  const zeroth = node.children[0]?.addition === 0;
  const lettered = node.children.slice(zeroth ? 1 : 0);
  const first = lettered[0]?.addition ?? 0;
  const size = lettered.length > 0 ? (lettered.at(-1)?.addition ?? 0) - first + 1 : 0;
  return { zeroth, first, size };
}

function storageSize(node: TrieNode): number {
  if (node.children.length === 0) {
    node.storage = "leaf";
    return node.rest.length > 0 ? 3 + node.rest.length : 2;
  }
  const children = node.children.reduce((sum, child) => sum + storageSize(child), 0);
  if (node.children.length < 16 && children <= 0xff) {
    node.storage = "list8";
    return 1 + node.children.length * 2 + children;
  }
  if (node.children.length < 16 && children <= 0xffff) {
    node.storage = "list16";
    return 1 + node.children.length * 3 + children;
  }
  const { zeroth, size } = lookupTable(node);
  const total = 3 + (zeroth ? 2 : 0) + size * 2 + children;
  if (total >= 0xffff) throw new Error("dictionary too large for 16-bit lookup tables");
  node.storage = "lookup16";
  return total;
}

function serialize(node: TrieNode, out: number[]): void {
  if (node.storage === "leaf") {
    // Affix group 0, none; bit 0x40 says letters follow, ended by a NUL.
    out.push(node.rest.length > 0 ? 0x40 : 0, 0);
    if (node.rest.length > 0) out.push(...node.rest, 0);
    return;
  }
  if (node.storage === "list8" || node.storage === "list16") {
    const wide = node.storage === "list16";
    out.push(0xe0 | (wide ? 0x10 : 0) | node.children.length);
    const table = out.length;
    const entry = wide ? 3 : 2;
    out.push(...new Array(node.children.length * entry).fill(0));
    const start = out.length;
    node.children.forEach((child, index) => {
      const offset = out.length - start;
      out[table + index * entry] = child.addition;
      out[table + index * entry + 1] = offset & 0xff;
      if (wide) out[table + index * entry + 2] = offset >> 8;
      serialize(child, out);
    });
    return;
  }
  const { zeroth, first, size } = lookupTable(node);
  const begin = out.length;
  out.push(0xc0 | (zeroth ? 0x01 : 0), first, size);
  const zerothAt = out.length;
  if (zeroth) out.push(0, 0);
  const table = out.length;
  out.push(...new Array(size * 2).fill(0));
  node.children.forEach((child, index) => {
    const slot = index === 0 && zeroth ? zerothAt : table + (child.addition - first) * 2;
    const offset = out.length - begin;
    out[slot] = offset & 0xff;
    out[slot + 1] = offset >> 8;
    serialize(child, out);
  });
}

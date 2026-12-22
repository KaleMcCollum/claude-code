/**
 * Word-by-word difference between two plain texts, for "What will change"
 * on a proposal and for version history. It compares the plain-text copies
 * of official text, the same way on both screens.
 */

import { type RichDoc, type RichNode, docToText, docToTextWithPictures, pictureIds, sameDoc } from "./richtext";

/**
 * One part of a comparison. `picture` (only from `compareDocs`): the part
 * is a picture inside the text, named by its document's id; its `text` is
 * then empty. A picture that stayed is `same`, one that was put in is
 * `added`, one that was taken out is `removed`.
 */
export type DiffPart = { kind: "same" | "added" | "removed"; text: string; picture?: string };

/**
 * The limit on comparing word by word. Despite its name it counts PIECES: a
 * piece is a word or the gap between two words, so a text of 1,250 words is
 * about 2,500 pieces. It is applied to what is left of the two texts once
 * their unchanged start and unchanged end have been dropped:
 *
 *  - when what is left has at most this many pieces on each side, it is
 *    always compared, however different the two sides are;
 *  - when more is left (a long text changed near its start and near its
 *    end), it is still compared as long as the pieces removed plus the
 *    pieces added come to at most this many;
 *  - otherwise `diffWords` answers null and the screen shows both texts in
 *    full.
 *
 * So a long text with a few changed sentences is always compared, wherever
 * the changes are. The number is what keeps one comparison to about 13 MB of
 * working memory (see `byTable` and `byFewestChanges`); `tests/diff.test.ts`
 * pins both the limit and the memory.
 */
export const MAX_DIFF_WORDS = 2500;

/** Words and the spaces between them, so the text can be put back together exactly. */
function tokens(text: string): string[] {
  return text.match(/\s+|[^\s]+/g) ?? [];
}

/** Which pieces of each side stayed: 1 = stayed, 0 = removed (from `a`) or added (in `b`). */
type Kept = { a: Uint8Array; b: Uint8Array };

/**
 * Compare two lists of pieces with a table of every pair (longest common
 * subsequence, filled from the end so it can be read forwards). The table
 * takes two bytes per pair: 12.5 MB at 2,500 pieces a side.
 */
function byTable(a: string[], b: string[]): Kept {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const kept: Kept = { a: new Uint8Array(a.length), b: new Uint8Array(b.length) };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      kept.a[i] = 1;
      kept.b[j] = 1;
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return kept;
}

/**
 * Compare two lists of pieces that may be long but differ in few places
 * (Myers' method). It asks "can `a` be turned into `b` with 0 removals and
 * additions? with 1? with 2?" and so on, remembering for each number how far
 * it got, so the work and the memory grow with the number of differences,
 * not with the length of the texts. Gives up (null) beyond `limit`
 * differences. What it remembers is four bytes for every two numbers up to
 * the number of differences, squared and halved: 12.5 MB at 2,500.
 */
function byFewestChanges(a: string[], b: string[], limit: number): Kept | null {
  const n = a.length;
  const m = b.length;
  const most = Math.min(limit, n + m);
  const middle = most + 1;
  // furthest[middle + k]: how many pieces of `a` are dealt with by the best
  // attempt so far that has dealt with k more pieces of `a` than of `b`.
  const furthest = new Int32Array(2 * most + 3);
  // history[d]: `furthest` as it stood with d differences (every other k).
  const history: Int32Array[] = [];
  let differences = -1;
  for (let d = 0; d <= most && differences < 0; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      const addedHere = k === -d || (k !== d && furthest[middle + k - 1] < furthest[middle + k + 1]);
      let x = addedHere ? furthest[middle + k + 1] : furthest[middle + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      furthest[middle + k] = x;
      if (x === n && y === m) {
        differences = d;
        break;
      }
    }
    const snapshot = new Int32Array(d + 1);
    for (let k = -d; k <= d; k += 2) snapshot[(k + d) / 2] = furthest[middle + k];
    history.push(snapshot);
  }
  if (differences < 0) return null;

  // Walk back from the end, one difference at a time, marking what stayed.
  const kept: Kept = { a: new Uint8Array(n), b: new Uint8Array(m) };
  let x = n;
  let y = m;
  for (let d = differences; d > 0; d -= 1) {
    const earlier = history[d - 1];
    const at = (k: number) => earlier[(k + d - 1) / 2];
    const k = x - y;
    const addedHere = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const fromK = addedHere ? k + 1 : k - 1;
    const fromX = at(fromK);
    const afterTheDifference = addedHere ? fromX : fromX + 1;
    while (x > afterTheDifference) {
      x -= 1;
      y -= 1;
      kept.a[x] = 1;
      kept.b[y] = 1;
    }
    x = fromX;
    y = fromX - fromK;
  }
  while (x > 0) {
    x -= 1;
    y -= 1;
    kept.a[x] = 1;
    kept.b[y] = 1;
  }
  return kept;
}

/**
 * White space that stays on one line: spaces, with no line break in it (a
 * new line, the next paragraph, list item or table row) and no tab (the
 * next table cell, in the plain-text copy of official text).
 */
const SPACES_ON_ONE_LINE = /^[^\S\t\n\v\f\r\u2028\u2029]+$/;

/**
 * Make a reworded sentence read as one change. Comparing piece by piece
 * matches the single spaces of two quite different sentences, so the result
 * takes turns: an old word crossed out, a new word, a space, the next old
 * word. Here, wherever nothing but unchanged spaces on one line lies
 * between two changes, they become one: everything removed, then
 * everything added. The spaces in between go into both, so each text can
 * still be put back together exactly from the parts.
 *
 * Never across a line break or a tab: a change at the end of one paragraph,
 * list item or table cell stays apart from one at the start of the next.
 * And only where words were both removed and added: additions alone (or
 * removals alone) are left as they are, because joining them would mark a
 * space that did not change as removed (or added).
 */
function joinRewording(parts: DiffPart[]): DiffPart[] {
  const joined: DiffPart[] = [];
  let i = 0;
  while (i < parts.length) {
    // A run of changes with nothing but spaces on one line between them.
    let end = i;
    while (
      end < parts.length &&
      (parts[end].kind !== "same" ||
        (end > i && end + 1 < parts.length && parts[end + 1].kind !== "same" && SPACES_ON_ONE_LINE.test(parts[end].text)))
    ) {
      end += 1;
    }
    const run = parts.slice(i, end);
    const gaps = run.filter((part) => part.kind === "same").length;
    if (gaps > 0 && run.some((part) => part.kind === "removed") && run.some((part) => part.kind === "added")) {
      const text = (side: "removed" | "added") =>
        run
          .filter((part) => part.kind === side || part.kind === "same")
          .map((part) => part.text)
          .join("");
      joined.push({ kind: "removed", text: text("removed") }, { kind: "added", text: text("added") });
    } else {
      joined.push(...run);
    }
    i = end;
    // The unchanged part that ended the run (or stood where one would start).
    if (i < parts.length) joined.push(parts[i++]);
  }
  return joined;
}

/**
 * The parts that stayed, were removed, and were added, in reading order,
 * as screens show them. Where words were replaced, what was removed comes
 * before what was added, and a run of replaced words with only spaces
 * between them is one change (`joinRewording`). Returns null when the two
 * texts differ too much to compare word by word (see `MAX_DIFF_WORDS`); the
 * screen then shows both texts in full instead.
 */
export function diffWords(before: string, after: string): DiffPart[] | null {
  const parts = diffPieces(before, after);
  return parts && joinRewording(parts);
}

/**
 * The comparison itself, before neighbouring changes are joined: every
 * unchanged piece is its own part, a lone space between two changed words
 * included. Screens use `diffWords`. This one is exported for the tests
 * that count how few changes each of the two methods finds.
 */
export function diffPieces(before: string, after: string): DiffPart[] | null {
  const a = tokens(before);
  const b = tokens(after);

  // The unchanged start and the unchanged end need no comparing.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const leftA = a.slice(start, endA);
  const leftB = b.slice(start, endB);
  const kept =
    leftA.length <= MAX_DIFF_WORDS && leftB.length <= MAX_DIFF_WORDS
      ? byTable(leftA, leftB)
      : byFewestChanges(leftA, leftB, MAX_DIFF_WORDS);
  if (!kept) return null;

  const parts: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], pieces: string[]) => {
    if (pieces.length === 0) return;
    const text = pieces.join("");
    const last = parts.at(-1);
    if (last && last.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  push("same", a.slice(0, start));
  // Between two stretches that stayed: everything removed, then everything added.
  let i = 0;
  let j = 0;
  while (i < leftA.length || j < leftB.length) {
    const removed: string[] = [];
    const added: string[] = [];
    const same: string[] = [];
    while (i < leftA.length && kept.a[i] === 0) removed.push(leftA[i++]);
    while (j < leftB.length && kept.b[j] === 0) added.push(leftB[j++]);
    // What stayed is the same on both sides, piece for piece.
    while (i < leftA.length && j < leftB.length && kept.a[i] === 1 && kept.b[j] === 1) {
      same.push(leftA[i]);
      i += 1;
      j += 1;
    }
    push("removed", removed);
    push("added", added);
    push("same", same);
  }
  push("same", a.slice(endA));
  return parts;
}

/** How two versions of official text differ, for the screen to describe. */
export type DocComparison =
  /** Nothing differs. */
  | { kind: "same" }
  /**
   * The words are the same, in the same order. What differs is formatting
   * or layout (bold, a table, a list, a paragraph split in two, the spaces
   * and line breaks between words), and possibly one of two things that are
   * more than layout:
   *  - `links`: a link's address was added, removed or changed, or a link
   *    now covers different words;
   *  - `checks`: a checkbox was ticked or unticked (the lines that are
   *    ticked are not the same lines as before).
   * Both false: only formatting or layout changed.
   */
  | { kind: "formatting"; links: boolean; checks: boolean }
  /**
   * Words were added, removed or changed, or a picture was (a picture is
   * content, not layout). When only pictures changed the answer is still
   * this kind, with every part that has words `same`.
   */
  | { kind: "words"; parts: DiffPart[] }
  /** Too different to compare word by word: show both texts in full instead. */
  | { kind: "tooLong" };

/** The words alone, without the spaces and line breaks between them. */
function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function sameList(a: (string | number | null)[], b: (string | number | null)[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * What in a document is more than layout while not being a word: which
 * letters carry a link (and where it leads), and which checkboxes are
 * ticked. Places are counted in letters, leaving out spaces, so two
 * documents with the same words can be compared place by place however
 * their paragraphs, lists and tables are laid out.
 */
function beyondLayout(doc: RichDoc): { links: (string | number | null)[]; ticked: number[] } {
  // Runs of letters with the same link address: [address or null, letters], ...
  const links: (string | number | null)[] = [];
  const ticked: number[] = [];
  let letters = 0;
  const walk = (node: RichNode) => {
    if (typeof node.text === "string") {
      const count = node.text.replace(/\s+/g, "").length;
      if (count === 0) return;
      const link = node.marks?.find((mark) => mark.type === "link");
      const href = typeof link?.attrs?.href === "string" ? link.attrs.href : null;
      if (links.length > 0 && links[links.length - 2] === href) {
        links[links.length - 1] = (links[links.length - 1] as number) + count;
      } else {
        links.push(href, count);
      }
      letters += count;
      return;
    }
    if (node.type === "taskItem" && node.attrs?.checked === true) ticked.push(letters);
    for (const child of node.content ?? []) walk(child);
  };
  for (const node of doc.content) walk(node);
  return { links, ticked };
}

/**
 * A character that occurs in neither text, to stand around a picture's id
 * while two texts are compared: the first free one of the characters set
 * aside for private use (U+E000 onwards), which no keyboard types.
 */
function freeMarker(...texts: string[]): string {
  for (let code = 0xe000; code <= 0xf8ff; code += 1) {
    const marker = String.fromCodePoint(code);
    if (texts.every((text) => !text.includes(marker))) return marker;
  }
  // (Six thousand different private-use characters in one text: compare without pictures.)
  return "";
}

/**
 * Cut the parts of a comparison at the pictures standing in them
 * (`marker`, the document's id, `marker`): each picture becomes a part of
 * its own with no text. The two texts can still be put back together
 * exactly: the parts' `text` joined, with each picture part written as
 * marker + id + marker.
 */
function splitAtPictures(parts: DiffPart[], marker: string): DiffPart[] {
  const picture = new RegExp(`${marker}([0-9a-f-]{36})${marker}`, "g");
  const split: DiffPart[] = [];
  for (const part of parts) {
    let from = 0;
    for (const found of part.text.matchAll(picture)) {
      if (found.index > from) split.push({ kind: part.kind, text: part.text.slice(from, found.index) });
      split.push({ kind: part.kind, text: "", picture: found[1] });
      from = found.index + found[0].length;
    }
    if (from < part.text.length) split.push({ kind: part.kind, text: part.text.slice(from) });
  }
  return split;
}

/**
 * The parts as a screen draws them. A picture is drawn as a block on a
 * line of its own, so the line break the comparison text has after it (and
 * the one before it) must not be drawn a second time: there would be an
 * empty line around every picture. One line break is taken from the text
 * that follows a picture and one from the text that leads up to it; a part
 * that is nothing else is left out. Everything else is handed on as it is.
 */
export function partsForDrawing(parts: DiffPart[]): DiffPart[] {
  const drawn: DiffPart[] = [];
  parts.forEach((part, index) => {
    if (part.picture !== undefined) {
      drawn.push(part);
      return;
    }
    let text = part.text;
    if (parts[index - 1]?.picture !== undefined && text.startsWith("\n")) text = text.slice(1);
    if (parts[index + 1]?.picture !== undefined && text.endsWith("\n")) text = text.slice(0, -1);
    if (text !== "") drawn.push({ kind: part.kind, text });
  });
  return drawn;
}

/** Compare official text before and after a change. `before` is null when there was none. */
export function compareDocs(before: RichDoc | null, after: RichDoc): DocComparison {
  // A picture has no words, and yet one that was added, taken out or
  // swapped is a change of content. So for this comparison only, each
  // picture stands in the text as one made-up word on a line of its own.
  // Nothing of it is stored; without pictures the texts are `docToText`'s.
  const withPictures = (before ? pictureIds(before).length : 0) + pictureIds(after).length > 0;
  const marker = withPictures ? freeMarker(before ? docToText(before) : "", docToText(after)) : "";
  const textOf = (doc: RichDoc) =>
    marker ? docToTextWithPictures(doc, (id) => `${marker}${id}${marker}`) : docToText(doc);
  const beforeText = before ? textOf(before) : "";
  const afterText = textOf(after);
  // The same words (and pictures) in the same order: whatever else differs,
  // no word was added, removed or changed. (Spaces and line breaks between
  // words are layout: a paragraph split in two, a table laid out differently.)
  if (beforeText === afterText || sameList(wordsOf(beforeText), wordsOf(afterText))) {
    if (!before || sameDoc(before, after)) return { kind: "same" };
    const was = beyondLayout(before);
    const is = beyondLayout(after);
    return { kind: "formatting", links: !sameList(was.links, is.links), checks: !sameList(was.ticked, is.ticked) };
  }
  const parts = diffWords(beforeText, afterText);
  if (!parts) return { kind: "tooLong" };
  return { kind: "words", parts: marker ? splitAtPictures(parts, marker) : parts };
}

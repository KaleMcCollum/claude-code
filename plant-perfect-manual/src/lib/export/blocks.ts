import { PICTURE_TYPE, type RichDoc, type RichNode, pictureIdOf, safeHref } from "../richtext";

/**
 * A stored text as a list of neutral blocks: what the Word writer and the
 * PDF writer both draw from. There is one walker, this one, so the two
 * formats cannot come to disagree on what a text holds.
 *
 * The words are never touched: each text node's string is carried over as
 * it is stored, in order. The one exception is `exportText` below.
 */

/** A stretch of words with one look, or a line break the person typed inside a paragraph. */
export type Run =
  | { kind: "text"; text: string; bold: boolean; italic: boolean; underline: boolean; link: string | null }
  | { kind: "break" };

export type ListItem = { checked: boolean; blocks: Block[] };
export type Cell = { header: boolean; colspan: number; rowspan: number; blocks: Block[] };

export type Block =
  | { kind: "paragraph"; runs: Run[] }
  | { kind: "heading"; level: 1 | 2 | 3; runs: Run[] }
  | { kind: "list"; style: "bullet" | "ordered" | "task"; start: number; items: ListItem[] }
  | { kind: "table"; rows: Cell[][] }
  | { kind: "picture"; documentId: string };

/**
 * The control characters a Word file cannot hold at all and no screen
 * draws: U+0001 to U+0008, U+000B, U+000C, U+000E to U+001F, U+FFFE and
 * U+FFFF. The editor can store them (a paste can bring one), and a single
 * one makes a .docx that Word calls damaged. They are left out of both
 * formats. This is the one thing an export ever leaves out of a text; a
 * tab, a line break and every other character stay.
 */
const NOT_IN_A_FILE = /[\u0001-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function exportText(text: string): string {
  return text.replace(NOT_IN_A_FILE, "");
}

function isNode(value: unknown): value is RichNode {
  return typeof value === "object" && value !== null && typeof (value as RichNode).type === "string";
}

function toRun(node: RichNode): Run | null {
  if (node.type === "hardBreak") return { kind: "break" };
  if (node.type !== "text" || typeof node.text !== "string") return null;
  const text = exportText(node.text);
  if (text.length === 0) return null;
  const marks = Array.isArray(node.marks) ? node.marks : [];
  const has = (type: string) => marks.some((mark) => mark?.type === type);
  // Only a link the screen would draw as a link is one in the file.
  const link = safeHref(marks.find((mark) => mark?.type === "link")?.attrs?.href);
  return { kind: "text", text, bold: has("bold"), italic: has("italic"), underline: has("underline"), link };
}

function runsOf(node: RichNode): Run[] {
  return (Array.isArray(node.content) ? node.content : [])
    .filter(isNode)
    .map(toRun)
    .filter((run): run is Run => run !== null);
}

function span(value: unknown, max: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 1 ? Math.min(value, max) : 1;
}

const MAX_DEPTH = 45;

/** The blocks inside a container (the text itself, a list item, a table cell). */
function blocksOf(nodes: unknown, depth: number): Block[] {
  const blocks: Block[] = [];
  if (!Array.isArray(nodes) || depth > MAX_DEPTH) return blocks;
  // Words standing straight in a container (the editor never leaves any) are drawn as a line of their own.
  let loose: Run[] = [];
  const closeLoose = () => {
    if (loose.length > 0) blocks.push({ kind: "paragraph", runs: loose });
    loose = [];
  };
  for (const node of nodes) {
    if (!isNode(node)) continue;
    if (node.type === "text" || node.type === "hardBreak") {
      const run = toRun(node);
      if (run) loose.push(run);
      continue;
    }
    closeLoose();
    const block = toBlock(node, depth);
    if (block) blocks.push(block);
  }
  closeLoose();
  return blocks;
}

function toBlock(node: RichNode, depth: number): Block | null {
  switch (node.type) {
    case "paragraph":
      return { kind: "paragraph", runs: runsOf(node) };
    case "heading": {
      // (As on screen: anything that is not 1 or 3 is the middle size.)
      const level = node.attrs?.level === 3 ? 3 : node.attrs?.level === 1 ? 1 : 2;
      return { kind: "heading", level, runs: runsOf(node) };
    }
    case "bulletList":
    case "orderedList":
    case "taskList": {
      const style = node.type === "bulletList" ? "bullet" : node.type === "orderedList" ? "ordered" : "task";
      const start = typeof node.attrs?.start === "number" && Number.isInteger(node.attrs.start) ? node.attrs.start : 1;
      const items = (Array.isArray(node.content) ? node.content : [])
        .filter(isNode)
        .filter((item) => item.type === "listItem" || item.type === "taskItem")
        .map((item) => ({ checked: item.attrs?.checked === true, blocks: blocksOf(item.content, depth + 1) }));
      return { kind: "list", style, start, items };
    }
    case "table": {
      const rows = (Array.isArray(node.content) ? node.content : [])
        .filter(isNode)
        .filter((row) => row.type === "tableRow")
        .map((row) =>
          (Array.isArray(row.content) ? row.content : [])
            .filter(isNode)
            .filter((cell) => cell.type === "tableCell" || cell.type === "tableHeader")
            .map((cell) => ({
              header: cell.type === "tableHeader",
              colspan: span(cell.attrs?.colspan, 50),
              rowspan: span(cell.attrs?.rowspan, 200),
              blocks: blocksOf(cell.content, depth + 1),
            })),
        )
        .filter((row) => row.length > 0);
      return rows.length > 0 ? { kind: "table", rows } : null;
    }
    case PICTURE_TYPE: {
      const documentId = pictureIdOf(node);
      return documentId ? { kind: "picture", documentId } : null;
    }
    default:
      return null;
  }
}

/**
 * The blocks of a stored text. The empty line the editor leaves after a
 * table or a list (so the cursor has somewhere to go) is left out, exactly
 * as the screen leaves it out (`RichText`): nobody typed it.
 */
export function toBlocks(doc: RichDoc | null | undefined): Block[] {
  const nodes = Array.isArray(doc?.content) ? doc.content.filter(isNode) : [];
  let end = nodes.length;
  while (end > 0 && nodes[end - 1].type === "paragraph" && !nodes[end - 1].content?.length) end -= 1;
  return blocksOf(nodes.slice(0, end), 0);
}

/**
 * A table as a full grid: for each row, one entry per column, which is a
 * cell that starts there or `null` where a cell from the left or from
 * above reaches in. Spans that would reach outside the table are cut to
 * fit, and a row that is short gets empty cells, so both writers are
 * handed a table that is whole.
 */
export type GridCell = Cell | null;

export function tableGrid(rows: Cell[][]): { columns: number; grid: GridCell[][] } {
  const taken: boolean[][] = rows.map(() => []);
  const placed: { row: number; column: number; cell: Cell }[] = [];
  let columns = 0;
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of row) {
      while (taken[r][c]) c += 1;
      const rowspan = Math.min(cell.rowspan, rows.length - r);
      for (let dr = 0; dr < rowspan; dr += 1) {
        for (let dc = 0; dc < cell.colspan; dc += 1) taken[r + dr][c + dc] = true;
      }
      placed.push({ row: r, column: c, cell: { ...cell, rowspan } });
      c += cell.colspan;
      columns = Math.max(columns, c);
    }
  });
  const grid: GridCell[][] = rows.map((_, r) =>
    Array.from({ length: columns }, (_, c): GridCell => (taken[r][c] ? null : { header: false, colspan: 1, rowspan: 1, blocks: [] })),
  );
  for (const { row, column, cell } of placed) grid[row][column] = cell;
  return { columns, grid };
}

/** Every picture the blocks name, each once, in reading order. */
export function pictureIdsOf(blocks: Block[], into: string[] = []): string[] {
  for (const block of blocks) {
    if (block.kind === "picture" && !into.includes(block.documentId)) into.push(block.documentId);
    else if (block.kind === "list") for (const item of block.items) pictureIdsOf(item.blocks, into);
    else if (block.kind === "table") for (const row of block.rows) for (const cell of row) pictureIdsOf(cell.blocks, into);
  }
  return into;
}

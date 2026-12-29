import { type RichDoc, type RichNode, sanitizeDoc } from "../richtext";
import type { Block, BlockKind } from "./shapes";

/**
 * The only form rich text travels in between the app and the AI (Phase 5):
 * a list of plain blocks, each a heading, a paragraph, a bullet or a
 * numbered item with its words.
 *
 * The AI's answer replaces a whole text, so a text may only be sent when
 * this form can carry everything in it. `docToBlocks` answers null for a
 * text that holds anything it cannot: a table, a picture, a link, a
 * checkbox, a list inside a list, a list item of several paragraphs, a
 * numbered list that does not start at 1. The AI button is then not
 * offered for that text. Bold, italic and underline are the one thing not
 * carried.
 */

const HEADING_KINDS: Record<number, BlockKind> = { 1: "heading_large", 2: "heading", 3: "heading_small" };
const HEADING_LEVELS: Partial<Record<BlockKind, number>> = { heading_large: 1, heading: 2, heading_small: 3 };

/** The words of one line of text (a line break inside it stays a line break). Null when it holds a link or anything that is not words. */
function lineText(node: RichNode): string | null {
  let text = "";
  for (const child of node.content ?? []) {
    if (child.type === "hardBreak") {
      text += "\n";
    } else if (child.type === "text" && typeof child.text === "string") {
      if ((child.marks ?? []).some((mark) => mark.type === "link")) return null;
      text += child.text;
    } else {
      return null;
    }
  }
  return text;
}

export function docToBlocks(doc: RichDoc): Block[] | null {
  const blocks: Block[] = [];
  for (const node of doc.content) {
    if (node.type === "paragraph" || node.type === "heading") {
      const text = lineText(node);
      if (text === null) return null;
      const level = typeof node.attrs?.level === "number" ? node.attrs.level : 2;
      blocks.push({ kind: node.type === "paragraph" ? "paragraph" : (HEADING_KINDS[level] ?? "heading"), text });
    } else if (node.type === "bulletList" || node.type === "orderedList") {
      if (node.type === "orderedList" && (node.attrs?.start ?? 1) !== 1) return null;
      for (const item of node.content ?? []) {
        // One paragraph of words and nothing else: no second paragraph, no list inside.
        if (item.type !== "listItem" || item.content?.length !== 1 || item.content[0].type !== "paragraph") return null;
        const text = lineText(item.content[0]);
        if (text === null) return null;
        blocks.push({ kind: node.type === "bulletList" ? "bullet" : "numbered", text });
      }
    } else {
      return null;
    }
  }
  return blocks;
}

function words(text: string): RichNode[] {
  const nodes: RichNode[] = [];
  text.split("\n").forEach((line, index) => {
    if (index > 0) nodes.push({ type: "hardBreak" });
    if (line.length > 0) nodes.push({ type: "text", text: line });
  });
  return nodes;
}

function paragraph(text: string): RichNode {
  const content = words(text);
  return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
}

/** The document these blocks stand for. Bullets and numbered items that follow one another form one list. It goes through `sanitizeDoc` like any text. */
export function blocksToDoc(blocks: Block[]): RichDoc {
  const content: RichNode[] = [];
  for (const block of blocks) {
    if (block.kind === "bullet" || block.kind === "numbered") {
      const type = block.kind === "bullet" ? "bulletList" : "orderedList";
      const last = content.at(-1);
      const list = last?.type === type ? last : { type, ...(type === "orderedList" ? { attrs: { start: 1 } } : {}), content: [] as RichNode[] };
      if (list !== last) content.push(list);
      list.content?.push({ type: "listItem", content: [paragraph(block.text)] });
    } else if (block.kind === "paragraph") {
      content.push(paragraph(block.text));
    } else {
      const inside = words(block.text);
      content.push({ type: "heading", attrs: { level: HEADING_LEVELS[block.kind] ?? 2 }, ...(inside.length > 0 ? { content: inside } : {}) });
    }
  }
  return sanitizeDoc({ type: "doc", content });
}

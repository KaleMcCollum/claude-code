import { describe, expect, it } from "vitest";
import { blocksToDoc, docToBlocks } from "@/lib/ai/blocks";
import type { Block } from "@/lib/ai/shapes";
import { type RichDoc, type RichNode, docToText } from "@/lib/richtext";

/**
 * Rich text goes to the AI and comes back as plain blocks. A text may only
 * be sent when the blocks can carry everything in it, because the answer
 * replaces the whole text.
 */

const text = (words: string, marks?: RichNode["marks"]): RichNode => ({ type: "text", text: words, ...(marks ? { marks } : {}) });
const p = (...content: RichNode[]): RichNode => ({ type: "paragraph", content });
const item = (...content: RichNode[]): RichNode => ({ type: "listItem", content });
const doc = (...content: RichNode[]): RichDoc => ({ type: "doc", content });

describe("rich text as blocks", () => {
  const whole = doc(
    { type: "heading", attrs: { level: 1 }, content: [text("Patio")] },
    { type: "heading", attrs: { level: 2 }, content: [text("Heaters")] },
    { type: "heading", attrs: { level: 3 }, content: [text("Gas")] },
    p(text("Two tanks."), { type: "hardBreak" }, text("Check them weekly.")),
    { type: "bulletList", content: [item(p(text("Umbrellas"))), item(p(text("Covers")))] },
    { type: "orderedList", attrs: { start: 1 }, content: [item(p(text("Open the valve"))), item(p(text("Light it")))] },
    p(text("That is all.")),
  );
  const asBlocks: Block[] = [
    { kind: "heading_large", text: "Patio" },
    { kind: "heading", text: "Heaters" },
    { kind: "heading_small", text: "Gas" },
    { kind: "paragraph", text: "Two tanks.\nCheck them weekly." },
    { kind: "bullet", text: "Umbrellas" },
    { kind: "bullet", text: "Covers" },
    { kind: "numbered", text: "Open the valve" },
    { kind: "numbered", text: "Light it" },
    { kind: "paragraph", text: "That is all." },
  ];

  it("keeps the words, the size of each heading and both kinds of list, there and back", () => {
    expect(docToBlocks(whole)).toEqual(asBlocks);
    const back = blocksToDoc(asBlocks);
    expect(back).toEqual(whole);
    expect(docToText(back)).toBe(docToText(whole));
    expect(docToBlocks(back)).toEqual(asBlocks);
  });

  it("carries the words of bold, italic and underlined text, without the styling", () => {
    expect(docToBlocks(doc(p(text("Very ", [{ type: "bold" }]), text("hot", [{ type: "italic" }, { type: "underline" }]))))).toEqual([
      { kind: "paragraph", text: "Very hot" },
    ]);
  });

  it("answers null for a text holding what blocks cannot carry", () => {
    const cell = { type: "tableCell", content: [p(text("x"))] };
    const cannot: Record<string, RichDoc> = {
      table: doc({ type: "table", content: [{ type: "tableRow", content: [cell] }] }),
      picture: doc(p(text("See:")), { type: "picture", attrs: { id: "0123456789abcdef0123456789abcdef" } }),
      link: doc(p(text("the site", [{ type: "link", attrs: { href: "https://example.com" } }]))),
      checkbox: doc({ type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [p(text("x"))] }] }),
      "list inside a list": doc({ type: "bulletList", content: [item(p(text("a")), { type: "bulletList", content: [item(p(text("b")))] })] }),
      "item of two paragraphs": doc({ type: "bulletList", content: [item(p(text("a")), p(text("b")))] }),
      "numbered list starting at 4": doc({ type: "orderedList", attrs: { start: 4 }, content: [item(p(text("a")))] }),
    };
    for (const [what, value] of Object.entries(cannot)) expect(docToBlocks(value), what).toBeNull();
  });

  it("turns nothing the AI sends into anything but plain text", () => {
    const made = blocksToDoc([{ kind: "paragraph", text: '<a href="https://example.com">x</a> [y](https://example.com)' }]);
    expect(JSON.stringify(made)).not.toContain('"link"');
    expect(docToText(made)).toBe('<a href="https://example.com">x</a> [y](https://example.com)');
  });
});

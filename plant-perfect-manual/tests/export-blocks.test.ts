import { describe, expect, it } from "vitest";
import { exportText, pictureIdsOf, tableGrid, toBlocks } from "@/lib/export/blocks";
import type { RichDoc, RichNode } from "@/lib/richtext";
import { docOf, p, picture, t } from "./helpers/export";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

const cell = (type: "tableCell" | "tableHeader", attrs: Record<string, unknown>, ...content: RichNode[]): RichNode => ({ type, attrs, content });

describe("a stored text as blocks for a file", () => {
  it("carries every text string over exactly as stored, in order", () => {
    const typed = "  two  spaces,   three \u201Ccurly\u201D caf\u00E9 \u2615 \u6F22\u5B57  ";
    const blocks = toBlocks(docOf(p(typed, t(" and more "))));
    expect(blocks).toEqual([
      {
        kind: "paragraph",
        runs: [
          { kind: "text", text: typed, bold: false, italic: false, underline: false, link: null },
          { kind: "text", text: " and more ", bold: false, italic: false, underline: false, link: null },
        ],
      },
    ]);
  });

  it("keeps bold, italics, underline, a safe link and a line break, and drops a link the screen would not draw", () => {
    const blocks = toBlocks(
      docOf(
        p(
          t("b", { type: "bold" }),
          t("i", { type: "italic" }),
          t("u", { type: "underline" }),
          t("link", { type: "link", attrs: { href: "https://example.com/a?b=1" } }),
          { type: "hardBreak" },
          t("bad", { type: "link", attrs: { href: "javascript:alert(1)" } }),
        ),
      ),
    );
    expect(blocks[0]).toEqual({
      kind: "paragraph",
      runs: [
        { kind: "text", text: "b", bold: true, italic: false, underline: false, link: null },
        { kind: "text", text: "i", bold: false, italic: true, underline: false, link: null },
        { kind: "text", text: "u", bold: false, italic: false, underline: true, link: null },
        { kind: "text", text: "link", bold: false, italic: false, underline: false, link: "https://example.com/a?b=1" },
        { kind: "break" },
        { kind: "text", text: "bad", bold: false, italic: false, underline: false, link: null },
      ],
    });
  });

  it("knows every kind of block: headings, lists with their start, checkboxes, nesting, tables with spans, pictures", () => {
    const doc: RichDoc = docOf(
      { type: "heading", attrs: { level: 1 }, content: [t("One")] },
      { type: "heading", attrs: { level: 3 }, content: [t("Three")] },
      { type: "heading", attrs: { level: 7 }, content: [t("Odd")] },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [p("outer"), { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p("third")] }] }],
          },
        ],
      },
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: true }, content: [p("done")] },
          { type: "taskItem", attrs: { checked: false }, content: [p("open")] },
        ],
      },
      {
        type: "table",
        content: [
          { type: "tableRow", content: [cell("tableHeader", { colspan: 2, rowspan: 1 }, p("head"))] },
          { type: "tableRow", content: [cell("tableCell", { colspan: 1, rowspan: 1 }, p("a"), picture(ID_A)), cell("tableCell", {}, p("b"))] },
        ],
      },
      picture(ID_B),
    );
    const blocks = toBlocks(doc);
    expect(blocks.map((block) => block.kind)).toEqual(["heading", "heading", "heading", "list", "list", "table", "picture"]);
    expect(blocks.slice(0, 3).map((block) => (block.kind === "heading" ? block.level : 0))).toEqual([1, 3, 2]);

    const bullets = blocks[3];
    if (bullets.kind !== "list") throw new Error("not a list");
    expect(bullets.style).toBe("bullet");
    const nested = bullets.items[0].blocks[1];
    expect(nested).toMatchObject({ kind: "list", style: "ordered", start: 3 });

    const tasks = blocks[4];
    if (tasks.kind !== "list") throw new Error("not a list");
    expect(tasks.style).toBe("task");
    expect(tasks.items.map((item) => item.checked)).toEqual([true, false]);

    const table = blocks[5];
    if (table.kind !== "table") throw new Error("not a table");
    expect(table.rows[0][0]).toMatchObject({ header: true, colspan: 2, rowspan: 1 });
    expect(table.rows[1][0].blocks.map((block) => block.kind)).toEqual(["paragraph", "picture"]);
    expect(table.rows[1][1]).toMatchObject({ header: false, colspan: 1, rowspan: 1 });

    expect(pictureIdsOf(blocks)).toEqual([ID_A, ID_B]);
  });

  it("leaves out the empty line the editor puts after a table or list, as the screen does, and keeps an empty line in the middle", () => {
    const list: RichNode = { type: "bulletList", content: [{ type: "listItem", content: [p("item")] }] };
    const blocks = toBlocks(docOf(p("first"), { type: "paragraph" }, list, { type: "paragraph" }, { type: "paragraph" }));
    expect(blocks.map((block) => block.kind)).toEqual(["paragraph", "paragraph", "list"]);
    expect(blocks[1]).toEqual({ kind: "paragraph", runs: [] });
  });

  it("leaves out the control characters no file can hold, and nothing else: a tab and a line break stay", () => {
    const every = Array.from({ length: 0x20 }, (_, code) => String.fromCharCode(code)).join("").slice(1);
    expect(exportText(`a${every}b\uFFFE\uFFFFc`)).toBe("a\t\n\rbc");
    const kept = "tab\there\nnew line, zero width\u200Bspace, nbsp\u00A0, soft\u00ADhyphen, \u007F";
    expect(exportText(kept)).toBe(kept);
    const blocks = toBlocks(docOf(p("be\u000Bfore"), p("\u0001")));
    expect(blocks).toEqual([
      { kind: "paragraph", runs: [{ kind: "text", text: "before", bold: false, italic: false, underline: false, link: null }] },
      { kind: "paragraph", runs: [] },
    ]);
  });

  it("hands a table over whole: places a merged cell reaches into are marked, short rows are filled, spans are cut to fit", () => {
    const c = (colspan = 1, rowspan = 1) => ({ header: false, colspan, rowspan, blocks: [] });
    const { columns, grid } = tableGrid([[c(1, 2), c(2, 1)], [c()], [c(1, 9)]]);
    expect(columns).toBe(3);
    expect(grid.map((row) => row.map((place) => (place ? `${place.colspan}x${place.rowspan}` : "-")))).toEqual([
      ["1x2", "2x1", "-"],
      ["-", "1x1", "1x1"],
      ["1x1", "1x1", "1x1"],
    ]);
  });

  it("draws nothing for something that is not a text at all, instead of failing", () => {
    expect(toBlocks(null)).toEqual([]);
    expect(toBlocks({ type: "doc", content: "no" } as unknown as RichDoc)).toEqual([]);
  });
});

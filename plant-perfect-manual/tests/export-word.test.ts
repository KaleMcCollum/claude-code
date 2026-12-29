import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { CONTENTS_HEADING, INTERNAL_COPY, NO_OFFICIAL_TEXT } from "@/lib/export/model";
import { type PictureRow, missingLine, prepareLogo, preparePictures } from "@/lib/export/pictures";
import { buildWord } from "@/lib/export/word";
import type { RichNode } from "@/lib/richtext";
import { storeFile, withTestFiles } from "./helpers/files";
import { NO_PICTURES, docOf, isCleanXml, modelOf, openWord, p, partOf, picture, t, testLogo, tinyPicture } from "./helpers/export";

withTestFiles();

const ID = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

async function stored(id: string, name: string, kind: "png" | "jpeg" | "webp", bytes: Uint8Array): Promise<PictureRow> {
  return { id, name, kind, storageKey: await storeFile(bytes) };
}

describe("a Word export", () => {
  it("holds every stored text string exactly: spaces, quotes, accents, emoji, other scripts", async () => {
    const strings = [
      "  two  leading and   three inside, then two at the end  ",
      "\u201Ccurly\u201D \u2018single\u2019 it's \"straight\" <tag> & ampersand",
      "caf\u00E9 na\u00EFve \u00DCber \u2014 dash \u2026",
      "emoji \u{1F331}\u{1F44D}\u{1F3FD} family \u{1F468}\u200D\u{1F469}\u200D\u{1F467} keycap 1\uFE0F\u20E3",
      "\u6F22\u5B57 \u0420\u0443\u0441\u0441\u043A\u0438\u0439 \u0627\u0644\u0639\u0631\u0628\u064A\u0629",
      " ",
    ];
    const file = await buildWord(modelOf([partOf(docOf(...strings.map((text) => p(text))))]), NO_PICTURES, await testLogo());
    const word = await openWord(file);
    for (const text of strings) expect(word.paragraphs, JSON.stringify(text)).toContain(text);
    // In order, with nothing between them.
    const at = word.paragraphs.indexOf(strings[0]);
    expect(word.paragraphs.slice(at, at + strings.length)).toEqual(strings);
    // Every run is marked "keep the spaces".
    expect(word.xml).not.toMatch(/<w:t>/);
    expect(isCleanXml(word.xml)).toBe(true);
  });

  it("leaves out a control character Word cannot hold, so the file still opens, and keeps every other character of that text", async () => {
    const file = await buildWord(
      modelOf([partOf(docOf(p("Marker be\u000Bfore\u0001 and af\u001Fter \u{1F331}  end\uFFFE")), { title: "Odd\u0002 name" })]),
      NO_PICTURES,
      await testLogo(),
    );
    const word = await openWord(file);
    expect(word.paragraphs).toContain("Marker before and after \u{1F331}  end");
    expect(word.paragraphs).toContain("1 Odd name");
    for (const [name, bytes] of word.files) {
      if (name.endsWith(".xml") || name.endsWith(".rels")) expect(isCleanXml(bytes.toString("utf8")), name).toBe(true);
    }
  });

  it("writes a tab as Word's tab and a line break as Word's line break, typed inside a text or as the editor's own", async () => {
    const file = await buildWord(
      modelOf([partOf(docOf(p("one\ttwo\nthree"), p("four", { type: "hardBreak" }, "five")))]),
      NO_PICTURES,
      await testLogo(),
    );
    const word = await openWord(file);
    expect(word.paragraphs).toContain("one\ttwo\nthree");
    expect(word.paragraphs).toContain("four\nfive");
    expect(word.xml).toContain("<w:tab/>");
  });

  it("keeps bold, italics, underline and a link with its address", async () => {
    const file = await buildWord(
      modelOf([
        partOf(
          docOf(
            p(
              t("BoldMarker", { type: "bold" }),
              t("ItalicMarker", { type: "italic" }),
              t("UnderMarker", { type: "underline" }),
              t("LinkMarker", { type: "link", attrs: { href: "https://example.com/made-up?x=1&y=2" } }),
            ),
          ),
        ),
      ]),
      NO_PICTURES,
      await testLogo(),
    );
    const word = await openWord(file);
    const run = (marker: string) => word.xml.match(new RegExp(`<w:r>(?:(?!</w:r>)[\\s\\S])*${marker}[\\s\\S]*?</w:r>`))?.[0] ?? "";
    expect(run("BoldMarker")).toContain("<w:b/>");
    expect(run("ItalicMarker")).toContain("<w:i/>");
    expect(run("UnderMarker")).toContain("<w:u ");
    expect(run("LinkMarker")).toContain("<w:u ");
    expect(word.xml).toMatch(/<w:hyperlink [^>]*r:id="[^"]+"[^>]*>(?:(?!<\/w:hyperlink>)[\s\S])*LinkMarker/);
    expect(word.files.get("word/_rels/document.xml.rels")?.toString("utf8")).toContain('Target="https://example.com/made-up?x=1&amp;y=2"');
  });

  it("writes lists: bullets, a numbered list that starts where the text says, a list inside a list, and checkboxes as characters", async () => {
    const item = (...content: RichNode[]): RichNode => ({ type: "listItem", content });
    const file = await buildWord(
      modelOf([
        partOf(
          docOf(
            { type: "bulletList", content: [item(p("bullet one"), { type: "orderedList", attrs: { start: 1 }, content: [item(p("inner"))] })] },
            { type: "orderedList", attrs: { start: 3 }, content: [item(p("third")), item(p("fourth"))] },
            {
              type: "taskList",
              content: [
                { type: "taskItem", attrs: { checked: true }, content: [p("done thing")] },
                { type: "taskItem", attrs: { checked: false }, content: [p("open thing")] },
              ],
            },
          ),
        ),
      ]),
      NO_PICTURES,
      await testLogo(),
    );
    const word = await openWord(file);
    expect(word.paragraphs).toEqual(expect.arrayContaining(["bullet one", "inner", "third", "fourth", "\u2611 done thing", "\u2610 open thing"]));
    const numbering = word.files.get("word/numbering.xml")?.toString("utf8") ?? "";
    expect(numbering).toContain('<w:start w:val="3"/>');
    expect(numbering).toContain('<w:numFmt w:val="bullet"/>');
    // Each numbered list has its own numbering, so the second does not carry on from the first.
    const used = new Set([...word.xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((match) => match[1]));
    expect(used.size).toBe(3);
    const paragraphOf = (words: string) => word.xml.match(new RegExp(`<w:p>(?:(?!</w:p>)[\\s\\S])*${words}[\\s\\S]*?</w:p>`))?.[0] ?? "";
    expect(paragraphOf("third")).toContain("<w:numPr>");
    expect(paragraphOf("done thing")).not.toContain("<w:numPr>");
  });

  it("writes a table with its header, merged cells, and a list and a picture inside a cell", async () => {
    const rows = [await stored(ID(1), "In the cell.png", "png", await tinyPicture("png"))];
    const pictures = await preparePictures([ID(1)], rows);
    const cell = (type: string, attrs: Record<string, unknown>, ...content: RichNode[]): RichNode => ({ type, attrs, content });
    const file = await buildWord(
      modelOf([
        partOf(
          docOf({
            type: "table",
            content: [
              { type: "tableRow", content: [cell("tableHeader", { colspan: 2 }, p("Head wide")), cell("tableHeader", {}, p("Head three"))] },
              { type: "tableRow", content: [cell("tableCell", { rowspan: 2 }, p("Tall cell")), cell("tableCell", {}, p("b2"), picture(ID(1))), cell("tableCell", {}, p("c2"))] },
              {
                type: "tableRow",
                content: [cell("tableCell", {}, { type: "bulletList", content: [{ type: "listItem", content: [p("in a cell")] }] }), cell("tableCell", {}, p("c3"))],
              },
            ],
          }),
        ),
      ]),
      pictures,
      await testLogo(),
    );
    const word = await openWord(file);
    expect(word.paragraphs).toEqual(expect.arrayContaining(["Head wide", "Head three", "Tall cell", "b2", "c2", "in a cell", "c3"]));
    const table = word.xml.match(/<w:tbl>[\s\S]*<\/w:tbl>/)?.[0] ?? "";
    expect(table.match(/<w:tr[ >]/g)).toHaveLength(3);
    expect(table).toContain('<w:gridSpan w:val="2"/>');
    expect(table).toContain('<w:vMerge w:val="restart"/>');
    expect(table).toContain('<w:vMerge w:val="continue"/>');
    // Every row fills the three columns.
    for (const row of table.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? []) {
      const cells = row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? [];
      const wide = cells.reduce((sum, one) => sum + Number(one.match(/<w:gridSpan w:val="(\d+)"/)?.[1] ?? 1), 0);
      expect(wide).toBe(3);
    }
    // The header's words are bold, on its gray.
    expect(table).toMatch(/w:fill="F2F2F2"/);
    expect(table.match(/<w:r>(?:(?!<\/w:r>)[\s\S])*Head wide/)?.[0]).toContain("<w:b/>");
    // The picture stands inside the table.
    expect(table).toContain("<w:drawing>");
  });

  it("puts the pictures in: a PNG as a PNG, a JPEG as a JPEG, a WebP as a PNG, each once, never enlarged or wider than the text", async () => {
    const rows = [
      await stored(ID(1), "Small.png", "png", await tinyPicture("png")),
      await stored(ID(2), "Photo.jpg", "jpeg", await tinyPicture("jpeg")),
      await stored(ID(3), "Modern.webp", "webp", await tinyPicture("webp")),
      await stored(ID(4), "Very wide.png", "png", await tinyPicture("png", { width: 3000, height: 300 })),
    ];
    const ids = rows.map((row) => row.id);
    const pictures = await preparePictures(ids, rows);
    expect(ids.map((id) => pictures.get(id)).map((made) => (made?.ok ? `${made.type} ${made.width}x${made.height}` : "missing"))).toEqual([
      "png 40x20",
      "jpg 40x20",
      "png 40x20",
      "png 1300x130",
    ]);
    const file = await buildWord(modelOf([partOf(docOf(...ids.map(picture), picture(ID(1))))]), pictures, await testLogo());
    const word = await openWord(file);
    // Four pictures and the logo; the picture shown twice is in the file once.
    expect(word.media.filter((name) => name.endsWith(".png"))).toHaveLength(4);
    expect(word.media.filter((name) => name.endsWith(".jpg"))).toHaveLength(1);
    expect(word.media).toHaveLength(5);
    expect(word.xml.match(/<w:drawing>/g)).toHaveLength(6);
    for (const name of word.media) {
      const meta = await sharp(word.files.get(name)).metadata();
      expect(meta.format).toBe(name.endsWith(".jpg") ? "jpeg" : "png");
    }
    // Lines grow with what stands on them: said outright, or some programs cut a picture down to one line of text.
    expect(word.files.get("word/styles.xml")?.toString("utf8")).toContain('w:lineRule="auto"');
    // Sizes in the file are in EMU (9525 to a dot): the small ones as they are, the wide one at the text's width (6.5 inches).
    const widths = [...word.xml.matchAll(/<wp:extent cx="(\d+)"/g)].map((match) => Number(match[1]));
    expect(widths).toContain(40 * 9525);
    expect(Math.max(...widths)).toBe(624 * 9525);
  });

  it("never writes a picture taller than a page, on a line of its own or in a table cell, and keeps its proportions", async () => {
    // As tall as a long phone screenshot or a photo of a long receipt.
    const data = Buffer.from(await tinyPicture("png", { width: 300, height: 4000 }));
    const pictures = new Map([[ID(1), { ok: true as const, type: "png" as const, width: 300, height: 4000, data }]]);
    const inCell: RichNode = {
      type: "table",
      content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: {}, content: [picture(ID(1))] }, { type: "tableCell", attrs: {}, content: [p("beside")] }] }],
    };
    const file = await buildWord(modelOf([partOf(docOf(picture(ID(1)), inCell))]), pictures, await testLogo());
    const word = await openWord(file);
    const sizes = [...word.xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map((match) => ({ wide: Number(match[1]), tall: Number(match[2]) }));
    const tall = sizes.filter((size) => size.tall > size.wide * 5);
    expect(tall).toHaveLength(2);
    for (const size of tall) {
      // The text of a US Letter page with one-inch margins is 9 inches tall: 8229600 EMU.
      expect(size.tall).toBeLessThan(8229600);
      expect(size.tall).toBeGreaterThan(7000000);
      expect(size.wide / size.tall).toBeCloseTo(300 / 4000, 2);
    }
  });

  it("turns a photo the way the phone that took it says", async () => {
    // A wide picture marked "turn me a quarter": it is tall when shown.
    const sideways = await sharp({ create: { width: 60, height: 20, channels: 3, background: "#336699" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const pictures = await preparePictures([ID(5)], [await stored(ID(5), "Sideways.jpg", "jpeg", new Uint8Array(sideways))]);
    expect(pictures.get(ID(5))).toMatchObject({ ok: true, width: 20, height: 60 });
  });

  it("puts one plain line where a picture's bytes are missing or unreadable, and still makes the file", async () => {
    const rows: PictureRow[] = [
      { id: ID(6), name: "Never arrived.png", kind: "png", storageKey: "0".repeat(32) },
      await stored(ID(7), "Not really a picture.png", "png", new Uint8Array(Buffer.from("these are not the bytes of a picture"))),
    ];
    const pictures = await preparePictures([ID(6), ID(7), ID(8)], rows);
    const file = await buildWord(modelOf([partOf(docOf(p("before"), picture(ID(6)), picture(ID(7)), picture(ID(8)), p("after")))]), pictures, await testLogo());
    const word = await openWord(file);
    const at = word.paragraphs.indexOf("before");
    expect(word.paragraphs.slice(at, at + 5)).toEqual([
      "before",
      missingLine("Never arrived.png"),
      "[Picture not included: Not really a picture.png]",
      "[Picture not included]",
      "after",
    ]);
  });

  it("carries the built-in logo, the title, the part headings as Word headings, the approval line and the date in the footer", async () => {
    const logo = await prepareLogo(null);
    expect(logo).toMatchObject({ type: "png", width: 900 });
    const file = await buildWord(
      modelOf(
        [
          partOf(docOf(p("Marker OFFICIAL-ALPHA")), { number: "2", title: "Made-up people", level: 1, approval: "Approved by Kale and Casey, Dec 1, 2026" }),
          partOf(null, { number: "2.1", title: "Made-up wages", level: 2 }),
          partOf(docOf({ type: "heading", attrs: { level: 1 }, content: [t("A heading someone typed")] }), { number: "2.1.1", title: "Deep", level: 3 }),
        ],
        // (Just after midnight in UTC is still the day before in US Central time.)
        { madeAt: new Date("2026-12-04T03:30:00Z") },
      ),
      NO_PICTURES,
      logo,
    );
    const word = await openWord(file);
    expect(word.media).toHaveLength(1);
    expect(word.paragraphs).toEqual(
      expect.arrayContaining(["Made-up manual", "2 Made-up people", "Marker OFFICIAL-ALPHA", "Approved by Kale and Casey, Dec 1, 2026", "2.1 Made-up wages", NO_OFFICIAL_TEXT]),
    );
    const styleOf = (words: string) => word.xml.match(new RegExp(`<w:pStyle w:val="([^"]+)"/>(?:(?!</w:p>)[\\s\\S])*${words}`))?.[1];
    expect(styleOf("2 Made-up people")).toBe("Heading1");
    expect(styleOf("2.1 Made-up wages")).toBe("Heading2");
    expect(styleOf("2.1.1 Deep")).toBe("Heading3");
    // A heading typed inside a text is not one of Word's headings.
    expect(styleOf("A heading someone typed")).toBe("TextHeading1");
    const footer = [...word.files].find(([name]) => /^word\/footer\d*\.xml$/.test(name))?.[1].toString("utf8") ?? "";
    expect(footer).toContain("Exported Dec 3, 2026 · Page ");
    expect(footer).toContain("PAGE");
    expect(footer).not.toContain(INTERNAL_COPY);
    expect(word.words).not.toContain(INTERNAL_COPY);
    // US Letter with one-inch margins.
    expect(word.xml).toMatch(/<w:pgSz w:w="12240" w:h="15840"/);
    // No person's name is written into the file's own description.
    expect(word.files.get("docProps/core.xml")?.toString("utf8")).not.toMatch(/Kale|Casey/);
  });

  it("says it is an internal copy, under the title and on every page, when discussion is in it", async () => {
    const file = await buildWord(
      modelOf(
        [
          partOf(docOf(p("Marker OFFICIAL-ALPHA")), {
            endorsements: ["Endorsed by Karen, Dec 2, 2026"],
            discussion: [
              {
                heading: "Kale, Dec 1, 2026, 9:15 AM · Garden Center",
                body: docOf(p("Marker NOTE-ONE")),
                comments: [{ heading: "Comment by Casey, Dec 1, 2026, 9:40 AM", body: docOf(p("Marker COMMENT-ONE")) }],
              },
            ],
          }),
        ],
        { internal: true },
      ),
      NO_PICTURES,
      await testLogo(),
    );
    const word = await openWord(file);
    const order = ["Made-up manual", INTERNAL_COPY, "Marker OFFICIAL-ALPHA", "Endorsed by Karen, Dec 2, 2026", "Discussion", "Kale, Dec 1, 2026, 9:15 AM · Garden Center", "Marker NOTE-ONE", "Comment by Casey, Dec 1, 2026, 9:40 AM", "Marker COMMENT-ONE"];
    expect(word.paragraphs.filter((line) => order.includes(line))).toEqual(order);
    const footer = [...word.files].find(([name]) => /^word\/footer\d*\.xml$/.test(name))?.[1].toString("utf8") ?? "";
    expect(footer).toContain(`${INTERNAL_COPY} · Exported Dec 3, 2026 · Page `);
  });

  it("gives a handbook a title page, a contents list of linked lines, and every part on a new page", async () => {
    const file = await buildWord(
      modelOf(
        [
          partOf(docOf(p("Marker PART-ONE")), { id: "a", number: null, title: "Made-up welcome" }),
          partOf(docOf(p("Marker PART-TWO")), { id: "b", number: null, title: "Made-up hours" }),
        ],
        { handbook: true, title: "Made-up Handbook", subtitle: "For the made-up team" },
      ),
      NO_PICTURES,
      await testLogo(),
    );
    const word = await openWord(file);
    const lines = word.paragraphs.filter((line) => line.trim() !== "");
    expect(lines).toEqual([
      "Made-up Handbook",
      "For the made-up team",
      "December 3, 2026",
      CONTENTS_HEADING,
      "Made-up welcome",
      "Made-up hours",
      "Made-up welcome",
      "Marker PART-ONE",
      "Made-up hours",
      "Marker PART-TWO",
    ]);
    // The contents lines lead to the headings.
    const anchors = [...word.xml.matchAll(/<w:hyperlink [^>]*w:anchor="([^"]+)"/g)].map((match) => match[1]);
    const bookmarks = [...word.xml.matchAll(/<w:bookmarkStart w:name="([^"]+)"/g)].map((match) => match[1]);
    expect(anchors).toEqual(["part1", "part2"]);
    expect(bookmarks).toEqual(["part1", "part2"]);
    // Contents and each part start a new page: three page breaks.
    expect(word.xml.match(/<w:pageBreakBefore\/>/g)).toHaveLength(3);
    // Nothing that asks Word to "update fields".
    expect(word.xml).not.toContain("TOC \\");
  });
});

import { readFileSync } from "node:fs";
import { create } from "fontkit";
import { describe, expect, it } from "vitest";
import { FONT_FILES } from "@/lib/export/brand";
import { CONTENTS_HEADING, INTERNAL_COPY, NO_OFFICIAL_TEXT } from "@/lib/export/model";
import { buildPdf } from "@/lib/export/pdf";
import { type PictureRow, prepareLogo, preparePictures } from "@/lib/export/pictures";
import { ExportProblem, characterSentence } from "@/lib/export/problems";
import type { RichNode } from "@/lib/richtext";
import { storeFile, withTestFiles } from "./helpers/files";
import { NO_PICTURES, docOf, modelOf, openPdf, p, partOf, picture, squash, t, testLogo, tinyPicture } from "./helpers/export";

withTestFiles();

const ID = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

async function stored(id: string, name: string, kind: string, bytes: Uint8Array): Promise<PictureRow> {
  return { id, name, kind, storageKey: await storeFile(bytes) };
}

/**
 * How many pictures a PDF's bytes hold. Each is stored once, as an "image"
 * object; a picture with see-through parts (the logo) has a second such
 * object for them, which is not counted.
 */
function picturesIn(bytes: Uint8Array): number {
  const raw = Buffer.from(bytes).toString("latin1");
  return (raw.match(/\/Subtype\s*\/Image/g) ?? []).length - (raw.match(/\/SMask \d+ 0 R/g) ?? []).length;
}

describe("a PDF export", () => {
  it("holds the same words as the stored text (a PDF draws spacing, so runs of spaces are compared as one)", async () => {
    const strings = [
      "  two  leading and   three inside, then two at the end  ",
      "\u201Ccurly\u201D \u2018single\u2019 it's \"straight\" <tag> & ampersand",
      "caf\u00E9 na\u00EFve \u00DCber \u2014 dash \u2026 \u00BD \u20AC",
      "\u0420\u0443\u0441\u0441\u043A\u0438\u0439 \u0395\u03BB\u03BB\u03B7\u03BD\u03B9\u03BA\u03AC",
    ];
    const file = await buildPdf(modelOf([partOf(docOf(...strings.map((text) => p(text))))]), NO_PICTURES, await testLogo());
    const pdf = await openPdf(file);
    const words = squash(pdf.words);
    for (const text of strings) expect(words, JSON.stringify(text)).toContain(squash(text));
    expect(words.indexOf(squash(strings[0]))).toBeLessThan(words.indexOf(squash(strings[3])));
  });

  it("keeps bold, italic and underlined words, a link's words, a tab as a gap and line breaks as new lines", async () => {
    const file = await buildPdf(
      modelOf([
        partOf(
          docOf(
            p(t("BoldMarker", { type: "bold" }), " ", t("ItalicMarker", { type: "italic" }), " ", t("BothMarker", { type: "bold" }, { type: "italic" })),
            p(t("LinkMarker", { type: "link", attrs: { href: "https://example.com/made-up" } })),
            p("one\ttwo\nthree", { type: "hardBreak" }, "four"),
          ),
        ),
      ]),
      NO_PICTURES,
      await testLogo(),
    );
    const pdf = await openPdf(file);
    expect(squash(pdf.words)).toContain("BoldMarker ItalicMarker BothMarker LinkMarker one two three four");
    expect(pdf.words).toMatch(/two\s*\n\s*three\s*\n\s*four/);
    const raw = Buffer.from(file).toString("latin1");
    expect(raw).toContain("https://example.com/made-up");
    // The four looks of the font are carried in the file.
    for (const name of ["DejaVuSans", "DejaVuSans-Bold", "DejaVuSans-Oblique", "DejaVuSans-BoldOblique"]) expect(raw).toContain(`+${name}`);
  });

  it("draws an emoji from a phone keyboard, with its joiners and marks, from the emoji font it carries", async () => {
    const typed = "Thanks \u{1F331}\u{1F44D}\u{1F3FD} all \u{1F468}\u200D\u{1F469}\u200D\u{1F467} done \u2705 \u2764\uFE0F";
    const file = await buildPdf(modelOf([partOf(docOf(p(typed), p(t("bold \u{1F389}", { type: "bold" }))))]), NO_PICTURES, await testLogo());
    const pdf = await openPdf(file);
    for (const piece of ["Thanks", "\u{1F331}", "\u{1F44D}", "\u{1F468}", "\u2705", "\u2764", "\u{1F389}", "done"]) expect(pdf.words, piece).toContain(piece);
    expect(Buffer.from(file).toString("latin1")).toContain("+NotoEmoji");
  });

  it("carries an emoji font whose characters are still there once they are put into a PDF (not blank)", () => {
    // What the PDF writer does with a font: it keeps only the characters used. From some kinds of font file they come out empty.
    const font = create(readFileSync(FONT_FILES.emoji)) as unknown as {
      glyphForCodePoint(code: number): { id: number; path: { commands: unknown[] } };
      createSubset(): { includeGlyph(id: number): number; encode(): Uint8Array };
    };
    const seedling = font.glyphForCodePoint(0x1f331);
    expect(seedling.path.commands.length).toBeGreaterThan(10);
    const subset = font.createSubset();
    const id = subset.includeGlyph(seedling.id);
    const kept = create(Buffer.from(subset.encode())) as unknown as { getGlyph(id: number): { path: { commands: unknown[] } } };
    expect(kept.getGlyph(id).path.commands.length).toBe(seedling.path.commands.length);
  });

  it("refuses to make a PDF with a character neither font can draw, naming the section and the character, instead of dropping it", async () => {
    const model = modelOf([
      partOf(docOf(p("fine")), { number: "2", title: "Made-up people" }),
      partOf(docOf(p("has \u6F22 in it")), { number: "2.1", title: "Made-up wages" }),
    ]);
    const refused = await buildPdf(model, NO_PICTURES, await testLogo()).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ExportProblem);
    expect((refused as ExportProblem).code).toBe("character");
    expect((refused as ExportProblem).message).toBe(
      'A PDF can\'t be made, because "2.1 Made-up wages" has a character a PDF made here cannot draw: "\u6F22". Export to Word instead. Word keeps every character.',
    );
    expect(characterSentence("2.1 Made-up wages", "\u6F22")).toBe((refused as ExportProblem).message);
    // In a note of the discussion and in a section's name too.
    const inNote = modelOf([partOf(null, { number: "3", title: "Made-up", discussion: [{ heading: "Kale, Dec 1, 2026, 9:15 AM", body: docOf(p("\u6F22")), comments: [] }] })], { internal: true });
    await expect(buildPdf(inNote, NO_PICTURES, await testLogo())).rejects.toThrow(/"3 Made-up" has a character/);
    await expect(buildPdf(modelOf([partOf(null, { number: "4", title: "\u6F22" })]), NO_PICTURES, await testLogo())).rejects.toBeInstanceOf(ExportProblem);
  });

  it("leaves out a control character no file can hold and keeps the rest of that text", async () => {
    const file = await buildPdf(modelOf([partOf(docOf(p("Marker be\u000Bfore\u0001 and af\u001Fter")))]), NO_PICTURES, await testLogo());
    expect(squash((await openPdf(file)).words)).toContain("Marker before and after");
  });

  it("writes lists with their numbers, checkboxes, and a table with merged cells, a list and a picture inside a cell", async () => {
    const item = (...content: RichNode[]): RichNode => ({ type: "listItem", content });
    const cell = (type: string, attrs: Record<string, unknown>, ...content: RichNode[]): RichNode => ({ type, attrs, content });
    const pictures = await preparePictures([ID(1)], [await stored(ID(1), "In the cell.png", "png", await tinyPicture("png"))]);
    const file = await buildPdf(
      modelOf([
        partOf(
          docOf(
            { type: "bulletList", content: [item(p("bullet one"), { type: "bulletList", content: [item(p("inner"))] })] },
            { type: "orderedList", attrs: { start: 3 }, content: [item(p("third")), item(p("fourth"))] },
            {
              type: "taskList",
              content: [
                { type: "taskItem", attrs: { checked: true }, content: [p("done thing")] },
                { type: "taskItem", attrs: { checked: false }, content: [p("open thing")] },
              ],
            },
            {
              type: "table",
              content: [
                { type: "tableRow", content: [cell("tableHeader", { colspan: 2 }, p("Head wide")), cell("tableHeader", {}, p("Head three"))] },
                { type: "tableRow", content: [cell("tableCell", { rowspan: 2 }, p("Tall cell")), cell("tableCell", {}, p("b2"), picture(ID(1))), cell("tableCell", {}, p("c2"))] },
                { type: "tableRow", content: [cell("tableCell", {}, { type: "bulletList", content: [item(p("in a cell"))] }), cell("tableCell", {}, p("c3"))] },
                // A row that is short, and a span that would reach out of the table: still a file.
                { type: "tableRow", content: [cell("tableCell", { rowspan: 5 }, p("last row"))] },
              ],
            },
          ),
        ),
      ]),
      pictures,
      await testLogo(),
    );
    const words = squash((await openPdf(file)).words);
    for (const piece of ["bullet one", "inner", "third", "fourth", "\u2611 done thing", "\u2610 open thing", "Head wide Head three", "Tall cell", "b2", "c2", "in a cell", "c3", "last row"]) {
      expect(words, piece).toContain(piece);
    }
    // The numbered list starts at 3, as the text says. (These are the only numbers on the page.)
    expect(words.replace(/Dec 3, 2026 · Page 1 of 1/, "").match(/\d+\./g)).toEqual(["3.", "4."]);
    // The logo and the picture in the cell.
    expect(picturesIn(file)).toBe(2);
  });

  it("keeps a table with many columns, or with one very long word, inside the page with every word in it", async () => {
    const cell = (type: string, text: string): RichNode => ({ type, attrs: {}, content: [p(text)] });
    const row = (type: string, texts: string[]): RichNode => ({ type: "tableRow", content: texts.map((text) => cell(type, text)) });
    const days = ["Shift", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const hours = days.map((_, at) => `Cell${at}End`);
    const long = `https://example.com/${"made-up-page/".repeat(10)}end`;
    expect(long.length).toBeGreaterThan(150);
    const file = await buildPdf(
      modelOf([
        partOf(
          docOf(
            { type: "table", content: [row("tableHeader", days), row("tableCell", hours)] },
            { type: "table", content: [row("tableHeader", ["First", "Second", "Third", "LastColumn"]), row("tableCell", ["a1", long, "c1", "LastCell"])] },
          ),
        ),
      ]),
      NO_PICTURES,
      await testLogo(),
    );
    const pdf = await openPdf(file);
    // A word too long for its column is broken over lines inside its cell; put together again every word is whole, and in its order.
    const joined = pdf.words.replace(/\s+/g, "");
    expect(joined).toContain(days.join("") + hours.join(""));
    expect(joined).toContain(`FirstSecondThirdLastColumna1${long}c1LastCell`);
    // Nothing is drawn right of the margin (the paper is 612 points wide, the margin one inch).
    expect(pdf.rightEdge).toBeGreaterThan(400);
    expect(pdf.rightEdge).toBeLessThanOrEqual(540);
  });

  it("keeps the line that says who approved a text on the page where that text ends", async () => {
    const logo = await testLogo();
    let movedOnce = false;
    for (let lines = 22; lines <= 40; lines += 1) {
      const text = docOf(...Array.from({ length: lines }, (_, at) => p(`Line${at + 1}of${lines}`)));
      const model = modelOf([
        partOf(text, { number: "1", title: "Made-up first", approval: "Approved by Kale, Dec 1, 2026" }),
        partOf(docOf(p("NextPartWords")), { number: "2", title: "Made-up second" }),
      ]);
      const pdf = await openPdf(await buildPdf(model, NO_PICTURES, logo));
      const page = pdf.pages.find((words) => words.includes("Approved by Kale"));
      expect(page, `${lines} lines`).toContain(`Line${lines}of${lines}`);
      for (let at = 1; at <= lines; at += 1) expect(pdf.words).toContain(`Line${at}of${lines}`);
      if (pdf.pages.length > 1 && !pdf.pages[0].includes(`Line${lines}of${lines}`)) movedOnce = true;
    }
    // (Among these lengths is the one where the line alone would have gone over to the next page.)
    expect(movedOnce).toBe(true);
  });

  it("puts the pictures in, an interlaced PNG and a WebP too, and one line where a picture is missing", async () => {
    const rows = [
      await stored(ID(1), "Interlaced.png", "png", await tinyPicture("interlaced-png")),
      await stored(ID(2), "Modern.webp", "webp", await tinyPicture("webp")),
      await stored(ID(3), "Photo.jpg", "jpeg", await tinyPicture("jpeg")),
      { id: ID(4), name: "Never arrived.png", kind: "png", storageKey: "0".repeat(32) },
    ];
    const ids = rows.map((row) => row.id);
    const pictures = await preparePictures(ids, rows);
    const file = await buildPdf(modelOf([partOf(docOf(p("before"), ...ids.map(picture), picture(ID(1)), p("after")))]), pictures, await testLogo());
    const pdf = await openPdf(file);
    expect(squash(pdf.words)).toContain("before [Picture not included: Never arrived.png] after");
    // Three pictures (the one shown twice is in the file once) and the logo.
    expect(picturesIn(file)).toBe(4);
  });

  it("carries the title, headings, approval line, and on every page the date and the page number of how many", async () => {
    const long = Array.from({ length: 70 }, (_, index) => p(`Made-up line ${index + 1} of the long text.`));
    const file = await buildPdf(
      modelOf(
        [
          partOf(docOf(...long), { number: "2", title: "Made-up people", approval: "Approved by Kale and Casey, Dec 1, 2026" }),
          partOf(null, { number: "2.1", title: "Made-up wages", level: 2 }),
        ],
        // (Just after midnight in UTC is still the day before in US Central time.)
        { madeAt: new Date("2026-12-04T03:30:00Z") },
      ),
      NO_PICTURES,
      await prepareLogo(null),
    );
    const pdf = await openPdf(file);
    expect(pdf.pages.length).toBeGreaterThan(1);
    pdf.pages.forEach((page, index) => expect(squash(page)).toContain(`Exported Dec 3, 2026 · Page ${index + 1} of ${pdf.pages.length}`));
    const words = squash(pdf.words);
    expect(words.startsWith("Made-up manual 2 Made-up people Made-up line 1 of the long text.")).toBe(true);
    expect(words).toContain("Made-up line 70 of the long text. Approved by Kale and Casey, Dec 1, 2026 2.1 Made-up wages " + NO_OFFICIAL_TEXT);
    expect(words).not.toContain(INTERNAL_COPY);
    // US Letter.
    expect(Buffer.from(file).toString("latin1")).toMatch(/\/MediaBox \[0 0 612 792\]/);
  });

  it("says it is an internal copy under the title and on every page when discussion is in it", async () => {
    const file = await buildPdf(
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
    const words = squash((await openPdf(file)).words);
    expect(words).toContain(
      `Made-up manual ${INTERNAL_COPY} 1 Made-up part Marker OFFICIAL-ALPHA Endorsed by Karen, Dec 2, 2026 Discussion Kale, Dec 1, 2026, 9:15 AM · Garden Center Marker NOTE-ONE Comment by Casey, Dec 1, 2026, 9:40 AM Marker COMMENT-ONE`,
    );
    expect(words).toContain(`${INTERNAL_COPY} · Exported Dec 3, 2026 · Page 1 of 1`);
  });

  it("gives a handbook a title page, a contents page with page numbers, and every part on a new page", async () => {
    const file = await buildPdf(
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
    const pdf = await openPdf(file);
    expect(pdf.pages.map(squash)).toEqual([
      "Made-up Handbook For the made-up team December 3, 2026 Exported Dec 3, 2026 · Page 1 of 4",
      `${CONTENTS_HEADING} Made-up welcome 3 Made-up hours 4 Exported Dec 3, 2026 · Page 2 of 4`,
      "Made-up welcome Marker PART-ONE Exported Dec 3, 2026 · Page 3 of 4",
      "Made-up hours Marker PART-TWO Exported Dec 3, 2026 · Page 4 of 4",
    ]);
  });

  it("is set up to read nothing but its own font files and to fetch nothing", async () => {
    const pdfmake = (await import("pdfmake")).default as unknown as {
      localAccessPolicy: (file: string) => boolean;
      urlAccessPolicy: (url: string) => boolean;
    };
    expect(pdfmake.urlAccessPolicy("https://example.com/picture.png")).toBe(false);
    expect(pdfmake.localAccessPolicy(FONT_FILES.normal)).toBe(true);
    expect(pdfmake.localAccessPolicy("/etc/hostname")).toBe(false);
    expect(pdfmake.localAccessPolicy(`${FONT_FILES.normal}/../../../package.json`)).toBe(false);
  });
});

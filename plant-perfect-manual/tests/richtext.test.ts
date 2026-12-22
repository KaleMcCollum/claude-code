import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/permissions";
import {
  MAX_PICTURES,
  TOO_MANY_PICTURES,
  docToText,
  docToTextWithPictures,
  isEmptyDoc,
  pictureIdOf,
  pictureIds,
  safeHref,
  sanitizeDoc,
  withoutPictures,
} from "@/lib/richtext";

describe("checking rich text before it is saved", () => {
  it("leaves a normal document exactly as it is", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Wages" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Coffee staff start at " },
            { type: "text", text: "$13.00/hr", marks: [{ type: "bold" }] },
            { type: "hardBreak" },
            { type: "text", text: "see ", marks: [{ type: "italic" }, { type: "underline" }] },
            { type: "text", text: "the policy", marks: [{ type: "link", attrs: { href: "https://example.com/p" } }] },
          ],
        },
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }],
        },
        {
          type: "orderedList",
          attrs: { start: 3 },
          content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "three" }] }] }],
        },
        {
          type: "taskList",
          content: [
            { type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "done" }] }] },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", attrs: { colspan: 1, rowspan: 1 }, content: [{ type: "paragraph", content: [{ type: "text", text: "Garden Center" }] }] },
                { type: "tableHeader", attrs: { colspan: 1, rowspan: 1 }, content: [{ type: "paragraph", content: [{ type: "text", text: "Coffee Shop" }] }] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [{ type: "paragraph", content: [{ type: "text", text: "$15" }] }] },
                { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [{ type: "paragraph" }] },
              ],
            },
          ],
        },
      ],
    };
    expect(sanitizeDoc(structuredClone(doc))).toEqual(doc);
    expect(docToText(sanitizeDoc(doc))).toBe(
      "Wages\nCoffee staff start at $13.00/hr\nsee the policy\none\nthree\ndone\nGarden Center\tCoffee Shop\n$15",
    );
  });

  it("never changes the words, whatever they are", () => {
    const text = "<script>alert('x')</script>  & \"quotes\"   multiple   spaces  emoji 🌱";
    const cleaned = sanitizeDoc({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    expect(cleaned.content[0].content?.[0].text).toBe(text);
  });

  it("drops unsafe links but keeps their words", () => {
    for (const href of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "//evil.example", "", 42]) {
      const cleaned = sanitizeDoc({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "words", marks: [{ type: "link", attrs: { href } }] }] }],
      });
      expect(cleaned.content[0].content?.[0]).toEqual({ type: "text", text: "words" });
    }
    expect(safeHref("https://example.com")).toBe("https://example.com");
    expect(safeHref("mailto:someone@example.com")).toBe("mailto:someone@example.com");
    expect(safeHref("tel:+17015550100")).toBe("tel:+17015550100");
  });

  it("drops unknown formatting, attributes and block types", () => {
    const cleaned = sanitizeDoc({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { style: "position:fixed", onclick: "x()" },
          content: [{ type: "text", text: "hello", marks: [{ type: "highlight", attrs: { color: "red" } }, { type: "bold", attrs: { x: 1 } }] }],
        },
        { type: "iframe", attrs: { src: "https://evil.example" } },
        { type: "heading", attrs: { level: 9 }, content: [{ type: "text", text: "big" }] },
        "not a node",
        null,
      ],
    });
    expect(cleaned).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello", marks: [{ type: "bold" }] }] },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "big" }] },
      ],
    });
  });

  it("refuses things that are not documents, or are far too large", () => {
    expect(() => sanitizeDoc(null)).toThrow(AppError);
    expect(() => sanitizeDoc("<p>html</p>")).toThrow(AppError);
    expect(() => sanitizeDoc({ type: "paragraph" })).toThrow(AppError);
    const huge = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x".repeat(400_000) }] }] };
    expect(() => sanitizeDoc(huge)).toThrow("too long");
  });

  it("knows when a document is empty", () => {
    expect(isEmptyDoc(null)).toBe(true);
    expect(isEmptyDoc(sanitizeDoc({ type: "doc" }))).toBe(true);
    expect(isEmptyDoc(sanitizeDoc({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "   " }] }] }))).toBe(true);
    expect(isEmptyDoc(sanitizeDoc({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] }))).toBe(false);
  });
});

describe("pictures inside text", () => {
  const ID = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
  const OTHER = "11111111-2222-4333-8444-555555555555";
  const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const picture = (documentId: unknown, extra: Record<string, unknown> = {}) => ({ type: "picture", attrs: { documentId, ...extra } });
  const open = (content: unknown[]) => sanitizeDoc({ type: "doc", content }, { pictures: true });

  it("keeps a picture as the id of its document and nothing else", () => {
    expect(open([para("Before "), picture(ID), para(" after")])).toEqual({
      type: "doc",
      content: [para("Before "), { type: "picture", attrs: { documentId: ID } }, para(" after")],
    });
  });

  it("writes the id in lower case and drops everything else that came with the node", () => {
    const cleaned = open([
      {
        type: "picture",
        attrs: { documentId: ID.toUpperCase(), src: "https://example.com/x.png", alt: "x", title: "t", width: 10, height: 10 },
        marks: [{ type: "bold" }],
        content: [],
        text: undefined,
      },
    ]);
    expect(cleaned.content).toEqual([{ type: "picture", attrs: { documentId: ID } }]);
    expect(JSON.stringify(cleaned)).not.toContain("example.com");
  });

  it("drops a picture where the place takes none, and that is the usual case", () => {
    const input = { type: "doc", content: [para("Words  as typed "), picture(ID), para("more")] };
    expect(sanitizeDoc(input).content).toEqual([para("Words  as typed "), para("more")]);
    expect(sanitizeDoc(input, {}).content).toEqual([para("Words  as typed "), para("more")]);
    expect(sanitizeDoc(input, { pictures: false }).content).toEqual([para("Words  as typed "), para("more")]);
  });

  it("drops a picture whose id is not an id, and keeps the words around it exactly", () => {
    for (const bad of ["", "abc", `${ID}x`, ` ${ID}`, `/documents/${ID}/file`, 7, null, undefined, { id: ID }, [ID]]) {
      expect(open([para(" one "), picture(bad), para("two  ")]).content).toEqual([para(" one "), para("two  ")]);
    }
    expect(open([{ type: "picture" }, { type: "picture", attrs: null }, para("x")]).content).toEqual([para("x")]);
  });

  it("never keeps an address: an image with any kind of address is dropped, open or not", () => {
    for (const src of [
      "http://example.com/a.png",
      "https://example.com/a.png",
      "data:image/png;base64,AAAA",
      "blob:https://example.com/1234",
      "javascript:alert(1)",
      `/documents/${ID}/file`,
    ]) {
      for (const options of [{ pictures: true }, {}]) {
        const cleaned = sanitizeDoc(
          { type: "doc", content: [para("kept "), { type: "image", attrs: { src, alt: "a", documentId: ID } }, picture(ID, { src }), para(" kept")] },
          options,
        );
        expect(JSON.stringify(cleaned)).not.toContain(src);
        expect(docToText(cleaned)).toBe("kept \n kept".trim());
        expect(cleaned.content.filter((node) => node.type === "image")).toEqual([]);
      }
    }
  });

  it("keeps a picture inside a list item, a checkbox item and a table cell", () => {
    const pic = { type: "picture", attrs: { documentId: ID } };
    const content = [
      { type: "bulletList", content: [{ type: "listItem", content: [para("a"), pic] }] },
      { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [pic] }] },
      { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [pic, para("b")] }] }] },
    ];
    expect(open(content).content).toEqual(content);
  });

  it("keeps a picture only where the editor puts one: dropped inside a line of words, a heading, straight inside a list or a table row, with the words on both sides exactly as typed", () => {
    const pic = picture(ID);
    const text = (words: string) => ({ type: "text", text: words });
    const cleaned = open([
      { type: "paragraph", content: [text("a "), pic, text(" b")] },
      { type: "heading", attrs: { level: 2 }, content: [text("Head"), pic, text("ing")] },
      { type: "bulletList", content: [pic, { type: "listItem", content: [para("item")] }] },
      { type: "table", content: [pic, { type: "tableRow", content: [pic, { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [para("cell")] }] }] },
    ]);
    expect(cleaned.content).toEqual([
      { type: "paragraph", content: [text("a "), text(" b")] },
      { type: "heading", attrs: { level: 2 }, content: [text("Head"), text("ing")] },
      { type: "bulletList", content: [{ type: "listItem", content: [para("item")] }] },
      { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [para("cell")] }] }] },
    ]);
    expect(pictureIds(cleaned)).toEqual([]);
    expect(docToText(cleaned)).toBe("a  b\nHeading\nitem\ncell");
    // Where a block of its own can stand it is kept: the text itself, a list item, a table cell and a table's heading cell.
    const kept = [
      pic,
      { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [para("a"), pic] }] },
      { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", attrs: { colspan: 1, rowspan: 1 }, content: [pic] }, { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [pic] }] }] },
    ];
    expect(open(kept).content).toEqual(kept);
  });

  it("never drops words that were sent inside a picture: they are kept as plain text, and that node is no picture", () => {
    const words = "words inside a picture";
    const asContent = { type: "picture", attrs: { documentId: ID }, content: [{ type: "text", text: words }] };
    const asText = { type: "picture", attrs: { documentId: ID }, text: words };
    const badId = { type: "picture", attrs: { documentId: "nothing" }, content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] };
    for (const node of [asContent, asText, badId]) {
      for (const options of [{ pictures: true }, {}]) {
        const cleaned = sanitizeDoc({ type: "doc", content: [para("before"), node, para("after")] }, options);
        expect(cleaned.content).toEqual([para("before"), para(words), para("after")]);
        expect(docToText(cleaned)).toBe(`before\n${words}\nafter`);
      }
    }
    // The editor's own picture holds none, and is kept as before.
    expect(open([picture(ID)]).content).toEqual([{ type: "picture", attrs: { documentId: ID } }]);
  });

  it("takes the pictures out of a copy for an editor that takes none, and leaves every word and everything else as it is", () => {
    const pic = picture(ID);
    const cell = (content: unknown[]) => ({ type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content });
    const marked = { type: "paragraph", content: [{ type: "text", text: "  two  spaces ", marks: [{ type: "bold" }] }] };
    const doc = {
      type: "doc",
      content: [para("Words before."), pic, marked, { type: "bulletList", content: [{ type: "listItem", content: [para("item"), pic] }] }, { type: "table", content: [{ type: "tableRow", content: [cell([pic]), cell([para("b"), pic])] }] }],
    };
    const before = JSON.stringify(doc);
    expect(withoutPictures(doc)).toEqual({
      type: "doc",
      content: [
        para("Words before."),
        marked,
        { type: "bulletList", content: [{ type: "listItem", content: [para("item")] }] },
        // (A cell that held only a picture gets the empty line the editor needs in it.)
        { type: "table", content: [{ type: "tableRow", content: [cell([{ type: "paragraph" }]), cell([para("b")])] }] },
      ],
    });
    // The copy that was handed in is not touched.
    expect(JSON.stringify(doc)).toBe(before);
    expect(withoutPictures({ type: "doc", content: [pic] })).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    const plain = { type: "doc", content: [para("x"), { type: "paragraph" }] };
    expect(withoutPictures(plain)).toEqual(plain);
    // What is no text at all comes back as nothing, never as an error.
    for (const odd of [null, undefined, "text", 3, [], {}, { type: "doc" }, { type: "paragraph", content: [] }]) expect(withoutPictures(odd)).toBeNull();
  });

  it("names the documents a text shows: each once, in reading order", () => {
    const doc = open([picture(OTHER), para("x"), { type: "bulletList", content: [{ type: "listItem", content: [picture(ID)] }] }, picture(OTHER.toUpperCase())]);
    expect(pictureIds(doc)).toEqual([OTHER, ID]);
    expect(pictureIds(null)).toEqual([]);
    expect(pictureIds(sanitizeDoc({ type: "doc", content: [para(ID)] }, { pictures: true }))).toEqual([]);
    expect(pictureIdOf({ type: "picture", attrs: { documentId: ID.toUpperCase() } })).toBe(ID);
    expect(pictureIdOf({ type: "image", attrs: { documentId: ID } })).toBeNull();
  });

  it("a picture adds no character to the plain text, which holds the words as typed", () => {
    const withPicture = open([para("one"), picture(ID), para("two")]);
    const without = open([para("one"), para("two")]);
    expect(docToText(withPicture)).toBe("one\ntwo");
    expect(docToText(withPicture)).toBe(docToText(without));
    expect(docToText(open([picture(ID)]))).toBe("");
  });

  it("can write the pictures into the plain text for a comparison, each on a line of its own", () => {
    const write = (id: string) => `<${id}>`;
    expect(docToTextWithPictures(open([para("one"), picture(ID), para("two")]), write)).toBe(`one\n<${ID}>\ntwo`);
    expect(docToTextWithPictures(open([picture(ID), picture(OTHER)]), write)).toBe(`<${ID}>\n<${OTHER}>`);
    // Without pictures it is the plain text, whatever would be written.
    const plain = open([para("a  b"), { type: "paragraph" }, { type: "paragraph" }, { type: "paragraph" }, para("c")]);
    expect(docToTextWithPictures(plain, write)).toBe(docToText(plain));
  });

  it("a text that is one picture is not empty; a text with neither words nor a picture is", () => {
    expect(isEmptyDoc(open([picture(ID)]))).toBe(false);
    expect(isEmptyDoc(open([{ type: "paragraph" }, picture(ID), { type: "paragraph" }]))).toBe(false);
    expect(isEmptyDoc(open([{ type: "paragraph" }]))).toBe(true);
    expect(isEmptyDoc(open([para("   ")]))).toBe(true);
    // Where the place takes no pictures the node is gone, and the text is empty.
    expect(isEmptyDoc(sanitizeDoc({ type: "doc", content: [picture(ID)] }))).toBe(true);
    expect(isEmptyDoc(null)).toBe(true);
  });

  it("takes 30 different pictures and refuses the 31st in a sentence", () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const many = (count: number) => Array.from({ length: count }, (_, n) => picture(id(n)));
    expect(MAX_PICTURES).toBe(30);
    expect(pictureIds(open(many(30)))).toHaveLength(30);
    // The same picture many times is one picture.
    expect(open([...many(30), ...many(30)]).content).toHaveLength(60);
    expect(() => open(many(31))).toThrow(AppError);
    expect(() => open(many(31))).toThrow(TOO_MANY_PICTURES);
    expect(TOO_MANY_PICTURES).toBe("That text has more than 30 pictures. Take some out, then save again.");
    // A place that takes none never counts them: they are dropped.
    expect(sanitizeDoc({ type: "doc", content: [para("x"), ...many(31)] }).content).toEqual([para("x")]);
  });
});

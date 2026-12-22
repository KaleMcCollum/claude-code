import { getSchema } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import { EXTENSIONS } from "@/components/RichTextEditor";
import { picturesSetting } from "@/lib/record-fields";
import { withoutPictures } from "@/lib/richtext";

/**
 * What an editor is told about pictures, and what each of its three
 * settings can read. No role the app ships with gets "keep" (an Advisor
 * edits no stored text), so no browser test reaches it: it is pinned here,
 * without a browser. An editor handed a text with a node it does not know
 * opens empty, words and all, which is what "keep" is there to prevent.
 */
// (The editor's file also knows how a file is sent, which reaches code that only runs on the server. Nothing is sent here.)
vi.mock("@/components/records/upload", () => ({ uploadFile: async () => ({ ok: false, error: "not sent in a unit test" }) }));

const ID = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const picture = { type: "picture", attrs: { documentId: ID } };
const withPicture = { type: "doc", content: [para("Words before."), picture, para("Words after.")] };

describe("which pictures setting an editor gets", () => {
  it("someone who may add pictures gets add, wherever the editor opens", () => {
    expect(picturesSetting(true, "stored text")).toBe("add");
    expect(picturesSetting(true, "new text")).toBe("add");
  });

  it("anyone else keeps the pictures of a stored text, and gets none in a text that starts empty", () => {
    expect(picturesSetting(false, "stored text")).toBe("keep");
    expect(picturesSetting(false, "new text")).toBeUndefined();
  });
});

describe("what the editor can read under each setting", () => {
  it("keep and add read a text with a picture and write it back unchanged", () => {
    for (const setting of ["keep", "add"] as const) {
      const schema = getSchema(EXTENSIONS[setting]);
      expect(schema.nodes.picture, setting).toBeDefined();
      const read = schema.nodeFromJSON(withPicture);
      read.check();
      expect(JSON.parse(JSON.stringify(read.toJSON())), setting).toEqual(withPicture);
    }
  });

  it("the editor that takes no pictures does not know the picture, and cannot read a text that holds one", () => {
    const schema = getSchema(EXTENSIONS.none);
    expect(schema.nodes.picture).toBeUndefined();
    expect(() => schema.nodeFromJSON(withPicture)).toThrow();
  });

  it("so a copy with a picture is handed to it with the picture taken out: both lines of words arrive, word for word", () => {
    const schema = getSchema(EXTENSIONS.none);
    const cleaned = withoutPictures(withPicture);
    expect(cleaned).toEqual({ type: "doc", content: [para("Words before."), para("Words after.")] });
    const read = schema.nodeFromJSON(cleaned);
    read.check();
    expect(JSON.parse(JSON.stringify(read.toJSON()))).toEqual(cleaned);
    // A picture alone in a table cell: the cell is still one the editor can read.
    const cell = (content: unknown[]) => ({ type: "tableCell", attrs: { colspan: 1, rowspan: 1, colwidth: null }, content });
    const table = withoutPictures({ type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [cell([picture]), cell([para("b")])] }] }] });
    schema.nodeFromJSON(table).check();
  });

  it("only the editor that adds pictures has the line for one that is being sent", () => {
    const names = (setting: "none" | "keep" | "add") => EXTENSIONS[setting].map((extension) => extension.name);
    expect(names("add")).toContain("sendingPicture");
    expect(names("keep")).not.toContain("sendingPicture");
    expect(names("none")).not.toContain("sendingPicture");
  });
});

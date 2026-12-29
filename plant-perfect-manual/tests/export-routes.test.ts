import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog } from "@/db/schema";
import { EXPORT_PROBLEMS, ExportProblem, characterSentence } from "@/lib/export/problems";
import { EXPORT_NOT_FROM_THE_APP, MOST_TICKS_KEPT, exportPageAfter, fromOwnForm, handbookPageAfter, problemSentence } from "@/lib/export/request";
import { addHandbook, removeHandbook } from "@/lib/handbooks";
import { addNote, sortNote } from "@/lib/notes";
import { saveOfficial } from "@/lib/official";
import type { Actor } from "@/lib/permissions";
import { archiveSection, createSection, loadTree } from "@/lib/sections";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { docOf, openPdf, openWord, p, sectionId } from "./helpers/export";
import { withTestFiles } from "./helpers/files";

/**
 * The two addresses that answer with an exported file. Neither is behind a
 * layout, so each checks the sign-in itself; these tests call them the way
 * the framework does, with a request, as a browser sends a plain form.
 * The signed-in person is stood in for, as in tests/document-routes.test.ts.
 * Everything else is the real thing.
 */
const signedIn: { actor: Actor | null } = { actor: null };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, refresh: () => {} }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));

const { POST: exportFile } = await import("@/app/(app)/export/file/route");
const { POST: handbookFile } = await import("@/app/(app)/export/handbook/[id]/file/route");

withTestDatabase();
withTestFiles();

const SITE = "http://localhost:3111";
const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

let kale: Actor;
let karen: Actor;
let wages: string;
let hiring: string;
let people: string;
let handbook: string;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  [people, wages, hiring] = await Promise.all(["People", "Wages", "Hiring"].map(sectionId));
  await saveOfficial(kale, wages, docOf(p("Marker ROUTE-WAGES")));
  await saveOfficial(kale, hiring, docOf(p("Marker ROUTE-HIRING \u6F22")));
  const { id } = await addNote(kale, { body: docOf(p("Marker ROUTE-NOTE")) });
  await sortNote(kale, id, await asSystem((db) => loadTree(db)), { sectionIds: [wages], businessTag: null, sorted: true });
  handbook = (await addHandbook(kale, { title: "Made-up handbook", sectionIds: [wages] })).id;
});
beforeEach(() => {
  signedIn.actor = kale;
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Fields = [string, string][];
/** A plain form as a browser sends it from a page of the app, with `headers` changed or (given as null) left out. */
function form(path: string, fields: Fields, headers: Record<string, string | null> = {}): Request {
  // (What a browser sends with a plain form under the app's "pass no address on" rule.)
  const all: Record<string, string | null> = { origin: "null", "sec-fetch-site": "same-origin", host: "localhost:3111", ...headers };
  const kept = Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== null));
  return new Request(`${SITE}${path}`, { method: "POST", body: new URLSearchParams(fields), headers: kept });
}
const exporting = (fields: Fields, headers: Record<string, string | null> = {}) => exportFile(form("/export/file", fields, headers));
const handbookTo = (id: string, fields: Fields, headers: Record<string, string | null> = {}) =>
  handbookFile(form(`/export/handbook/${id}/file`, fields, headers), { params: Promise.resolve({ id }) });
const bytesOf = async (response: Response) => Buffer.from(await response.arrayBuffer());
const logCount = async () => (await asSystem((db) => db.select({ id: activityLog.id }).from(activityLog))).length;

describe("POST /export/file", () => {
  it("answers with the file as a download that nothing may keep, under the section's name", async () => {
    const before = await logCount();
    const response = await exporting([["s", wages], ["format", "word"]]);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(WORD);
    expect(response.headers.get("content-disposition")).toBe(`attachment; filename="2.1-Wages.docx"; filename*=UTF-8''2.1-Wages.docx`);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const word = await openWord(await bytesOf(response));
    expect(word.words).toContain("Marker ROUTE-WAGES");
    expect(word.words).not.toContain("ROUTE-NOTE");

    const pdf = await exporting([["s", wages], ["s", people], ["format", "pdf"]]);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toContain('filename="2-People.pdf"');
    expect((await openPdf(await bytesOf(pdf))).pages.join(" ")).toContain("Marker ROUTE-WAGES");
    // Not a line in the activity log: an export changes nothing.
    expect(await logCount()).toBe(before);
  });

  it("has discussion only when the box sent exactly its own value", async () => {
    const withIt = await exporting([["s", wages], ["format", "word"], ["discussion", "yes"]]);
    expect(withIt.headers.get("content-disposition")).toContain('filename="2.1-Wages-internal.docx"');
    expect((await openWord(await bytesOf(withIt))).words).toContain("Marker ROUTE-NOTE");
    for (const value of ["no", "on", "true", "1", "YES", ""]) {
      const without = await exporting([["s", wages], ["format", "word"], ["discussion", value]]);
      expect(without.headers.get("content-disposition"), value).toContain('filename="2.1-Wages.docx"');
      expect((await openWord(await bytesOf(without))).words, value).not.toContain("ROUTE-NOTE");
    }
  });

  it("an Advisor gets the file too", async () => {
    signedIn.actor = karen;
    const response = await exporting([["s", wages], ["format", "pdf"], ["discussion", "yes"]]);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain('filename="2.1-Wages-internal.pdf"');
  });

  it("someone signed out is sent to the Export page (which asks for the sign-in), and no file is made", async () => {
    signedIn.actor = null;
    const response = await exporting([["s", wages], ["format", "word"]]);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/export");
    expect(await response.text()).toBe("");
  });

  it("someone who may read nothing is told so, and gets no file", async () => {
    signedIn.actor = { ...karen, permissions: [] };
    const response = await exporting([["s", wages], ["format", "word"]]);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("You don't have permission to do that.");
  });

  it("takes a form only from a page of this app", async () => {
    const refused = async (headers: Record<string, string | null>) => {
      const response = await exporting([["s", wages], ["format", "word"]], headers);
      expect(response.headers.get("content-disposition"), JSON.stringify(headers)).toBeNull();
      return [response.status, await response.text()];
    };
    const elsewhere: Record<string, string | null>[] = [
      { origin: "https://elsewhere.example" },
      { origin: "https://elsewhere.example", "sec-fetch-site": "same-origin" },
      { origin: "null", "sec-fetch-site": "cross-site" },
      { origin: "null", "sec-fetch-site": "same-site" },
      { origin: "null", "sec-fetch-site": "none" },
      { origin: "null", "sec-fetch-site": null },
      { origin: null, "sec-fetch-site": null },
      { origin: SITE, host: "other.example" },
    ];
    for (const headers of elsewhere) {
      expect(await refused(headers), JSON.stringify(headers)).toEqual([403, EXPORT_NOT_FROM_THE_APP]);
    }
    // A browser that names the page's site is taken at its word, as for the app's other requests.
    expect((await exporting([["s", wages], ["format", "word"]], { origin: SITE, "sec-fetch-site": null })).status).toBe(200);
    expect((await exporting([["s", wages], ["format", "word"]], { origin: "https://manual.example", "x-forwarded-host": "manual.example" })).status).toBe(200);
    expect(fromOwnForm(new Request(SITE, { method: "POST", headers: { "sec-fetch-site": "same-origin" } }))).toBe(true);
  });

  it("sends the person back to the Export page with the reason as a code, and their ticks and file type, never the discussion box", async () => {
    const back = async (fields: Fields) => {
      const response = await exporting(fields);
      expect(response.status, JSON.stringify(fields)).toBe(303);
      expect(response.headers.get("content-disposition")).toBeNull();
      return response.headers.get("location");
    };
    expect(await back([["format", "pdf"]])).toBe("/export?problem=none&format=pdf");
    expect(await back([["s", wages], ["s", NO_SUCH_ID], ["format", "word"], ["discussion", "yes"]])).toBe(`/export?problem=gone&s=${wages}&s=${NO_SUCH_ID}&format=word`);
    expect(await back([["s", "not-an-id"], ["s", wages.toUpperCase()], ["format", "word"]])).toBe(`/export?problem=gone&s=${wages}&format=word`);
    const old = await createSection(kale, { title: "Made-up archived", parentId: null });
    await archiveSection(kale, old);
    expect(await back([["s", old], ["format", "pdf"]])).toBe(`/export?problem=gone&s=${old}&format=pdf`);
    // A file type there is not: could not be made, and no type is carried back.
    expect(await back([["s", wages], ["format", "html"]])).toBe(`/export?problem=failed&s=${wages}`);
    expect(await back([["s", wages]])).toBe(`/export?problem=failed&s=${wages}`);
    // A character a PDF cannot draw: which section and which character, as an id and a number.
    expect(await back([["s", hiring], ["format", "pdf"]])).toBe(`/export?problem=character&at=${hiring}&char=6f22&s=${hiring}&format=pdf`);
    // More than one file may hold: too many ticks to carry back.
    const many: Fields = Array.from({ length: 201 }, (_, i) => ["s", `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`]);
    expect(await back([...many, ["format", "word"]])).toBe("/export?problem=too_many&format=word");
  });

  it("something unexpected is 'could not be made', written down for whoever looks after the app, and never shown", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = new Request(`${SITE}/export/file`, {
      method: "POST",
      body: "not a form",
      headers: { origin: SITE, host: "localhost:3111", "content-type": "application/json" },
    });
    const response = await exportFile(broken);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/export?problem=failed");
    expect(said).toHaveBeenCalledTimes(1);
    // An expected refusal is not written down as an error.
    await exporting([["format", "pdf"]]);
    expect(said).toHaveBeenCalledTimes(1);
  });
});

describe("POST /export/handbook/[id]/file", () => {
  it("answers with the handbook's file under its title, for an Owner", async () => {
    const response = await handbookTo(handbook, [["format", "word"]]);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(WORD);
    expect(response.headers.get("content-disposition")).toContain('attachment; filename="Made-up-handbook.docx"');
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await openWord(await bytesOf(response))).words).toContain("Marker ROUTE-WAGES");
    expect((await handbookTo(handbook, [["format", "pdf"]])).headers.get("content-type")).toBe("application/pdf");
    // Nothing a form sends can put discussion into a handbook.
    const tried = await handbookTo(handbook, [["format", "word"], ["discussion", "yes"]]);
    expect(tried.headers.get("content-disposition")).toContain('filename="Made-up-handbook.docx"');
    expect((await openWord(await bytesOf(tried))).words).not.toContain("ROUTE-NOTE");
  });

  it("is refused for an Advisor, for someone signed out, and for a form from elsewhere", async () => {
    signedIn.actor = karen;
    const advisor = await handbookTo(handbook, [["format", "word"]]);
    expect([advisor.status, await advisor.text()]).toEqual([403, "You don't have permission to do that."]);
    signedIn.actor = null;
    const out = await handbookTo(handbook, [["format", "word"]]);
    expect([out.status, out.headers.get("location")]).toEqual([303, "/export/handbook"]);
    signedIn.actor = kale;
    const elsewhere = await handbookTo(handbook, [["format", "word"]], { origin: "https://elsewhere.example" });
    expect([elsewhere.status, await elsewhere.text()]).toEqual([403, EXPORT_NOT_FROM_THE_APP]);
  });

  it("sends the person back to the handbook's page with the reason, or to the list when the handbook is not there", async () => {
    const back = async (id: string, fields: Fields) => {
      const response = await handbookTo(id, fields);
      expect(response.status).toBe(303);
      return response.headers.get("location");
    };
    expect(await back(handbook, [["format", "html"]])).toBe(`/export/handbook/${handbook}?problem=failed`);
    expect(await back(handbook, [])).toBe(`/export/handbook/${handbook}?problem=failed`);
    expect(await back(NO_SUCH_ID, [["format", "word"]])).toBe("/export/handbook?problem=no_handbook");
    expect(await back("not-an-id", [["format", "word"]])).toBe("/export/handbook?problem=no_handbook");
    const removed = (await addHandbook(kale, { title: "Made-up removed", sectionIds: [wages] })).id;
    await removeHandbook(kale, removed);
    expect(await back(removed, [["format", "word"]])).toBe("/export/handbook?problem=no_handbook");

    await saveOfficial(kale, people, docOf(p("Marker \u6F22")));
    const odd = (await addHandbook(kale, { title: "Made-up odd", sectionIds: [people] })).id;
    expect(await back(odd, [["format", "pdf"]])).toBe(`/export/handbook/${odd}?problem=character&at=${people}&char=6f22`);
    expect((await handbookTo(odd, [["format", "word"]])).status).toBe(200);
    const oddTitle = (await addHandbook(kale, { title: "Made-up \u6F22", sectionIds: [wages] })).id;
    expect(await back(oddTitle, [["format", "pdf"]])).toBe(`/export/handbook/${oddTitle}?problem=character&char=6f22`);
  });
});

describe("the reason in a page's address", () => {
  const names = (id: string) => (id === "11111111-1111-4111-8111-111111111111" ? "2.1 Made-up" : null);
  const AT = "11111111-1111-4111-8111-111111111111";

  it("is shown as the app's own fixed sentence for its code", () => {
    for (const code of ["none", "gone", "too_many", "failed", "nothing", "no_handbook"] as const) {
      expect(problemSentence({ problem: code }, names)).toBe(EXPORT_PROBLEMS[code]);
    }
    expect(problemSentence({}, names)).toBeNull();
    expect(problemSentence({ problem: "made-up" }, names)).toBeNull();
    expect(problemSentence({ problem: ["none", "gone"] }, names)).toBeNull();
    expect(problemSentence({ problem: "toString" }, names)).toBeNull();
  });

  it("names the section and the character from what the page itself read: no words are ever taken from the address", () => {
    expect(problemSentence({ problem: "character", at: AT, char: "6f22" }, names)).toBe(characterSentence("2.1 Made-up", "\u6F22"));
    expect(problemSentence({ problem: "character", at: AT.toUpperCase(), char: "1f9ea" }, names)).toBe(characterSentence("2.1 Made-up", "\u{1F9EA}"));
    expect(problemSentence({ problem: "character", char: "6f22" }, names, "Made-up title")).toBe(characterSentence("Made-up title", "\u6F22"));
    // Anything that does not add up is the plain "could not be made".
    for (const query of [
      { at: "22222222-2222-4222-8222-222222222222", char: "6f22" },
      { at: "Press here to win", char: "6f22" },
      { at: AT, char: "" },
      { at: AT },
      { at: AT, char: "zz" },
      { at: AT, char: "1b" },
      { at: AT, char: "85" },
      { at: AT, char: "d800" },
      { at: AT, char: "110000" },
      { at: AT, char: "6f22 and more words" },
      { at: AT, char: ["6f22", "6f23"] },
    ]) {
      expect(problemSentence({ problem: "character", ...query }, names), JSON.stringify(query)).toBe(EXPORT_PROBLEMS.failed);
    }
  });

  it("carries ticks back only while the address stays short", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`);
    const address = (count: number) => exportPageAfter(new ExportProblem("failed"), { sectionIds: ids(count), discussion: true, format: "pdf" });
    expect(address(MOST_TICKS_KEPT).split("&s=")).toHaveLength(MOST_TICKS_KEPT + 1);
    expect(address(MOST_TICKS_KEPT).length).toBeLessThan(6000);
    expect(address(MOST_TICKS_KEPT + 1)).toBe("/export?problem=failed&format=pdf");
    expect(address(3)).not.toContain("discussion");
    // The same section ticked twice is carried once; a file sent as a tick is not carried.
    expect(exportPageAfter(new ExportProblem("none"), { sectionIds: [AT, AT.toUpperCase(), new Blob(["x"]), 7], discussion: false, format: null })).toBe(
      `/export?problem=none&s=${AT}`,
    );
    expect(handbookPageAfter(new ExportProblem("nothing"), AT.toUpperCase())).toBe(`/export/handbook/${AT}?problem=nothing`);
    expect(handbookPageAfter(new ExportProblem("failed"), "../../settings")).toBe("/export/handbook?problem=no_handbook");
  });
});

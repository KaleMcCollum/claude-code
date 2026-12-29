import { readFile } from "node:fs/promises";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem, getDb } from "@/db/client";
import { loginTokens } from "@/db/schema";
import { FULL_EXPORT_FAILED, FULL_EXPORT_PROBLEM, buildArchive } from "@/lib/archive";
import { EXPORT_NOT_FROM_THE_APP } from "@/lib/export/request";
import { addNote } from "@/lib/notes";
import { saveOfficial } from "@/lib/official";
import type { Actor } from "@/lib/permissions";
import { centralDateKey } from "@/lib/time";
import { archivesLeftBehind as temporaryFiles, everything, tableNames, withOwnTempFolder } from "./helpers/archive";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { addPicture, docOf, p, picture, sectionId, tinyPicture, unzip } from "./helpers/export";
import { withTestFiles } from "./helpers/files";

/**
 * "Download a full export" in Settings. The address is not behind a
 * layout, so it checks everything itself; it is called here the way the
 * framework calls it, with a request, as a browser sends a plain form.
 * The signed-in person is stood in for; everything else is the real thing.
 */
const signedIn: { actor: Actor | null } = { actor: null };
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));

const { POST } = await import("@/app/settings/export/route");

withTestDatabase();
withTestFiles();
withOwnTempFolder();

const SITE = "http://localhost:3111";
const asked = (headers: Record<string, string> = { origin: "null", "sec-fetch-site": "same-origin" }) =>
  POST(new Request(`${SITE}/settings/export`, { method: "POST", headers: { host: "localhost:3111", ...headers } }));

let kale: Actor;
let karen: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  const chart = await addPicture(kale, "Made-up chart.png", await tinyPicture("png"));
  await saveOfficial(kale, await sectionId("Wages"), docOf(p("Marker FULL-EXPORT-OFFICIAL"), picture(chart)));
  await addNote(kale, { body: docOf(p("Marker FULL-EXPORT-NOTE")) });
  await asSystem((db) => db.insert(loginTokens).values({ userId: kale.id, tokenHash: "made-up-hash-for-the-full-export", kind: "login", expiresAt: new Date(Date.now() + 60_000) }));
});
beforeEach(() => {
  signedIn.actor = kale;
});

describe("the full export", () => {
  it("gives an Owner one .zip with every record as readable files and the uploaded files, and no sign-in secret", async () => {
    const response = await asked();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain(`filename="plant-perfect-export-${centralDateKey()}.zip"`);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(response.headers.get("content-length")).toBe(String(bytes.length));
    const entries = await unzip(bytes);
    const names = [...entries.keys()];
    expect(names).toEqual(expect.arrayContaining(["README.txt", "manifest.json", "data/notes.json", "data/official_versions.json", "data/users.json"]));
    expect(names.filter((name) => name.startsWith("files/"))).toHaveLength(1);
    expect(names.join("\n")).not.toMatch(/sessions|login_tokens|system_flags/);
    expect(entries.get("data/notes.json")!.toString("utf8")).toContain("Marker FULL-EXPORT-NOTE");
    expect(entries.get("README.txt")!.toString("utf8")).toContain("holds no sign-in links");
    for (const [name, content] of entries) expect(content.toString("latin1").includes("made-up-hash-for-the-full-export"), name).toBe(false);
    // The temporary file is gone once the download has ended.
    await vi.waitFor(async () => expect(await temporaryFiles()).toEqual([]));
  });

  it("changes nothing: every row of every table and the activity log are the same afterwards", async () => {
    const db = await getDb();
    const names = await tableNames(db);
    const before = await everything(db, names);
    await (await asked()).arrayBuffer();
    const archive = await buildArchive();
    await archive.cleanup();
    expect(await everything(db, names)).toEqual(before);
    expect(before.activity_log.length).toBeGreaterThan(1);
  });

  it("is for Owners only", async () => {
    signedIn.actor = karen;
    const response = await asked();
    expect([response.status, await response.text()]).toEqual([403, "You don't have permission to do that."]);
    expect(response.headers.get("content-disposition")).toBeNull();
    // (Deciding is by the permission for Settings, not by the role's name.)
    signedIn.actor = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "settings") };
    expect((await asked()).status).toBe(403);
  });

  it("sends someone signed out to the sign-in, and takes the form only from a page of this app", async () => {
    signedIn.actor = null;
    const out = await asked();
    expect([out.status, out.headers.get("location")]).toEqual([303, "/settings"]);
    signedIn.actor = kale;
    for (const headers of [{ origin: "https://elsewhere.example" }, { origin: "null", "sec-fetch-site": "cross-site" }, { origin: "null" }, {}] as Record<string, string>[]) {
      const response = await asked(headers);
      expect([response.status, await response.text()], JSON.stringify(headers)).toEqual([403, EXPORT_NOT_FROM_THE_APP]);
    }
    expect(await temporaryFiles()).toEqual([]);
  });

  it("when it cannot be made, sends the person back to Settings with a code, and Settings has the sentence for it", async () => {
    // (Nowhere to make the temporary file: the archive cannot be built.)
    const tmp = process.env.TMPDIR;
    process.env.TMPDIR = "/made-up/not-a-folder";
    try {
      const response = await asked();
      expect([response.status, response.headers.get("location")]).toEqual([303, "/settings?problem=full_export"]);
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(await response.text()).toBe("");
    } finally {
      process.env.TMPDIR = tmp;
    }
    expect(FULL_EXPORT_PROBLEM).toEqual({ name: "problem", value: "full_export" });
    expect(FULL_EXPORT_FAILED).toBe("The full export could not be made. Nothing in the manual was changed. Try again.");
    // The Settings page shows that sentence for exactly this code.
    const page = await readFile("src/app/settings/page.tsx", "utf8");
    expect(page).toContain("params[FULL_EXPORT_PROBLEM.name] === FULL_EXPORT_PROBLEM.value");
    expect(page).toContain("{FULL_EXPORT_FAILED}</ProblemNotice>");
  });

  it("says in its own read-me what the record files are for, and promises nothing a spreadsheet program cannot do", async () => {
    const entries = await unzip(new Uint8Array(await (await asked()).arrayBuffer()));
    const readme = entries.get("README.txt")!.toString("utf8").replace(/\s+/g, " ");
    expect(readme).toContain("Any text editor opens them. They are meant for keeping, and for moving the manual to another program, not for reading in a spreadsheet.");
    expect(readme).not.toContain("can import");
  });
});

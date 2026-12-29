import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog } from "@/db/schema";
import { recordDocument, removeDocument, restoreDocument } from "@/lib/documents";
import type { Actor } from "@/lib/permissions";
import { DEFAULT_SETTINGS, LOGO_NOT_A_PICTURE, LOGO_NOT_FOUND, loadExportLogo, loadSettings, saveExportSettings } from "@/lib/settings";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { addPicture, tinyPicture } from "./helpers/export";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

let kale: Actor;
let karen: Actor;

const settingLines = async () =>
  (await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.action, "setting.changed")))).map((line) => line.summary);

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
});

describe("export defaults", () => {
  it("start as Word and the built-in logo, and hold no choice about discussion at all", async () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ exportFileType: "word", exportLogoDocumentId: null });
    const settings = await asSystem((db) => loadSettings(db));
    expect(settings).toMatchObject({ exportFileType: "word", exportLogoDocumentId: null });
    // Discussion in an export is ticked on the Export page each time: there is nothing to pre-tick it with.
    expect(Object.keys(settings).filter((key) => /discussion|internal/i.test(key))).toEqual([]);
    expect(await asSystem((db) => loadExportLogo(db))).toEqual({ chosen: false, picture: null });
  });

  it("are changed by an Owner, each change with its line in the activity log; the same again changes nothing", async () => {
    expect(await saveExportSettings(kale, { fileType: "pdf", logoDocumentId: null })).toEqual({ changed: true });
    expect((await asSystem((db) => loadSettings(db))).exportFileType).toBe("pdf");
    expect(await settingLines()).toEqual(["Set the file type chosen first on the Export page to PDF"]);
    expect(await saveExportSettings(kale, { fileType: "pdf", logoDocumentId: null })).toEqual({ changed: false });
    expect(await settingLines()).toHaveLength(1);

    const logo = await addPicture(kale, "Made-up logo.png", await tinyPicture("png"));
    expect(await saveExportSettings(kale, { fileType: "pdf", logoDocumentId: logo.toUpperCase() })).toEqual({ changed: true });
    expect((await asSystem((db) => loadSettings(db))).exportLogoDocumentId).toBe(logo);
    expect((await asSystem((db) => loadExportLogo(db))).picture).toMatchObject({ id: logo, name: "Made-up logo.png", kind: "png" });
    expect((await settingLines()).at(-1)).toBe("Set the logo on exports to an uploaded picture");

    // The picture is removed from Documents later: the built-in logo is used again, and Settings can say so.
    await removeDocument(kale, logo);
    expect(await asSystem((db) => loadExportLogo(db))).toEqual({ chosen: true, picture: null });
    await restoreDocument(kale, logo);
    expect((await asSystem((db) => loadExportLogo(db))).picture?.id).toBe(logo);

    expect(await saveExportSettings(kale, { fileType: "word", logoDocumentId: null })).toEqual({ changed: true });
    expect(await asSystem((db) => loadExportLogo(db))).toEqual({ chosen: false, picture: null });
    expect((await settingLines()).slice(-2).sort()).toEqual([
      "Set the file type chosen first on the Export page to Word",
      "Set the logo on exports back to the Plant Perfect logo",
    ]);
  });

  it("take only a file type there is and a logo that is a picture in Documents", async () => {
    const before = await asSystem((db) => loadSettings(db));
    const lines = await settingLines();
    for (const input of [
      { fileType: "html", logoDocumentId: null },
      { fileType: undefined, logoDocumentId: null },
      { fileType: "word", logoDocumentId: "not-an-id" },
      { fileType: "word", logoDocumentId: 7 },
      { fileType: "word", logoDocumentId: undefined },
    ]) {
      await expect(saveExportSettings(kale, input)).rejects.toThrow("The export choices could not be read, so nothing was saved. Reload the page and try again.");
    }
    await expect(saveExportSettings(kale, { fileType: "word", logoDocumentId: "11111111-1111-4111-8111-111111111111" })).rejects.toThrow(LOGO_NOT_FOUND);
    const pdf = await recordDocument(kale, { key: await storeFile(sampleFile.pdf()), name: "Made-up paper.pdf" });
    await expect(saveExportSettings(kale, { fileType: "word", logoDocumentId: pdf.id })).rejects.toThrow(LOGO_NOT_A_PICTURE);
    const removed = await addPicture(kale, "Made-up old logo.png", await tinyPicture("png"));
    await removeDocument(kale, removed);
    // (Refused together with a change of file type: nothing of that press is saved.)
    await expect(saveExportSettings(kale, { fileType: "pdf", logoDocumentId: removed })).rejects.toThrow(LOGO_NOT_FOUND);
    expect(await asSystem((db) => loadSettings(db))).toEqual(before);
    expect(await settingLines()).toEqual(lines);
  });

  it("cannot be changed by an Advisor, by the rules or at the database", async () => {
    const before = await asSystem((db) => loadSettings(db));
    await expect(saveExportSettings(karen, { fileType: "pdf", logoDocumentId: null })).rejects.toThrow("You don't have permission to do that.");
    await expect(saveExportSettings({ ...karen, permissions: kale.permissions }, { fileType: "pdf", logoDocumentId: null })).rejects.toThrow();
    expect(await asSystem((db) => loadSettings(db))).toEqual(before);
  });
});

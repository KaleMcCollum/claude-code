import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { asSystem } from "@/db/client";
import { activityLog, aiActions, documentLinks, documents } from "@/db/schema";
import { type Ai, AiUnavailable, type UploadInput } from "@/lib/ai/shapes";
import { suggestForDocument } from "@/lib/ai/upload";
import { recordDocument, removeDocument } from "@/lib/documents";
import type { Actor } from "@/lib/permissions";
import { countingAi, sectionId, setAi } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

let kale: Actor;
beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  await setAi(kale, true);
});

async function upload(name: string, bytes: Uint8Array): Promise<string> {
  return (await recordDocument(kale, { key: await storeFile(bytes), name })).id;
}

function lookingAi(answer: (input: UploadInput) => unknown) {
  const { ai } = countingAi();
  const sent: UploadInput[] = [];
  const looking: Ai = {
    ...ai,
    async lookAtUpload(input) {
      sent.push(input);
      return { json: await answer(input), model: "test" };
    },
  };
  return { ai: looking, sent };
}

const everything = async () =>
  JSON.stringify(await asSystem(async (db) => [await db.select().from(documents), await db.select().from(documentLinks), await db.select().from(aiActions), await db.select().from(activityLog)]));

describe("the AI's suggestion for an uploaded file", () => {
  it("suggests a section and says when it looks like a quote, and saves nothing", async () => {
    const id = await upload("Fence quote.pdf", sampleFile.pdf());
    const signage = await sectionId("Signage");
    const before = await everything();
    const looking = lookingAi(() => ({ section: signage, looks_like_quote: true }));
    const suggestion = await suggestForDocument(kale, id, { ai: looking.ai });
    expect(suggestion?.looksLikeQuote).toBe(true);
    expect(suggestion?.section?.id).toBe(signage);
    expect(suggestion?.section?.label.endsWith(" Signage")).toBe(true);
    expect(await everything()).toBe(before);

    // The file goes with it, and nothing else about it: its name, a plain word for its kind, the sections.
    const [input] = looking.sent;
    expect(input.file).toEqual({ name: "Fence quote.pdf", kind: "PDF" });
    expect(input.attachment?.mediaType).toBe("application/pdf");
    expect(Buffer.from(input.attachment!.base64, "base64").equals(Buffer.from(sampleFile.pdf()))).toBe(true);
    expect(Object.keys(input).sort()).toEqual(["attachment", "file", "sections"]);
  });

  it("sends only the name of a file the AI cannot look at", async () => {
    const id = await upload("Plant list.csv", new TextEncoder().encode("plant,price\nfern,12\n"));
    const looking = lookingAi(() => ({ section: null, looks_like_quote: false }));
    expect(await suggestForDocument(kale, id, { ai: looking.ai })).toBeNull();
    expect(looking.sent[0].attachment).toBeNull();
    expect(looking.sent[0].file.name).toBe("Plant list.csv");
  });

  it("answers with the stand-in as the browser test uses it", async () => {
    const quote = await upload("Mulch quote.png", sampleFile.png());
    const suggestion = await suggestForDocument(kale, quote, { ai: countingAi().ai });
    expect(suggestion?.looksLikeQuote).toBe(true);
    expect(suggestion?.section).not.toBeNull();
  });

  it("gives nothing at all when the AI fails, names a section that was not sent, or the document is gone", async () => {
    const id = await upload("Plan.pdf", sampleFile.pdf());
    const before = await everything();
    const down = lookingAi(() => {
      throw new AiUnavailable("connection");
    });
    expect(await suggestForDocument(kale, id, { ai: down.ai })).toBeNull();
    const wrong = lookingAi(() => ({ section: "00000000-0000-4000-8000-000000000000", looks_like_quote: false }));
    expect(await suggestForDocument(kale, id, { ai: wrong.ai })).toBeNull();
    expect(wrong.sent).toHaveLength(2);
    expect(await everything()).toBe(before);

    const counting = countingAi();
    expect(await suggestForDocument(kale, "not-an-id", { ai: counting.ai })).toBeNull();
    await removeDocument(kale, id);
    expect(await suggestForDocument(kale, id, { ai: counting.ai })).toBeNull();
    expect(counting.calls()).toBe(0);
  });

  it("is refused to an Advisor, and sends nothing while AI is off", async () => {
    const id = await upload("Sign.png", sampleFile.png());
    const counting = countingAi();
    const advisor = await insertUser("Dana", "dana@example.com", "advisor");
    await expect(suggestForDocument(advisor, id, { ai: counting.ai })).rejects.toThrow("You don't have permission");
    await setAi(kale, false);
    try {
      expect(await suggestForDocument(kale, id, { ai: counting.ai })).toBeNull();
    } finally {
      await setAi(kale, true);
    }
    expect(counting.calls()).toBe(0);
  });
});

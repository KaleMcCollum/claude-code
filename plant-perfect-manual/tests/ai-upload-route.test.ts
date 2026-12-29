import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog, aiActions, documentLinks, documents } from "@/db/schema";
import { recordDocument } from "@/lib/documents";
import type { Actor } from "@/lib/permissions";
import { setAi } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

/**
 * The address the Documents page asks for the AI's suggestion about a file
 * added just now. It is a route and not a button's action, so that the
 * wait for the AI never holds up the person's next press; nothing a layout
 * or the framework checks for an action applies to it, so it checks
 * everything itself. Called here the way the framework calls it, with a
 * request. The AI is the stand-in (set for this test's own process only);
 * nothing can reach a real service.
 */
const signedIn: { actor: Actor | null } = { actor: null };
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));

const { POST } = await import("@/app/(app)/ai/upload-suggestion/route");

withTestDatabase();
withTestFiles();

const SITE = "http://localhost:3111";
let kale: Actor;
let karen: Actor;
let quote: string;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  await setAi(kale, true);
  quote = (await recordDocument(kale, { key: await storeFile(sampleFile.png()), name: "Gravel quote.png" })).id;
});
beforeEach(() => {
  signedIn.actor = kale;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.AI_FAKE = "1";
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in tests"))));
});
afterEach(() => {
  delete process.env.AI_FAKE;
  vi.unstubAllGlobals();
});

function asking(body: unknown, headers: Record<string, string> = { origin: SITE, host: "localhost:3111" }): Request {
  return new Request(`${SITE}/ai/upload-suggestion`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const answerOf = async (response: Response) => [response.status, await response.json()];
const everything = async () =>
  JSON.stringify(await asSystem(async (db) => [await db.select().from(documents), await db.select().from(documentLinks), await db.select().from(aiActions), await db.select().from(activityLog)]));

describe("the address that asks the AI about an uploaded file", () => {
  it("hands an Owner the suggestion, and saves nothing", async () => {
    const before = await everything();
    const [status, answer] = await answerOf(await POST(asking({ documentId: quote })));
    expect(status).toBe(200);
    expect(answer.suggestion.looksLikeQuote).toBe(true);
    expect(Object.keys(answer.suggestion.section).sort()).toEqual(["id", "label"]);
    expect(await everything()).toBe(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers nothing to someone signed out, to an Advisor, and to a request that is not from a page of the app", async () => {
    const NOTHING = { suggestion: null };
    signedIn.actor = null;
    expect(await answerOf(await POST(asking({ documentId: quote })))).toEqual([401, NOTHING]);
    signedIn.actor = karen;
    expect(await answerOf(await POST(asking({ documentId: quote })))).toEqual([403, NOTHING]);
    signedIn.actor = kale;
    expect(await answerOf(await POST(asking({ documentId: quote }, { host: "localhost:3111" })))).toEqual([403, NOTHING]);
    expect(await answerOf(await POST(asking({ documentId: quote }, { origin: "http://elsewhere.example", host: "localhost:3111" })))).toEqual([403, NOTHING]);
  });

  it("answers 'no suggestion', never an error, for anything it cannot read, and while AI is off", async () => {
    const NOTHING = [200, { suggestion: null }];
    expect(await answerOf(await POST(asking("not json")))).toEqual(NOTHING);
    expect(await answerOf(await POST(asking(null)))).toEqual(NOTHING);
    expect(await answerOf(await POST(asking({ documentId: 7 })))).toEqual(NOTHING);
    expect(await answerOf(await POST(asking({ documentId: "not-an-id" })))).toEqual(NOTHING);
    await setAi(kale, false);
    try {
      expect(await answerOf(await POST(asking({ documentId: quote })))).toEqual(NOTHING);
    } finally {
      await setAi(kale, true);
    }
    delete process.env.AI_FAKE;
    expect(await answerOf(await POST(asking({ documentId: quote })))).toEqual(NOTHING);
  });
});

import { asSystem } from "@/db/client";
import { FakeAi } from "@/lib/ai/fake";
import type { Ai, AiAnswer, SortAnswer, SortInput } from "@/lib/ai/shapes";
import type { Actor } from "@/lib/permissions";
import type { RichDoc } from "@/lib/richtext";
import { flattenTree, loadTree } from "@/lib/sections";
import { saveAiSettings } from "@/lib/settings";

/** Helpers for the tests of the AI features. Nothing here can reach a real service. */

export function doc(...paragraphs: string[]): RichDoc {
  return {
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  };
}

export async function sectionId(title: string): Promise<string> {
  const node = flattenTree(await asSystem((db) => loadTree(db))).find((n) => n.title === title);
  if (!node) throw new Error(`No section called ${title}`);
  return node.id;
}

export async function setAi(owner: Actor, aiOn: boolean, aiSortAuto = true): Promise<void> {
  await saveAiSettings(owner, { aiOn, aiSortAuto });
}

export const NOTHING: SortAnswer = { sections: [], business: null, todos: [], new_section: null, decision: null };

/**
 * An AI for tests that counts every call and remembers what it was sent.
 * It answers as the test stand-in does, or as `answer` says.
 */
export function countingAi(answer?: (input: SortInput, call: number) => unknown | Promise<unknown>) {
  const fake = new FakeAi();
  const sent: SortInput[] = [];
  let others = 0;
  const ai: Ai = {
    async sortNote(input): Promise<AiAnswer> {
      sent.push(input);
      if (!answer) return fake.sortNote(input);
      return { json: await answer(input, sent.length), model: "test" };
    },
    draftOfficial(input) {
      others += 1;
      return fake.draftOfficial(input);
    },
    suggestWording(input) {
      others += 1;
      return fake.suggestWording(input);
    },
    lookAtUpload(input) {
      others += 1;
      return fake.lookAtUpload(input);
    },
  };
  return { ai, sent, calls: () => sent.length + others };
}

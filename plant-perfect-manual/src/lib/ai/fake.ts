import { appendFileSync } from "node:fs";
import {
  type Ai,
  type AiAnswer,
  AiUnavailable,
  type DraftInput,
  type SortAnswer,
  type SortInput,
  type UploadInput,
  type WordingInput,
} from "./shapes";

/**
 * A stand-in for the AI service, for the automated tests and the browser
 * tests only. It is chosen by the environment variable `AI_FAKE=1`, which
 * is never set where the app really runs; while it is in use Settings says
 * "test stand-in, no real AI" and every AI action names the model `fake`.
 *
 * It makes no network call and answers from the words of the input alone:
 *  - a note is filed under every section whose name appears in it;
 *  - "we need to ..." makes a to-do of that sentence, given to the first
 *    person whose name appears in the note, due on a day written as
 *    2027-01-31;
 *  - the word "decided" makes a decision for the first section found;
 *  - "nowhere fits" makes a proposal for a new section;
 *  - "coffee shop" and "garden center" give the business;
 *  - "bad answer once" answers wrongly the first time and well the second,
 *    "bad answer twice" answers wrongly both times, "no service" fails.
 *
 * When `AI_FAKE_LOG` names a file, one line is added to it for each call:
 * the job's name and nothing else.
 */
export const FAKE_MODEL = "fake";

declare global {
  var __ppfFakeAiSeen: Map<string, number> | undefined;
}

function timesSeen(text: string): number {
  const seen = (globalThis.__ppfFakeAiSeen ??= new Map<string, number>());
  const times = (seen.get(text) ?? 0) + 1;
  seen.set(text, times);
  return times;
}

function record(job: string): void {
  const file = process.env.AI_FAKE_LOG;
  if (file) appendFileSync(file, `${job}\n`);
}

function sentences(text: string): string[] {
  return text
    .split(/[.!?\n]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

export function fakeSortAnswer(input: SortInput): SortAnswer {
  const text = input.note.text;
  const lower = text.toLowerCase();
  const sections = input.sections.filter((section) => lower.includes(section.name.toLowerCase())).slice(0, 3);
  const person = input.people.find((someone) => lower.includes(someone.name.toLowerCase()));
  const day = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] ?? null;
  const todo = sentences(text).find((sentence) => sentence.toLowerCase().includes("we need to"));
  const decided = sentences(text).find((sentence) => sentence.toLowerCase().includes("decided"));
  const coffee = lower.includes("coffee shop");
  const garden = lower.includes("garden center");
  return {
    sections: sections.map((section) => section.id),
    business: coffee && garden ? "both" : coffee ? "coffee_shop" : garden ? "garden_center" : null,
    todos: todo ? [{ title: todo.slice(0, 150), assigned_to: person?.id ?? null, due_date: day, section: null }] : [],
    new_section: lower.includes("nowhere fits")
      ? { parent: input.sections.find((section) => section.parent === null)?.id ?? null, title: "Notes that fit nowhere" }
      : null,
    decision:
      decided && sections.length > 0
        ? { section: sections[0].id, title: decided.slice(0, 100), line: `${decided.slice(0, 290)}.` }
        : null,
  };
}

export class FakeAi implements Ai {
  async sortNote(input: SortInput): Promise<AiAnswer> {
    record("sortNote");
    const lower = input.note.text.toLowerCase();
    if (lower.includes("no service")) throw new AiUnavailable("connection");
    if (lower.includes("bad answer twice")) return { json: { sections: "not a list" }, model: FAKE_MODEL };
    if (lower.includes("bad answer once") && timesSeen(input.note.text) === 1) {
      return { json: { sections: "not a list" }, model: FAKE_MODEL };
    }
    return { json: fakeSortAnswer(input), model: FAKE_MODEL };
  }

  async draftOfficial(input: DraftInput): Promise<AiAnswer> {
    record("draftOfficial");
    return {
      json: {
        title: `Draft for ${input.section.name}`,
        official_text: input.discussion.flatMap((note) =>
          note.text
            .split("\n")
            .filter((line) => line.trim() !== "")
            .map((line) => ({ kind: "paragraph", text: line })),
        ),
        why: `Drafted from ${input.discussion.length === 1 ? "1 note" : `${input.discussion.length} notes`} in the discussion.`,
      },
      model: FAKE_MODEL,
    };
  }

  async suggestWording(input: WordingInput): Promise<AiAnswer> {
    record("suggestWording");
    return {
      json: { text: input.text.map((block, index) => (index === 0 ? { ...block, text: `${block.text} (reworded)` } : block)) },
      model: FAKE_MODEL,
    };
  }

  async lookAtUpload(input: UploadInput): Promise<AiAnswer> {
    record("lookAtUpload");
    return {
      json: { section: input.sections[0]?.id ?? null, looks_like_quote: input.file.name.toLowerCase().includes("quote") },
      model: FAKE_MODEL,
    };
  }
}

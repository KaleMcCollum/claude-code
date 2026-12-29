import { describe, expect, it } from "vitest";
import {
  DRAFT_SCHEMA,
  type DraftInput,
  SORT_SCHEMA,
  type SortInput,
  UPLOAD_SCHEMA,
  type UploadInput,
  WORDING_SCHEMA,
  validateDraft,
  validateSort,
  validateUpload,
  validateWording,
} from "@/lib/ai/shapes";

/**
 * Nothing the AI answers is trusted. Each answer either passes every check
 * against what was sent, or is thrown away whole.
 */

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const PAT = "55555555-5555-4555-8555-555555555555";
const ELSE = "99999999-9999-4999-8999-999999999999";

const input: SortInput = {
  note: { text: "Pat orders the patio heaters", written_by: PAT, day: "2026-11-10" },
  sections: [
    { id: A, number: "1", name: "Patio", parent: null },
    { id: B, number: "1.1", name: "Heaters", parent: A },
    { id: C, number: "1.1.1", name: "Gas", parent: B },
    { id: D, number: "2", name: "Yard", parent: null },
  ],
  people: [{ id: PAT, name: "Pat" }],
  open_todos: [],
  open_proposals: [],
};

const good = {
  sections: [A, B],
  business: "coffee_shop",
  todos: [{ title: "Order the patio heaters", assigned_to: PAT, due_date: "2026-11-20", section: B }],
  new_section: { parent: A, title: "Umbrellas" },
  decision: { section: A, title: "Heaters stay out all winter", line: "The heaters stay out all winter." },
};
const withChange = (change: Record<string, unknown>) => validateSort({ ...good, ...change }, input);
const todo = (change: Record<string, unknown>) => withChange({ todos: [{ ...good.todos[0], ...change }] });

describe("the answer to sorting a note", () => {
  it("passes when every field is right, and when it says nothing at all", () => {
    expect(validateSort(good, input)).toEqual(good);
    const nothing = { sections: [], business: null, todos: [], new_section: null, decision: null };
    expect(validateSort(nothing, input)).toEqual(nothing);
  });

  it("is rejected with a section or a person that was not sent", () => {
    expect(withChange({ sections: [ELSE] })).toBeNull();
    expect(todo({ assigned_to: ELSE })).toBeNull();
    expect(todo({ section: ELSE })).toBeNull();
    expect(withChange({ new_section: { parent: ELSE, title: "Umbrellas" } })).toBeNull();
    expect(withChange({ decision: { ...good.decision, section: ELSE } })).toBeNull();
  });

  it("is rejected with a key too many or a key missing, at any level", () => {
    expect(withChange({ note_text: "new words" })).toBeNull();
    expect(todo({ status: "done" })).toBeNull();
    expect(withChange({ new_section: { parent: A, title: "Umbrellas", position: 1 } })).toBeNull();
    expect(withChange({ decision: { ...good.decision, official_text: "x" } })).toBeNull();
    const missing: Record<string, unknown> = { ...good };
    delete missing.business;
    expect(validateSort(missing, input)).toBeNull();
    expect(withChange({ todos: [{ title: "Order heaters" }] })).toBeNull();
  });

  it("is rejected with a wrong type", () => {
    for (const bad of [null, "text", 5, [], [good]]) expect(validateSort(bad, input)).toBeNull();
    expect(withChange({ sections: A })).toBeNull();
    expect(withChange({ sections: [5] })).toBeNull();
    expect(withChange({ business: "bakery" })).toBeNull();
    expect(withChange({ todos: {} })).toBeNull();
    expect(todo({ title: 7 })).toBeNull();
    expect(todo({ due_date: 20261120 })).toBeNull();
    expect(withChange({ new_section: "Umbrellas" })).toBeNull();
    expect(withChange({ decision: { ...good.decision, line: ["a"] } })).toBeNull();
  });

  it("is rejected with a day that is not a real day, or lies before the note's day", () => {
    expect(todo({ due_date: "2026-11-31" })).toBeNull();
    expect(todo({ due_date: "next week" })).toBeNull();
    expect(todo({ due_date: "11/20/2026" })).toBeNull();
    expect(todo({ due_date: "2026-11-09" })).toBeNull();
    expect(todo({ due_date: "2026-11-10" })).not.toBeNull();
    expect(todo({ due_date: null })).not.toBeNull();
  });

  it("is rejected with a title that is empty or too long", () => {
    expect(todo({ title: "   " })).toBeNull();
    expect(todo({ title: "x".repeat(161) })).toBeNull();
    expect(withChange({ new_section: { parent: A, title: "" } })).toBeNull();
    expect(withChange({ new_section: { parent: A, title: "x".repeat(500) } })).toBeNull();
    expect(withChange({ decision: { ...good.decision, title: "" } })).toBeNull();
    expect(withChange({ decision: { ...good.decision, line: "x".repeat(301) } })).toBeNull();
    expect(withChange({ decision: { ...good.decision, line: "one\ntwo" } })).toBeNull();
    expect(withChange({ decision: { ...good.decision, line: " " } })).toBeNull();
  });

  it("is rejected when it names something twice, or more than three", () => {
    expect(withChange({ sections: [A, A] })).toBeNull();
    expect(withChange({ sections: [A, B, C, D] })).toBeNull();
    expect(withChange({ todos: [good.todos[0], { ...good.todos[0], title: "ORDER the patio heaters" }] })).toBeNull();
    const four = [1, 2, 3, 4].map((n) => ({ ...good.todos[0], title: `Step ${n}` }));
    expect(withChange({ todos: four })).toBeNull();
    expect(withChange({ todos: four.slice(0, 3) })).not.toBeNull();
  });

  it("is rejected when the new section would sit deeper than sections go", () => {
    expect(withChange({ new_section: { parent: C, title: "Deeper" } })).toBeNull();
    expect(withChange({ new_section: { parent: B, title: "Deep enough" } })).not.toBeNull();
    expect(withChange({ new_section: { parent: null, title: "At the top" } })).not.toBeNull();
  });
});

const blocks = [
  { kind: "heading", text: "Heaters" },
  { kind: "paragraph", text: "They stay out all winter." },
] as const;

describe("the answer to drafting official text", () => {
  const draftInput: DraftInput = {
    section: { number: "1.1", name: "Heaters" },
    official_text: [{ kind: "paragraph", text: "Nothing yet." }],
    discussion: [{ text: "They stay out all winter", written_by: "Pat", day: "2026-11-10" }],
  };
  const draft = { title: "Heaters in winter", official_text: blocks, why: "From the note of Nov 10." };

  it("passes when it is right", () => {
    expect(validateDraft(draft, draftInput)).toEqual(draft);
  });

  it("is rejected with an unknown kind of block, no words, an extra key, a wrong type, or the same text again", () => {
    expect(validateDraft({ ...draft, official_text: [{ kind: "table", text: "x" }] }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, official_text: [] }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, official_text: [{ kind: "paragraph", text: "  " }] }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, official_text: [{ kind: "paragraph", text: "x", bold: true }] }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, approve: true }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, why: 5 }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, title: "" }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, official_text: draftInput.official_text }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, official_text: [{ kind: "paragraph", text: "x".repeat(20_001) }] }, draftInput)).toBeNull();
    expect(validateDraft({ ...draft, official_text: [{ kind: "paragraph", text: "a\u0000b" }] }, draftInput)).toBeNull();
  });
});

describe("the answer to suggesting wording", () => {
  const sent = { text: [{ kind: "paragraph" as const, text: "heaters stay out" }], section: null };

  it("passes when it is right, and is rejected when it is the same text, has an extra key or a bad block", () => {
    expect(validateWording({ text: blocks }, sent)).toEqual({ text: blocks });
    expect(validateWording({ text: sent.text }, sent)).toBeNull();
    expect(validateWording({ text: blocks, note: "x" }, sent)).toBeNull();
    expect(validateWording({ text: [{ kind: "picture", text: "x" }] }, sent)).toBeNull();
    expect(validateWording({ text: "better words" }, sent)).toBeNull();
  });
});

describe("the answer about an uploaded file", () => {
  const sent: UploadInput = { file: { name: "heaters.pdf", kind: "pdf" }, sections: [{ id: A, number: "1", name: "Patio" }], attachment: null };

  it("passes when it is right, and is rejected with a section that was not sent, a wrong type or an extra key", () => {
    expect(validateUpload({ section: A, looks_like_quote: true }, sent)).toEqual({ section: A, looks_like_quote: true });
    expect(validateUpload({ section: null, looks_like_quote: false }, sent)).toEqual({ section: null, looks_like_quote: false });
    expect(validateUpload({ section: ELSE, looks_like_quote: true }, sent)).toBeNull();
    expect(validateUpload({ section: A, looks_like_quote: "yes" }, sent)).toBeNull();
    expect(validateUpload({ section: A, looks_like_quote: true, amount: 5 }, sent)).toBeNull();
    expect(validateUpload({ section: A }, sent)).toBeNull();
  });
});

describe("the shapes the service is told to answer in", () => {
  /** Every object anywhere in a schema. */
  function objects(schema: unknown, found: Record<string, unknown>[] = []): Record<string, unknown>[] {
    if (Array.isArray(schema)) schema.forEach((item) => objects(item, found));
    else if (typeof schema === "object" && schema !== null) {
      const node = schema as Record<string, unknown>;
      if (node.type === "object") found.push(node);
      Object.values(node).forEach((value) => objects(value, found));
    }
    return found;
  }

  it("allow no key that is not named, require every key, and use nothing the service does not take", () => {
    for (const schema of [SORT_SCHEMA, DRAFT_SCHEMA, WORDING_SCHEMA, UPLOAD_SCHEMA]) {
      const all = objects(schema);
      expect(all.length).toBeGreaterThan(0);
      for (const node of all) {
        expect(node.additionalProperties).toBe(false);
        expect(node.required).toEqual(Object.keys(node.properties as object));
      }
      expect(JSON.stringify(schema)).not.toMatch(/"(nullable|maxLength|minLength|maxItems|minItems|minimum|maximum|pattern|format)"/);
    }
  });
});

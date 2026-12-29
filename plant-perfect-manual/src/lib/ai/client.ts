import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { Queryable } from "@/db/client";
import { loadSettings } from "../settings";
import { FakeAi } from "./fake";
import {
  type Ai,
  type AiAnswer,
  type AiFailure,
  AiUnavailable,
  DRAFT_SCHEMA,
  type DraftInput,
  SORT_SCHEMA,
  type SortInput,
  UPLOAD_SCHEMA,
  type UploadInput,
  WORDING_SCHEMA,
  type WordingInput,
} from "./shapes";

/**
 * The one door to the AI service (Phase 5).
 *
 * This is the only file that imports the Anthropic SDK and the only place
 * the key's environment variable is named. The key is set in the hosting
 * settings, read by the SDK itself from the environment, and never read
 * into a value here, logged, stored or sent to a browser: `aiKeyIsSet()`
 * only says yes or no. The file is server-only.
 *
 * Everything else talks to the `Ai` interface (`shapes.ts`). No request is
 * ever made while a database transaction is open: read in one short
 * transaction, ask with none open, apply in a new one.
 */
export type { Ai, AiAnswer } from "./shapes";

/** Sorting and the upload assist are small, frequent jobs; drafting and wording are the ones worth the stronger model. */
const SMALL_MODEL = "claude-haiku-5-5";
const STRONG_MODEL = "claude-opus-5-6";

type Job = {
  model: string;
  effort: "low" | "medium";
  maxTokens: number;
  /** For the whole job: every try the SDK makes and the second ask together. */
  deadlineMs: number;
  /** The stronger model can decline a request; the service then answers with another model in the same call. */
  fallback: boolean;
  schema: Record<string, unknown>;
  system: string;
};

const ONLY_JSON = "Answer with the JSON object that was asked for and nothing else. Copy every id exactly as it was given.";

const JOBS = {
  sortNote: {
    model: SMALL_MODEL,
    effort: "low",
    maxTokens: 4000,
    deadlineMs: 30_000,
    fallback: false,
    schema: SORT_SCHEMA,
    system: [
      "You file one note from the daily log of a small business into its operations manual. You never change, correct or repeat the note's words; you only say where it belongs and what follows from it.",
      "You are given the note, the manual's sections (with ids), the people (with ids), the titles of the open to-dos and the titles of the open proposals.",
      "sections: the ids of the existing sections the note belongs under, at most 3, the best fit first. An empty list when none fits.",
      "business: garden_center, coffee_shop or both when the note is clearly about that; otherwise null.",
      "todos: at most 3, only for something the note says someone has to do. A short title; assigned_to only when the note names one of the people; due_date (YYYY-MM-DD, not before the note's day) only when the note gives a day; section: the id of the section it belongs with, or null. Never repeat an open to-do.",
      "new_section: only when no existing section fits. Give a short name and the id of the section it should go under (null for the top level), and still name the closest existing section in sections. Otherwise null.",
      "decision: only when the note states a decision, or a value that should become official. section: the id of the section it is about; title: a few words; line: one sentence that says it, in the note's own terms. Otherwise null. Never repeat an open proposal.",
      ONLY_JSON,
    ].join("\n"),
  },
  lookAtUpload: {
    model: SMALL_MODEL,
    effort: "low",
    maxTokens: 2000,
    deadlineMs: 20_000,
    fallback: false,
    schema: UPLOAD_SCHEMA,
    system: [
      "A file was uploaded to the documents library of a small business. You are given its name and kind, the sections of the operations manual (with ids), and the file itself when it can be read.",
      "section: the id of the one section the file most clearly belongs with, or null when none clearly fits.",
      "looks_like_quote: true only when the file is a vendor's quote or estimate (a price offered for goods or work).",
      ONLY_JSON,
    ].join("\n"),
  },
  draftOfficial: {
    model: STRONG_MODEL,
    effort: "medium",
    maxTokens: 16_000,
    deadlineMs: 90_000,
    fallback: true,
    schema: DRAFT_SCHEMA,
    system: [
      "You draft the official text of one section of a small business's operations manual from the discussion notes filed under it. A person reads your draft and decides; nothing you write becomes official by itself.",
      "You are given the section, its current official text as a list of blocks, and the discussion notes (text, who wrote it, the day), newest first.",
      "official_text: the whole text as it should read, as blocks (heading_large, heading, heading_small, paragraph, bullet, numbered). Keep what the current text says unless the discussion changes it; where notes disagree, the newer one counts. State only what the notes or the current text say: no advice, no invented numbers, names or dates. Plain, short sentences.",
      "title: a few words saying what this draft changes. why: one or two plain sentences naming what in the discussion it is based on.",
      ONLY_JSON,
    ].join("\n"),
  },
  suggestWording: {
    model: STRONG_MODEL,
    effort: "medium",
    maxTokens: 8000,
    deadlineMs: 45_000,
    fallback: true,
    schema: WORDING_SCHEMA,
    system: [
      "You suggest clearer wording for a text written by an owner of a small business. The person sees your suggestion beside their own words and decides; their words are never replaced without them.",
      "You are given the text as a list of blocks (heading_large, heading, heading_small, paragraph, bullet, numbered) and, for official text, the section it is for.",
      "text: the same content, worded more clearly, as blocks. Keep every fact, number, name and date exactly. Add nothing and leave nothing out. Keep the writer's plain tone.",
      ONLY_JSON,
    ].join("\n"),
  },
} as const satisfies Record<string, Job>;

export type AiJob = keyof typeof JOBS;

/** How long each job may take in all, in milliseconds. */
export const AI_DEADLINES: Record<AiJob, number> = {
  sortNote: JOBS.sortNote.deadlineMs,
  lookAtUpload: JOBS.lookAtUpload.deadlineMs,
  draftOfficial: JOBS.draftOfficial.deadlineMs,
  suggestWording: JOBS.suggestWording.deadlineMs,
};

/** The header that lets the service answer with another model when the stronger one declines. */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

// --------------------------------------------------------- is there an AI?

/** Whether a key is set where the app runs. True or false, never the key. */
export function aiKeyIsSet(): boolean {
  return (process.env.ANTHROPIC_API_KEY ?? "").trim() !== "";
}

/** Whether the test stand-in is in use (the automated tests and the browser tests; never where the app really runs). */
export function aiFakeInUse(): boolean {
  return process.env.AI_FAKE === "1";
}

/** What Settings says about the key: set, not set, or the test stand-in. Never the key or a part of it. */
export function aiKeyState(): "set" | "not_set" | "test_stand_in" {
  return aiFakeInUse() ? "test_stand_in" : aiKeyIsSet() ? "set" : "not_set";
}

declare global {
  var __ppfRealAi: Ai | undefined;
}

/**
 * The AI the environment provides, whatever Settings say: the stand-in when
 * `AI_FAKE=1` (the real client is then never built, whatever else is set),
 * the real client when a key is set, otherwise none.
 */
export function aiFromEnvironment(): Ai | null {
  if (aiFakeInUse()) return new FakeAi();
  if (!aiKeyIsSet()) return null;
  return (globalThis.__ppfRealAi ??= createRealAi());
}

/** The AI to use right now, or null: AI is switched off in Settings, or there is neither a key nor the stand-in. */
export async function getAi(q: Queryable): Promise<Ai | null> {
  return (await loadSettings(q)).aiOn ? aiFromEnvironment() : null;
}

/** Whether a page may offer its AI buttons. Reads the settings and the environment; builds no client and sends nothing. */
export async function aiAvailable(q: Queryable): Promise<boolean> {
  return (await loadSettings(q)).aiOn && (aiFakeInUse() || aiKeyIsSet());
}

// -------------------------------------------------------- the real client

function failure(error: unknown, signal: AbortSignal): AiUnavailable {
  if (error instanceof AiUnavailable) return error;
  if (signal.aborted || error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError) {
    return new AiUnavailable("timeout");
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new AiUnavailable("key");
  }
  if (error instanceof Anthropic.RateLimitError) return new AiUnavailable("busy");
  if (error instanceof Anthropic.APIConnectionError) return new AiUnavailable("connection");
  if (error instanceof Anthropic.APIError) return new AiUnavailable("service");
  return new AiUnavailable("service");
}

type UserContent = string | Anthropic.ContentBlockParam[];

/**
 * The real client. `options.fetch` is for the tests of this file, which
 * hand it a stand-in so that nothing reaches the network.
 */
export function createRealAi(options: { fetch?: typeof fetch } = {}): Ai {
  // The SDK reads the key from the environment itself. It tries a request
  // that failed on the network, on "too many requests" or on a server error
  // once more by itself.
  const client = new Anthropic({ maxRetries: 1, ...(options.fetch ? { fetch: options.fetch } : {}) });

  async function ask(name: AiJob, content: UserContent, signal: AbortSignal): Promise<AiAnswer> {
    const job: Job = JOBS[name];
    const params = {
      model: job.model,
      max_tokens: job.maxTokens,
      system: job.system,
      messages: [{ role: "user" as const, content }],
      output_config: { effort: job.effort, format: { type: "json_schema" as const, schema: job.schema } },
    };
    let message: { stop_reason: string | null; model: string; content: { type: string; text?: string }[] };
    try {
      message = job.fallback
        ? await client.beta.messages.create({ ...params, betas: [FALLBACK_BETA], fallbacks: "default" }, { signal })
        : await client.messages.create(params, { signal });
    } catch (error) {
      throw failure(error, signal);
    }
    // Anything but a finished answer is no answer. Only a broken shape is worth a second ask.
    if (message.stop_reason !== "end_turn") {
      if (message.stop_reason === "schema_enforcement_failed") throw new AiUnavailable("invalid", true);
      if (message.stop_reason === "refusal") throw new AiUnavailable("refusal");
      throw new AiUnavailable("cut_off");
    }
    const text = message.content.findLast((block) => block.type === "text")?.text;
    if (typeof text !== "string") throw new AiUnavailable("invalid", true);
    try {
      return { json: JSON.parse(text) as unknown, model: message.model };
    } catch {
      throw new AiUnavailable("invalid", true);
    }
  }

  return {
    sortNote: (input: SortInput, signal) => ask("sortNote", JSON.stringify(input), signal),
    draftOfficial: (input: DraftInput, signal) => ask("draftOfficial", JSON.stringify(input), signal),
    suggestWording: (input: WordingInput, signal) => ask("suggestWording", JSON.stringify(input), signal),
    lookAtUpload: ({ attachment, ...rest }: UploadInput, signal) => {
      const words: Anthropic.TextBlockParam = { type: "text", text: JSON.stringify(rest) };
      if (!attachment) return ask("lookAtUpload", [words], signal);
      const file: Anthropic.ContentBlockParam =
        attachment.mediaType === "application/pdf"
          ? { type: "document", source: { type: "base64", media_type: attachment.mediaType, data: attachment.base64 } }
          : { type: "image", source: { type: "base64", media_type: attachment.mediaType, data: attachment.base64 } };
      return ask("lookAtUpload", [file, words], signal);
    },
  };
}

// ------------------------------------------------ ask, validate, ask again

/**
 * Run one job: ask, validate, and ask once more when the answer was not
 * usable JSON in the shape asked for (or named something that was not
 * sent). A second such answer is a failure. A refusal, a cut-off answer, a
 * failure of the service and a time-out are not asked again.
 *
 * One deadline covers the whole job: every try the SDK makes and the
 * second ask together can never run past `deadlineMs`. Throws
 * `AiUnavailable`; nothing of the input or the answer is ever logged.
 */
export async function askValidated<T>(
  deadlineMs: number,
  ask: (signal: AbortSignal) => Promise<AiAnswer>,
  validate: (json: unknown) => T | null,
): Promise<{ value: T; model: string }> {
  const controller = new AbortController();
  let giveUp: (error: AiUnavailable) => void = () => {};
  const tooLate = new Promise<never>((_, reject) => {
    giveUp = reject;
  });
  // (Nothing may be left unhandled when the job ends in time.)
  tooLate.catch(() => {});
  const timer = setTimeout(() => {
    controller.abort();
    giveUp(new AiUnavailable("timeout"));
  }, deadlineMs);
  try {
    for (let attempt = 1; ; attempt += 1) {
      let answer: AiAnswer;
      try {
        answer = await Promise.race([ask(controller.signal), tooLate]);
      } catch (error) {
        const reason: AiUnavailable = error instanceof AiUnavailable ? error : new AiUnavailable(controller.signal.aborted ? "timeout" : "service");
        if (reason.again && attempt === 1 && !controller.signal.aborted) continue;
        throw reason;
      }
      const value = validate(answer.json);
      if (value !== null) return { value, model: answer.model };
      if (attempt > 1) throw new AiUnavailable("invalid");
    }
  } finally {
    clearTimeout(timer);
  }
}

/** The one line a failed AI job leaves in the server's log: the job and the kind of failure, never any text. */
export function logAiFailure(job: string, reason: AiFailure | "apply"): void {
  console.error(`AI ${job} did not go through (${reason}).`);
}

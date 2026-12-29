import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { AI_DEADLINES, aiFromEnvironment, aiKeyIsSet, aiKeyState, askValidated, createRealAi } from "@/lib/ai/client";
import { FakeAi } from "@/lib/ai/fake";
import { type AiAnswer, AiUnavailable, type SortInput, validateSort } from "@/lib/ai/shapes";

/**
 * The real client, with no network: the SDK is handed a stand-in `fetch`,
 * so every request ends here. The key in these tests is made up.
 */

const DUMMY_KEY = "test-key-that-is-not-real";
const SECRET_WORDS = "zebra-umbrella-note-words";

const input: SortInput = {
  note: { text: SECRET_WORDS, written_by: "p1", day: "2026-11-10" },
  sections: [],
  people: [],
  open_todos: [],
  open_proposals: [],
};
const NOTHING = { sections: [], business: null, todos: [], new_section: null, decision: null };

type Seen = { url: string; headers: Headers; body: Record<string, unknown>; signal: AbortSignal | null };

function message(over: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [{ type: "text", text: JSON.stringify(NOTHING) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
      ...over,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function failed(status: number, type: string): Response {
  return new Response(JSON.stringify({ type: "error", error: { type, message: "made up" } }), {
    status,
    headers: { "content-type": "application/json", "retry-after-ms": "1" },
  });
}

function standIn(answer: (seen: Seen, call: number) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const fetchLike = async (url: unknown, init?: RequestInit) => {
    const seen: Seen = {
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      signal: init?.signal ?? null,
    };
    calls.push(seen);
    return answer(seen, calls.length);
  };
  return { calls, fetch: fetchLike as unknown as typeof fetch };
}

const signal = () => new AbortController().signal;
async function reasonOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AiUnavailable) return `${error.reason}${error.again ? " (again)" : ""}`;
    throw error;
  }
  throw new Error("Expected AiUnavailable");
}

let logged: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = DUMMY_KEY;
  delete process.env.AI_FAKE;
  globalThis.__ppfRealAi = undefined;
  logged = (["log", "error", "warn", "info", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
});
afterEach(() => {
  // Nothing of what was sent, and nothing of the key, ever reaches the server's log.
  const printed = JSON.stringify(logged.flatMap((spy) => spy.mock.calls));
  expect(printed).not.toContain(SECRET_WORDS);
  expect(printed).not.toContain(DUMMY_KEY);
  vi.restoreAllMocks();
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.AI_FAKE;
  globalThis.__ppfRealAi = undefined;
});

describe("what the real client sends", () => {
  it("asks for JSON in the fixed shape, with the key in a header and nowhere in the body", async () => {
    const service = standIn(() => message());
    const answer = await createRealAi({ fetch: service.fetch }).sortNote(input, signal());
    expect(answer).toEqual({ json: NOTHING, model: "claude-haiku-5-5" });
    expect(service.calls).toHaveLength(1);
    const [{ url, headers, body }] = service.calls;
    expect(new URL(url).pathname).toBe("/v1/messages");
    // The key travels in a header (which one is the SDK's business) and nowhere else.
    expect([headers.get("x-api-key"), headers.get("authorization")].join(" ")).toContain(DUMMY_KEY);
    expect(url).not.toContain(DUMMY_KEY);
    expect(JSON.stringify(body)).not.toContain(DUMMY_KEY);
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.max_tokens).toBe(4000);
    const config = body.output_config as { effort: string; format: { type: string; schema: { additionalProperties: boolean; required: string[] } } };
    expect(config.effort).toBe("low");
    expect(config.format.type).toBe("json_schema");
    expect(config.format.schema.additionalProperties).toBe(false);
    expect(config.format.schema.required).toEqual(["sections", "business", "todos", "new_section", "decision"]);
    // One fixed instruction, and one message that is the input as JSON and nothing else.
    expect(typeof body.system).toBe("string");
    expect(body.system as string).not.toContain(SECRET_WORDS);
    expect(body.messages).toEqual([{ role: "user", content: JSON.stringify(input) }]);
    for (const never of ["thinking", "temperature", "top_p", "tools", "stream"]) expect(body, never).not.toHaveProperty(never);
  });

  it("asks the stronger model, with the service's own fallback, for drafts and wording", async () => {
    const service = standIn(() => message({ model: "claude-opus-5-6" }));
    const ai = createRealAi({ fetch: service.fetch });
    await ai.draftOfficial({ section: { number: "1", name: "Patio" }, official_text: [], discussion: [] }, signal());
    await ai.suggestWording({ text: [{ kind: "paragraph", text: "x" }], section: null }, signal());
    expect(service.calls.map((call) => [call.body.model, call.body.fallbacks, (call.body.output_config as { effort: string }).effort])).toEqual([
      ["claude-opus-5-6", "default", "medium"],
      ["claude-opus-5-6", "default", "medium"],
    ]);
    for (const call of service.calls) {
      expect(call.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
      expect(call.body).not.toHaveProperty("betas");
      expect(JSON.stringify(call.body)).not.toContain(DUMMY_KEY);
    }
  });

  it("sends an uploaded file as a file beside the words, or only its name when it cannot be read", async () => {
    const service = standIn(() => message({ content: [{ type: "text", text: '{"section":null,"looks_like_quote":false}' }] }));
    const ai = createRealAi({ fetch: service.fetch });
    const file = { name: "heaters.pdf", kind: "pdf" };
    await ai.lookAtUpload({ file, sections: [], attachment: { mediaType: "application/pdf", base64: "QUJD" } }, signal());
    await ai.lookAtUpload({ file, sections: [], attachment: null }, signal());
    const contents = service.calls.map((call) => (call.body.messages as { content: { type: string; text?: string }[] }[])[0].content);
    expect(contents[0].map((part) => part.type)).toEqual(["document", "text"]);
    expect(contents[1].map((part) => part.type)).toEqual(["text"]);
    expect(JSON.parse(contents[0][1].text!)).toEqual({ file, sections: [] });
  });
});

describe("what counts as no usable answer", () => {
  const ask = (answer: Parameters<typeof standIn>[0]) => {
    const service = standIn(answer);
    return { service, work: reasonOf(createRealAi({ fetch: service.fetch }).sortNote(input, signal())) };
  };

  it("anything but a finished answer", async () => {
    expect(await ask(() => message({ stop_reason: "refusal" })).work).toBe("refusal");
    expect(await ask(() => message({ stop_reason: "max_tokens" })).work).toBe("cut_off");
    expect(await ask(() => message({ stop_reason: "tool_use" })).work).toBe("cut_off");
    expect(await ask(() => message({ stop_reason: "pause_turn" })).work).toBe("cut_off");
    expect(await ask(() => message({ stop_reason: "model_context_window_exceeded" })).work).toBe("cut_off");
    expect(await ask(() => message({ stop_reason: "schema_enforcement_failed" })).work).toBe("invalid (again)");
  });

  it("an answer that is not JSON, or has no text", async () => {
    expect(await ask(() => message({ content: [{ type: "text", text: "Sure! Here it is: {" }] })).work).toBe("invalid (again)");
    expect(await ask(() => message({ content: [] })).work).toBe("invalid (again)");
  });

  it("a key the service does not accept (not tried again)", async () => {
    const wrong = ask(() => failed(401, "authentication_error"));
    expect(await wrong.work).toBe("key");
    expect(wrong.service.calls).toHaveLength(1);
    expect(await ask(() => failed(403, "permission_error")).work).toBe("key");
  });

  it("a busy or failing service, after the SDK has tried once more by itself", async () => {
    const busy = ask(() => failed(429, "rate_limit_error"));
    expect(await busy.work).toBe("busy");
    expect(busy.service.calls).toHaveLength(2);
    const down = ask(() => failed(500, "api_error"));
    expect(await down.work).toBe("service");
    expect(down.service.calls).toHaveLength(2);
    expect(await ask(() => failed(400, "invalid_request_error")).work).toBe("service");
  });

  it("a service that cannot be reached", async () => {
    expect(
      await ask(() => {
        throw new TypeError("fetch failed");
      }).work,
    ).toBe("connection");
  });

  it("recovers when the SDK's second try succeeds", async () => {
    const service = standIn((_seen, call) => (call === 1 ? failed(500, "api_error") : message()));
    expect((await createRealAi({ fetch: service.fetch }).sortNote(input, signal())).json).toEqual(NOTHING);
  });
});

describe("asking, checking, and asking once more", () => {
  const good: AiAnswer = { json: NOTHING, model: "m" };
  const bad: AiAnswer = { json: { sections: "x" }, model: "m" };
  const check = (json: unknown) => validateSort(json, input);
  const counting = (answers: (AiAnswer | AiUnavailable)[]) => {
    let calls = 0;
    const ask = async () => {
      const next = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      if (next instanceof AiUnavailable) throw next;
      return next;
    };
    return { ask, calls: () => calls };
  };

  it("takes a good answer the first time", async () => {
    const one = counting([good]);
    expect(await askValidated(1000, one.ask, check)).toEqual({ value: NOTHING, model: "m" });
    expect(one.calls()).toBe(1);
  });

  it("asks once more after an answer that fails the checks, and gives up after the second", async () => {
    const once = counting([bad, good]);
    expect((await askValidated(1000, once.ask, check)).value).toEqual(NOTHING);
    expect(once.calls()).toBe(2);
    const twice = counting([bad]);
    expect(await reasonOf(askValidated(1000, twice.ask, check))).toBe("invalid");
    expect(twice.calls()).toBe(2);
  });

  it("asks once more after a broken shape, and never after a refusal, a cut-off answer or a failing service", async () => {
    const broken = counting([new AiUnavailable("invalid", true), good]);
    expect((await askValidated(1000, broken.ask, check)).value).toEqual(NOTHING);
    const brokenTwice = counting([new AiUnavailable("invalid", true)]);
    expect(await reasonOf(askValidated(1000, brokenTwice.ask, check))).toBe("invalid (again)");
    expect(brokenTwice.calls()).toBe(2);
    for (const reason of ["refusal", "cut_off", "service", "key", "connection", "busy", "timeout"] as const) {
      const once = counting([new AiUnavailable(reason), good]);
      expect(await reasonOf(askValidated(1000, once.ask, check))).toBe(reason);
      expect(once.calls()).toBe(1);
    }
  });

  it("holds every try and the second ask to one deadline", async () => {
    // A service that never answers: the job ends at its deadline, and the request is told to stop.
    let stopped = false;
    const hanging = (signalGiven: AbortSignal) =>
      new Promise<AiAnswer>(() => {
        signalGiven.addEventListener("abort", () => {
          stopped = true;
        });
      });
    const started = Date.now();
    expect(await reasonOf(askValidated(60, hanging, check))).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(stopped).toBe(true);

    // A first answer that fails the checks uses up part of the time; the second ask only gets what is left.
    let calls = 0;
    const slow = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return bad;
    };
    const again = Date.now();
    expect(await reasonOf(askValidated(80, slow, check))).toBe("timeout");
    expect(calls).toBe(2);
    expect(Date.now() - again).toBeLessThan(140);
  });

  it("the real client stops its request at the deadline", async () => {
    const service = standIn(
      (seen) =>
        new Promise<Response>((_, reject) => {
          seen.signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")));
        }),
    );
    const ai = createRealAi({ fetch: service.fetch });
    expect(await reasonOf(askValidated(60, (s) => ai.sortNote(input, s), check))).toBe("timeout");
    expect(service.calls).toHaveLength(1);
    expect(service.calls[0].signal?.aborted).toBe(true);
  });

  it("gives every job a deadline", () => {
    expect(AI_DEADLINES).toEqual({ sortNote: 30_000, lookAtUpload: 20_000, draftOfficial: 90_000, suggestWording: 45_000 });
  });
});

describe("which AI the environment provides", () => {
  it("none without a key", () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect([aiKeyIsSet(), aiKeyState(), aiFromEnvironment()]).toEqual([false, "not_set", null]);
    process.env.ANTHROPIC_API_KEY = "   ";
    expect([aiKeyIsSet(), aiFromEnvironment()]).toEqual([false, null]);
  });

  it("says only whether a key is set", () => {
    expect([aiKeyIsSet(), aiKeyState()]).toEqual([true, "set"]);
    expect(aiFromEnvironment()).not.toBeNull();
    expect(aiFromEnvironment()).not.toBeInstanceOf(FakeAi);
  });

  it("the stand-in whenever AI_FAKE=1, and then the real client is never built, key or no key", () => {
    process.env.AI_FAKE = "1";
    expect(aiKeyState()).toBe("test_stand_in");
    expect(aiFromEnvironment()).toBeInstanceOf(FakeAi);
    expect(globalThis.__ppfRealAi).toBeUndefined();
  });
});

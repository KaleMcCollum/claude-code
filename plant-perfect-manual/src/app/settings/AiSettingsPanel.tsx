"use client";

import { useState, useTransition } from "react";
import { saveAiSettingsAction } from "./actions";

type Props = {
  aiOn: boolean;
  aiSortAuto: boolean;
  /** Whether a key is set where the app runs. Only this is ever known here: never the key or a part of it. */
  keyState: "set" | "not_set" | "test_stand_in";
};

const KEY_WORDS = {
  set: "Key: set",
  not_set: "Key: not set. The AI cannot run until the key is added in the hosting settings.",
  test_stand_in: "Key: test stand-in, no real AI",
};

/** The AI block of Settings: on or off, and when notes are sorted. Owners only. */
export function AiSettingsPanel({ aiOn, aiSortAuto, keyState }: Props) {
  const [form, setForm] = useState({ aiOn, aiSortAuto });
  const [busy, startWork] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  return (
    <form
      aria-label="AI"
      onSubmit={(event) => {
        event.preventDefault();
        startWork(async () => {
          try {
            const result = await saveAiSettingsAction(form);
            setError(result.ok ? null : result.error);
            setMessage(result.ok ? (result.message ?? "Saved.") : null);
          } catch {
            setMessage(null);
            setError("That did not go through. Check your connection and try again.");
          }
        });
      }}
    >
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <label className="check">
        <input type="checkbox" name="aiOn" checked={form.aiOn} onChange={(event) => setForm({ ...form, aiOn: event.target.checked })} />
        <span>Use AI</span>
      </label>
      <fieldset className="ai-when" disabled={!form.aiOn}>
        <legend className="visually-hidden">When notes are sorted</legend>
        <label className="check">
          <input type="radio" name="aiSortAuto" checked={form.aiSortAuto} onChange={() => setForm({ ...form, aiSortAuto: true })} />
          <span>Sort a note when it is saved</span>
        </label>
        <label className="check">
          <input type="radio" name="aiSortAuto" checked={!form.aiSortAuto} onChange={() => setForm({ ...form, aiSortAuto: false })} />
          <span>Sort only when someone presses Sort with AI</span>
        </label>
      </fieldset>
      <p className="ai-key">{KEY_WORDS[keyState]}</p>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? "Saving" : "Save"}
      </button>
      <p className="muted small" style={{ maxWidth: 720, marginTop: 10 }}>
        While AI is on, this is sent to Anthropic, the company that makes the AI: a note when it is sorted, with the
        names of the sections, of the people and of the open to-dos and proposals; a section&rsquo;s official text and
        discussion when someone presses Draft with AI; the words when someone presses Suggest wording; and a file
        uploaded on the Documents page. Nothing is sent while AI is off.
      </p>
    </form>
  );
}

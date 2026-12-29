"use client";

import { useState, useTransition } from "react";
import type { ActionResult } from "@/lib/actions";
import type { NoticeKind } from "@/lib/notices/kinds";
import { saveNoticeChoicesAction } from "./actions";

type Choice = { kind: NoticeKind; label: string; on: boolean };

const NOT_SENT = "That did not go through. Check your connection and try again.";

/** The tick boxes of the Your emails page: one per kind of email, and Save. */
export function YourEmailsForm({ choices }: { choices: Choice[] }) {
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(choices.map((choice) => [choice.kind, choice.on])));
  const [busy, startWork] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  return (
    <form
      className="your-emails"
      aria-label="Your emails"
      onSubmit={(event) => {
        event.preventDefault();
        startWork(async () => {
          let result: ActionResult;
          try {
            result = await saveNoticeChoicesAction(on);
          } catch {
            result = { ok: false, error: NOT_SENT };
          }
          setError(result.ok ? null : result.error);
          setMessage(result.ok ? (result.message ?? "Saved.") : null);
        });
      }}
    >
      {choices.map((choice) => (
        <label className="check" key={choice.kind}>
          <input
            type="checkbox"
            name={choice.kind}
            checked={on[choice.kind] ?? false}
            onChange={(event) => {
              setOn({ ...on, [choice.kind]: event.target.checked });
              setMessage(null);
            }}
          />
          <span>{choice.label}</span>
        </label>
      ))}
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
      <div className="row your-emails-go">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving" : "Save"}
        </button>
      </div>
    </form>
  );
}

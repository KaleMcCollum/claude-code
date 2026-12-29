"use client";

import { RichText } from "@/components/RichText";
import { type RichDoc, hasTextStyle } from "@/lib/richtext";

type Props = {
  /** The person's own words, as they stand. */
  original: RichDoc;
  /** What the AI suggests. Nothing has been saved. */
  suggestion: RichDoc;
  busy?: boolean;
  onUse: () => void;
  onChangeFirst: () => void;
  onKeep: () => void;
};

/**
 * A wording suggestion of the AI, beside the person's own words (one above
 * the other on a phone). Nothing changes until the person presses "Use this
 * wording" or saves after "Change it first"; "Keep mine" closes it.
 */
export function WordingCompare({ original, suggestion, busy = false, onUse, onChangeFirst, onKeep }: Props) {
  return (
    <div className="wording" role="group" aria-label="Wording suggestion">
      <div className="wording-sides">
        <div className="wording-side">
          <p className="field-label">Your words</p>
          <div className="wording-box">
            <RichText doc={original} />
          </div>
        </div>
        <div className="wording-side">
          <p className="field-label">AI suggestion</p>
          <div className="wording-box">
            <RichText doc={suggestion} />
          </div>
        </div>
      </div>
      {hasTextStyle(original) && <p className="muted small wording-plain">Bold and italics are not kept in the suggestion.</p>}
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onUse}>
          Use this wording
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onChangeFirst}>
          Change it first
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onKeep}>
          Keep mine
        </button>
      </div>
    </div>
  );
}

"use client";

import { undoAiActionAction } from "@/app/(app)/ai-actions";
import { ActionButton } from "@/components/decisions/ActionButton";
import type { AiLineData } from "./types";

/**
 * The end of a line about something the AI did: "Undo" for an Owner (one
 * press, no question), and once it has been undone, who pressed it, when,
 * and what that did.
 */
export function AiUndo({ line, what }: { line: AiLineData; what: string }) {
  if (line.undone) return <span className="ai-undone">{line.undone}</span>;
  if (!line.canUndo) return null;
  return <ActionButton label="Undo" ariaLabel={`Undo: ${what}`} look="quiet" action={undoAiActionAction.bind(null, line.actionId)} />;
}

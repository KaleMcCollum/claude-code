/**
 * One thing the AI did, as a screen draws it (Phase 5). Worked out on the
 * server (`toAiLine` in src/lib/ai/log.ts), dates already written out.
 */
export type AiLineData = {
  actionId: string;
  /** May the person looking press Undo (an Owner, and it has not been undone)? */
  canUndo: boolean;
  /** "Undone by Kale, Nov 4, 2026, 2:15 PM. ..."; null until undone. */
  undone: string | null;
};

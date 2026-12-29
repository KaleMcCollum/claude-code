import { type SQL, asc, eq, inArray } from "drizzle-orm";
import type { Queryable } from "@/db/client";
import { aiActions, users } from "@/db/schema";
import { isUuid } from "../sections";

/**
 * Reading the log of what the AI did (Phase 5): for the small "AI" mark, the
 * line under a note that says what it did, and the Undo button. Read only.
 */
export type AiActionView = {
  id: string;
  kind: "sort" | "todo" | "proposal";
  noteId: string | null;
  todoId: string | null;
  proposalId: string | null;
  /** What the AI did, in plain words ("Filed under 6.1 Wages"). */
  summary: string;
  at: Date;
  /** The person whose press or saved note it ran for. */
  forName: string | null;
  undoneAt: Date | null;
  undoneByName: string | null;
  /** What Undo did, in a sentence. Null until undone. */
  undoResult: string | null;
};

async function read(q: Queryable, where: SQL): Promise<AiActionView[]> {
  const rows = await q.select().from(aiActions).where(where).orderBy(asc(aiActions.createdAt), asc(aiActions.id));
  const ids = [...new Set(rows.flatMap((row) => [row.createdBy, row.undoneBy]).filter((id): id is string => id !== null))];
  const names = new Map(
    ids.length === 0 ? [] : (await q.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((row) => [row.id, row.name]),
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    noteId: row.noteId,
    todoId: row.todoId,
    proposalId: row.proposalId,
    summary: row.summary,
    at: row.createdAt,
    forName: names.get(row.createdBy) ?? null,
    undoneAt: row.undoneAt,
    undoneByName: row.undoneBy ? (names.get(row.undoneBy) ?? null) : null,
    undoResult: row.undoResult,
  }));
}

/** Everything the AI did from each of these notes, oldest first. Notes it did nothing from are not in the map. */
export async function aiActionsForNotes(q: Queryable, noteIds: string[]): Promise<Map<string, AiActionView[]>> {
  const ids = [...new Set(noteIds.filter(isUuid))];
  const byNote = new Map<string, AiActionView[]>();
  if (ids.length === 0) return byNote;
  for (const action of await read(q, inArray(aiActions.noteId, ids))) {
    if (!action.noteId) continue;
    byNote.set(action.noteId, [...(byNote.get(action.noteId) ?? []), action]);
  }
  return byNote;
}

/** The AI action that made this to-do or this proposal, or null when a person made it. */
export async function aiActionFor(q: Queryable, thing: { todoId: string } | { proposalId: string }): Promise<AiActionView | null> {
  const id = "todoId" in thing ? thing.todoId : thing.proposalId;
  if (!isUuid(id)) return null;
  const [action] = await read(q, "todoId" in thing ? eq(aiActions.todoId, id) : eq(aiActions.proposalId, id));
  return action ?? null;
}

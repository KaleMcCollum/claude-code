import { and, desc, eq, lt, sql } from "drizzle-orm";
import { type Queryable, asUser } from "@/db/client";
import { alias } from "drizzle-orm/pg-core";
import { activityLog, aiActions, notes, users } from "@/db/schema";
import { type Actor, assertCan } from "./permissions";

export type ActivityEntry = {
  action: string;
  entityType: string;
  entityId?: string | null;
  /** One plain sentence, e.g. `Renamed section "Wages" to "Pay"`. */
  summary: string;
  data?: Record<string, unknown>;
};

/**
 * What an activity line about something the AI did carries in its `data`
 * (Phase 5): the mark, the AI action it belongs to (`ai_actions.id`), and
 * the note it came from, if any. The line's `userId` is the person the job
 * ran for; its sentence starts with "AI".
 */
export function aiLogData(run: { actionId: string; noteId: string | null }): Record<string, unknown> {
  return { ai: true, aiActionId: run.actionId, noteId: run.noteId };
}

/** Record who did what, when. Every change in the app writes one of these. */
export async function logActivity(
  q: Queryable,
  userId: string | null,
  entry: ActivityEntry,
): Promise<void> {
  await q.insert(activityLog).values({
    userId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    summary: entry.summary,
    data: entry.data ?? null,
  });
}

export type ActivityRow = {
  id: number;
  at: Date;
  /** Who did it (empty for the app itself). */
  userName: string | null;
  summary: string;
  /** The AI did this, for the person named (shown with the small mark "AI"). */
  byAi: boolean;
  /** The AI action behind the line and whether it has been undone; null for a person's own line. */
  aiActionId: string | null;
  aiUndone: boolean;
  /** Who pressed Undo on it and when, and what that did; null until undone. */
  aiUndoneByName: string | null;
  aiUndoneAt: Date | null;
  aiUndoResult: string | null;
  /** The note the AI worked from (not removed), for a link to it; null for a draft from a discussion. */
  aiNote: { id: string; logDate: string } | null;
};

const undoer = alias(users, "undoer");

/**
 * The global activity log, newest first, a page at a time. `before` is the id
 * of the last row of the previous page. Owners only (it is shown in Settings).
 */
export async function listActivity(
  actor: Actor,
  options: { before?: number; limit?: number } = {},
): Promise<{ rows: ActivityRow[]; more: boolean }> {
  assertCan(actor, "settings");
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const rows = await asUser(actor.id, (tx) =>
    tx
      .select({
        id: activityLog.id,
        at: activityLog.at,
        userName: users.name,
        summary: activityLog.summary,
        byAi: sql<boolean>`coalesce(${activityLog.data} ->> 'ai', '') = 'true'`,
        aiActionId: aiActions.id,
        aiUndone: sql<boolean>`${aiActions.undoneAt} is not null`,
        aiUndoneByName: undoer.name,
        aiUndoneAt: aiActions.undoneAt,
        aiUndoResult: aiActions.undoResult,
        noteId: notes.id,
        noteLogDate: notes.logDate,
      })
      .from(activityLog)
      .leftJoin(users, eq(users.id, activityLog.userId))
      // (Only the AI's own lines point at an action: the line for an Undo does not get the mark or a second Undo.)
      .leftJoin(
        aiActions,
        and(sql`${activityLog.data} ->> 'ai' = 'true'`, sql`${aiActions.id}::text = ${activityLog.data} ->> 'aiActionId'`),
      )
      .leftJoin(undoer, eq(undoer.id, aiActions.undoneBy))
      .leftJoin(notes, and(eq(notes.id, aiActions.noteId), sql`${notes.removedAt} is null`))
      .where(options.before ? lt(activityLog.id, options.before) : undefined)
      .orderBy(desc(activityLog.id))
      .limit(limit + 1),
  );
  return {
    rows: rows.slice(0, limit).map(({ noteId, noteLogDate, ...row }) => ({
      ...row,
      aiNote: noteId && noteLogDate ? { id: noteId, logDate: noteLogDate } : null,
    })),
    more: rows.length > limit,
  };
}

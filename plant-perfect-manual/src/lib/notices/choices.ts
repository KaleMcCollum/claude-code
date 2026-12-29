import { eq } from "drizzle-orm";
import { type Queryable, asUser } from "@/db/client";
import { notificationChoices } from "@/db/schema";
import { logActivity } from "../activity";
import { type Actor, AppError, assertCan } from "../permissions";
import { NOTICE_LABELS, type NoticeKind, isNoticeKind, noticeKindsFor, noticeStartsOn } from "./kinds";

/**
 * Each person's own choices about emails. A row is stored only once the
 * person has chosen; until then a kind is at its usual choice
 * (`noticeStartsOn`). Sign-in emails are not a choice: they are always sent.
 */

export type NoticeChoice = { kind: NoticeKind; label: string; on: boolean };

/** Is this kind on for this person? `stored` is their own rows. */
export function noticeIsOn(kind: NoticeKind, permissions: readonly string[], stored: ReadonlyMap<NoticeKind, boolean>): boolean {
  if (!noticeKindsFor(permissions).includes(kind)) return false;
  return stored.get(kind) ?? noticeStartsOn(kind, permissions);
}

/** The choices the Your emails page shows this person: only the kinds that can reach them. */
export async function loadNoticeChoices(q: Queryable, actor: Pick<Actor, "id" | "permissions">): Promise<NoticeChoice[]> {
  const rows = await q.select({ kind: notificationChoices.kind, isOn: notificationChoices.isOn }).from(notificationChoices).where(eq(notificationChoices.userId, actor.id));
  const stored = new Map(rows.map((row) => [row.kind, row.isOn]));
  return noticeKindsFor(actor.permissions).map((kind) => ({ kind, label: NOTICE_LABELS[kind], on: noticeIsOn(kind, actor.permissions, stored) }));
}

export const CHOICES_UNREADABLE = "Your choices could not be read, so nothing was saved. Reload the page and try again.";

/**
 * Save the Your emails form: `input` says on or off for each kind the
 * person can get. Only what differs from now is written, each with a line
 * in the activity log.
 */
export async function saveNoticeChoices(actor: Actor, input: unknown): Promise<{ changed: boolean }> {
  assertCan(actor, "read");
  const mine = noticeKindsFor(actor.permissions);
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new AppError(CHOICES_UNREADABLE);
  const wanted = new Map<NoticeKind, boolean>();
  for (const [kind, on] of Object.entries(input)) {
    if (!isNoticeKind(kind) || typeof on !== "boolean") throw new AppError(CHOICES_UNREADABLE);
    // (A kind that cannot reach this person is not theirs to set.)
    if (!mine.includes(kind)) throw new AppError(CHOICES_UNREADABLE);
    wanted.set(kind, on);
  }
  return asUser(actor.id, async (tx) => {
    const current = new Map((await loadNoticeChoices(tx, actor)).map((choice) => [choice.kind, choice.on]));
    let changed = false;
    for (const [kind, on] of wanted) {
      if (current.get(kind) === on) continue;
      const now = new Date();
      await tx
        .insert(notificationChoices)
        .values({ userId: actor.id, kind, isOn: on, updatedAt: now })
        .onConflictDoUpdate({ target: [notificationChoices.userId, notificationChoices.kind], set: { isOn: on, updatedAt: now } });
      await logActivity(tx, actor.id, {
        action: "notice_choice.changed",
        entityType: "notice_choice",
        entityId: kind,
        summary: `Switched ${on ? "on" : "off"} their own email "${NOTICE_LABELS[kind]}"`,
        data: { kind, on },
      });
      changed = true;
    }
    return { changed };
  });
}

/** For the sender: everyone's stored choices, by person. Read with full access. */
export async function loadAllChoices(q: Queryable): Promise<Map<string, Map<NoticeKind, boolean>>> {
  const all = new Map<string, Map<NoticeKind, boolean>>();
  for (const row of await q.select().from(notificationChoices)) {
    const own = all.get(row.userId) ?? new Map<NoticeKind, boolean>();
    own.set(row.kind, row.isOn);
    all.set(row.userId, own);
  }
  return all;
}

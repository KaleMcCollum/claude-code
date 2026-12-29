import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { type Db, getDb } from "@/db/client";
import { noticesSent } from "@/db/schema";
import type { SendEmail } from "../mailer";
import { type DueNotice, findDueDigests, findDueNotices } from "./due";

/**
 * Sending what is owed, each email once.
 *
 * For each email: first a row in `notices_sent` (one per person, kind and
 * thing; only whoever added the row sends), then the send, then the row is
 * stamped as sent. Three short steps, and no transaction is open while the
 * email service is called. An email that failed stays unstamped and is
 * taken again by a later sweep, ten minutes later at the earliest, three
 * tries in all. (One that was sent but could not be stamped may arrive a
 * second time; better than not at all.)
 *
 * This acts for no signed-in person and must see every row, so it runs
 * with full access. Nothing about an email is written to the server's log
 * beyond its kind and whether it went.
 */

export const RETRY_AFTER_MS = 10 * 60 * 1000;
export const MOST_TRIES = 3;

export type SendCounts = { sent: number; failed: number };
export type SweepOptions = { send: SendEmail; baseUrl: string; now?: Date };

/** Take one email to send: true when it is this caller's to send now. */
async function claim(db: Db, notice: DueNotice, now: Date): Promise<string | null> {
  const [added] = await db
    .insert(noticesSent)
    .values({ userId: notice.userId, kind: notice.kind, key: notice.key, createdAt: now, claimedAt: now, attempts: 1 })
    .onConflictDoNothing()
    .returning({ id: noticesSent.id });
  if (added) return added.id;
  // It is there already: sent, being sent right now, or failed a while ago. Only the last is taken again.
  const [again] = await db
    .update(noticesSent)
    .set({ claimedAt: now, attempts: sql`${noticesSent.attempts} + 1` })
    .where(
      and(
        eq(noticesSent.userId, notice.userId),
        eq(noticesSent.kind, notice.kind),
        eq(noticesSent.key, notice.key),
        isNull(noticesSent.sentAt),
        lt(noticesSent.claimedAt, new Date(now.getTime() - RETRY_AFTER_MS)),
        lt(noticesSent.attempts, MOST_TRIES),
      ),
    )
    .returning({ id: noticesSent.id });
  return again?.id ?? null;
}

async function sendAll(db: Db, due: DueNotice[], send: SendEmail, now: Date): Promise<SendCounts> {
  const counts: SendCounts = { sent: 0, failed: 0 };
  for (const notice of due) {
    const id = await claim(db, notice, now);
    if (!id) continue;
    try {
      await send(notice.email);
    } catch {
      counts.failed += 1;
      console.error(`[email] ${notice.kind}: not sent`);
      continue;
    }
    counts.sent += 1;
    await db.update(noticesSent).set({ sentAt: new Date() }).where(eq(noticesSent.id, id)).catch(() => {});
  }
  return counts;
}

/**
 * Send the emails that follow what people just did: a proposal waiting, a
 * decision by one Owner alone, a to-do given. Called after the screen
 * actions that can cause one, and by the daily call, which catches
 * anything that was missed.
 */
export async function sendDueNotices(options: SweepOptions): Promise<SendCounts> {
  const now = options.now ?? new Date();
  const db = await getDb();
  // (Read in one go, in a transaction of its own that is closed before anything is sent.)
  const due = await db.transaction((tx) => findDueNotices(tx, { now, baseUrl: options.baseUrl }));
  return sendAll(db, due, options.send, now);
}

/** Send today's morning emails. Once a day per person, however often it is called. */
export async function sendDigests(options: SweepOptions): Promise<SendCounts> {
  const now = options.now ?? new Date();
  const db = await getDb();
  const due = await db.transaction((tx) => findDueDigests(tx, { now, baseUrl: options.baseUrl }));
  return sendAll(db, due, options.send, now);
}

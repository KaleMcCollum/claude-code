import { createHash, timingSafeEqual } from "node:crypto";
import { type BackupOutcome, runDailyBackup } from "./backups";
import type { SendEmail } from "./mailer";
import { type SendCounts, sendDigests, sendDueNotices } from "./notices/send";

/**
 * What the hosting service's scheduler starts once a day: any email that
 * is still owed, the morning emails, and then the backup. Each step runs
 * on its own, so one that fails does not stop the others, and the whole
 * call is safe to make twice (today's backup is made once; no email goes
 * twice). The emails come first because they are short: the backup takes
 * longer with every uploaded file, and a hosting service that cuts a long
 * request off must not take the day's emails with it.
 */

/** A secret shorter than this is treated as not set. */
export const SHORTEST_SECRET = 32;

/** Is `given` (the request's Authorization header) "Bearer <secret>"? Compared without giving away how much of it was right. */
export function secretMatches(secret: string, given: string | null): boolean {
  if (!given) return false;
  const hash = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(hash(given), hash(`Bearer ${secret}`));
}

export type DailyResult = {
  backup: BackupOutcome;
  notices: SendCounts | "failed";
  digest: SendCounts | "failed";
};

export async function runDaily(options: { send: SendEmail; baseUrl: string | null; now?: Date }): Promise<{ ok: boolean; result: DailyResult }> {
  const { send, baseUrl, now } = options;
  // (Without the app's public address no link can be built, so no email is sent.)
  const step = async (work: (o: { send: SendEmail; baseUrl: string; now?: Date }) => Promise<SendCounts>): Promise<SendCounts | "failed"> => {
    if (!baseUrl) return "failed";
    try {
      return await work({ send, baseUrl, now });
    } catch {
      console.error("[daily] the emails could not be worked out");
      return "failed";
    }
  };
  const notices = await step(sendDueNotices);
  const digest = await step(sendDigests);
  const backup = await runDailyBackup({ now }).catch((): BackupOutcome => "failed");
  const bad = (counts: SendCounts | "failed") => counts === "failed" || counts.failed > 0;
  return { ok: backup !== "failed" && !bad(notices) && !bad(digest), result: { backup, notices, digest } };
}

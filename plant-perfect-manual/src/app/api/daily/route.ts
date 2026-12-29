import { getBaseUrl } from "@/lib/auth/session";
import { SHORTEST_SECRET, runDaily, secretMatches } from "@/lib/daily";
import { sendEmail } from "@/lib/mailer";

/**
 * The one address the hosting service's scheduler calls, once a day: it
 * sends any email that is still owed, sends the morning emails, and then
 * makes the daily backup. Safe to call twice.
 *
 * It is outside the signed-in pages, so it is guarded by a secret from
 * the environment (`CRON_SECRET`), which the scheduler sends as
 * `Authorization: Bearer <secret>`. The secret is read from that header
 * only, never from the address (addresses end up in logs), and is never
 * logged, stored or sent back. This is the only file that names it. With
 * no secret set, or one shorter than 32 characters, this address answers
 * "not found" to everyone and nothing runs.
 *
 * The answer holds counts and states only: no name, no address, no title.
 * Its status is 500 when a step failed or an email is still owed, so the
 * scheduler shows it; called again later the same day it sends what failed.
 */

// The backup of a manual with many uploaded files takes a while.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const plain = (status: number, text: string) =>
  new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

async function daily(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < SHORTEST_SECRET) return plain(404, "Not found");
  if (!secretMatches(secret, request.headers.get("authorization"))) return plain(401, "Not allowed");
  // (In production the address in emails comes from configuration, never from this request.)
  const baseUrl = await getBaseUrl().catch(() => null);
  const { ok, result } = await runDaily({ send: sendEmail, baseUrl });
  return Response.json(result, { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } });
}

// (Schedulers differ in which of the two they send.)
export const GET = daily;
export const POST = daily;

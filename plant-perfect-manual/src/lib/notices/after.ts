import "server-only";
import { after } from "next/server";
import { getBaseUrl } from "../auth/session";
import { sendEmail } from "../mailer";
import { sendDueNotices } from "./send";

/**
 * For the screen actions that can cause an email (a proposal made or
 * approved, a to-do given, something the AI made): once the answer to the
 * press has been sent, send what is owed. The press never waits for an
 * email and never fails because of one; whatever goes wrong is left for
 * the next sweep and the daily call.
 *
 * The address for the links is worked out now, while the request is still
 * here, and handed on.
 */
export async function sendNoticesAfterThis(): Promise<void> {
  try {
    const sweep = await noticeSweep();
    if (sweep) after(sweep);
  } catch {
    // (Nothing about an email may ever fail the press that caused it.)
  }
}

/** The sweep itself, to run after other work that was put off (the AI sorting a saved note). Null when no link could be built. */
export async function noticeSweep(): Promise<(() => Promise<void>) | null> {
  let baseUrl: string;
  try {
    baseUrl = await getBaseUrl();
  } catch {
    return null;
  }
  return async () => {
    try {
      await sendDueNotices({ send: sendEmail, baseUrl });
    } catch {
      console.error("[email] the emails could not be worked out");
    }
  };
}

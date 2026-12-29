"use server";

import { type ActionResult, runAction } from "@/lib/actions";
import { saveNoticeChoices } from "@/lib/notices/choices";

/**
 * Save on the Your emails page: on or off for each kind of email, for the
 * signed-in person only. Everything arriving here comes from a browser;
 * the rules check every value, and the database lets a person change only
 * their own choices.
 */
export async function saveNoticeChoicesAction(choices: unknown): Promise<ActionResult> {
  return runAction(async (actor) => {
    const result = await saveNoticeChoices(actor, choices);
    return result.changed ? "Saved." : "No changes to save.";
  });
}

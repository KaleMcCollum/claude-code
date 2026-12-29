import { type UploadSuggestion, suggestForDocument } from "@/lib/ai/upload";
import { getCurrentUser } from "@/lib/auth/session";
import { fromOwnPage } from "@/lib/own-page";
import { can } from "@/lib/permissions";

/**
 * After an upload on the Documents page: what the AI suggests for the
 * file, or nothing (Phase 5). Saves nothing.
 *
 * This is a route and not a button's action on purpose. The page asks by
 * itself after each upload, with no press, and the answer can take many
 * seconds. A browser tab sends its actions one at a time, so as an action
 * this wait would hold up whatever the person presses next (Rename on the
 * file they just added). A plain request waits beside them instead.
 *
 * Nothing a layout checks applies to a route, so it checks everything
 * itself on every request: it comes from one of the app's own pages, the
 * person is signed in and may manage records (the rule function checks
 * that again). Whatever goes wrong, the answer is "no suggestion": the
 * upload is already saved either way.
 */

/** The look at one file has its own deadline, well inside this. */
export const maxDuration = 60;

function answer(suggestion: UploadSuggestion | null, status = 200): Response {
  return Response.json({ suggestion }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  if (!fromOwnPage(request)) return answer(null, 403);
  const actor = await getCurrentUser();
  if (!actor) return answer(null, 401);
  if (!can(actor, "manage_records")) return answer(null, 403);
  try {
    const sent = (await request.json()) as { documentId?: unknown } | null;
    const documentId = sent?.documentId;
    return answer(typeof documentId === "string" ? await suggestForDocument(actor, documentId) : null);
  } catch {
    return answer(null);
  }
}

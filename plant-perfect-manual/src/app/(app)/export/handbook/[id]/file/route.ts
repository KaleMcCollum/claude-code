import { getCurrentUser } from "@/lib/auth/session";
import { exportHandbook } from "@/lib/export";
import { EXPORT_NOT_FROM_THE_APP, asExportProblem, backTo, fileAnswer, fromOwnForm, handbookPageAfter, isPlainRefusal, plainAnswer } from "@/lib/export/request";

/**
 * Makes the file of one saved handbook, as a Word file or a PDF, sent back
 * as a download. Owners only (the rules check, `exportHandbook`); the
 * sign-in and where the form came from are checked here, because nothing a
 * layout checks applies to a route like this one. An export changes
 * nothing in the app. When no file can be made the person is sent back to
 * the handbook's page, which says why.
 */

export const maxDuration = 120;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const actor = await getCurrentUser();
  if (!actor) return backTo("/export/handbook");
  if (!fromOwnForm(request)) return plainAnswer(403, EXPORT_NOT_FROM_THE_APP);
  const { id } = await context.params;
  try {
    const form = await request.formData();
    return fileAnswer(await exportHandbook(actor, id, form.get("format")));
  } catch (error) {
    if (isPlainRefusal(error)) return plainAnswer(403, error.message);
    const problem = asExportProblem(error);
    if (problem !== error) console.error(error);
    return backTo(handbookPageAfter(problem, id));
  }
}

import { getCurrentUser } from "@/lib/auth/session";
import { exportSections } from "@/lib/export";
import {
  EXPORT_NOT_FROM_THE_APP,
  type ExportFormValues,
  asExportProblem,
  backTo,
  exportPageAfter,
  fileAnswer,
  fromOwnForm,
  isPlainRefusal,
  plainAnswer,
  readExportForm,
} from "@/lib/export/request";

/**
 * Makes the file the Export page asks for: the ticked sections as a Word
 * file or a PDF, sent back as a download. The page's form is a plain form,
 * so this works on any phone.
 *
 * Nothing a layout checks applies to a route like this one, so it checks
 * the sign-in itself, that the form was on a page of this app, and (in the
 * rules, `exportSections`) the person's permission and every value. An
 * export changes nothing in the app. When no file can be made the person
 * is sent back to the Export page, which says why and still has their
 * ticks.
 */

// A long selection with many pictures takes a while to make.
export const maxDuration = 120;

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentUser();
  // (The Export page sends someone who is signed out on to the sign-in page.)
  if (!actor) return backTo("/export");
  if (!fromOwnForm(request)) return plainAnswer(403, EXPORT_NOT_FROM_THE_APP);

  let sent: ExportFormValues = { sectionIds: [], discussion: false, format: null };
  try {
    sent = readExportForm(await request.formData());
    return fileAnswer(await exportSections(actor, sent));
  } catch (error) {
    if (isPlainRefusal(error)) return plainAnswer(403, error.message);
    const problem = asExportProblem(error);
    if (problem !== error) console.error(error);
    return backTo(exportPageAfter(problem, sent));
  }
}

import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { FULL_EXPORT_PROBLEM, archiveName, buildArchive } from "@/lib/archive";
import { getCurrentUser } from "@/lib/auth/session";
import { EXPORT_NOT_FROM_THE_APP, backTo, fromOwnForm, plainAnswer } from "@/lib/export/request";
import { contentDisposition } from "@/lib/file-kinds";
import { can } from "@/lib/permissions";

/**
 * "Download a full export" in Settings: one .zip file with every record
 * as readable text files and every uploaded file. Owners only.
 *
 * Nothing a layout checks applies to a route like this one, so it checks
 * the sign-in itself, that the form was on a page of this app, and the
 * permission. Like every export it changes nothing: not even a line in
 * the activity log. The archive is made in a private temporary file
 * first, so a failure is a clear answer (the person is sent back to
 * Settings, which says it) and never half a download; that
 * file is thrown away when the download has ended, whether it worked or
 * not.
 */

export const maxDuration = 300;

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentUser();
  if (!actor) return backTo("/settings");
  if (!fromOwnForm(request)) return plainAnswer(403, EXPORT_NOT_FROM_THE_APP);
  if (!can(actor, "settings")) return plainAnswer(403, "You don't have permission to do that.");

  let archive: Awaited<ReturnType<typeof buildArchive>>;
  try {
    archive = await buildArchive();
  } catch (error) {
    console.error("[export] the full export could not be made", error);
    // Back to Settings, which says so in its own frame (a bare page of text would leave the person with no way on).
    return backTo(`/settings?${FULL_EXPORT_PROBLEM.name}=${FULL_EXPORT_PROBLEM.value}`);
  }
  const file = createReadStream(archive.path);
  // (Ended, failed or given up by the browser: the temporary file goes either way.)
  file.once("close", () => void archive.cleanup().catch(() => {}));
  return new Response(Readable.toWeb(file) as ReadableStream<Uint8Array>, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": contentDisposition("attachment", archiveName("export")),
      "Content-Length": String(archive.bytes),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

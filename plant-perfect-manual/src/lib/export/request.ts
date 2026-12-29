import { contentDisposition } from "../file-kinds";
import { fromOwnPage } from "../own-page";
import { AppError } from "../permissions";
import { isUuid } from "../sections";
import { isExportFileType } from "../settings";
import type { ExportFile } from "./index";
import { EXPORT_PROBLEMS, ExportProblem, type ExportProblemCode, characterSentence, isExportProblemCode } from "./problems";

/**
 * What the two export addresses share (`/export/file` and
 * `/export/handbook/[id]/file`): each takes a plain form sent by a page of
 * the app and answers with the file as a download, or sends the person
 * back to the page with the reason as a short code in the address. The
 * sentence for a code is fixed and never travels in the address.
 *
 * This file imports none of the libraries that make a file, so the pages
 * can use it to read their own address.
 */

export const EXPORT_SIGNED_OUT = "You have been signed out. Sign in again, then press Export again.";
/**
 * (The second sentence is for a browser from before 2023, which does not
 * say where a plain form was sent from: the person did press Export here.)
 */
export const EXPORT_NOT_FROM_THE_APP =
  "That did not come from a page of this app, so no file was made. If you pressed Export in this app, update this browser or use another one, then try again.";

/** The names of the form's boxes, and of the same values in the Export page's address. */
export const EXPORT_FIELDS = { section: "s", discussion: "discussion", format: "format" } as const;
/** The value the discussion box sends when it is ticked. */
export const DISCUSSION_TICKED = "yes";
/** Ticks are carried back in the address only up to this many, so the address stays short enough for any browser. */
export const MOST_TICKS_KEPT = 120;

/**
 * Does this request come from a plain form on one of the app's own pages?
 *
 * A browser names the page's site in `Origin`, as for the app's other
 * requests (`fromOwnPage`). But the app tells browsers never to pass an
 * address on (`Referrer-Policy: no-referrer`), and under that rule a
 * browser sends `Origin: null` with a plain form. It then still says, in
 * `Sec-Fetch-Site`, whether the form was on this same site; a page cannot
 * set that header itself. So: the named site must be this one, or no site
 * is named and the browser says "same-origin".
 *
 * (Seen with a real browser: Chromium sends `Origin: null` here. Browsers
 * send `Sec-Fetch-Site` only to an https address or to localhost, which is
 * where the app runs. A form from another site never arrives signed in
 * anyway: the sign-in cookie is not sent with one.)
 */
export function fromOwnForm(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin && origin !== "null") return fromOwnPage(request);
  return request.headers.get("sec-fetch-site") === "same-origin";
}

export function plainAnswer(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

/** Send the browser to a page of the app (after a form: with 303, so the page is asked for, not sent to). */
export function backTo(path: string): Response {
  return new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "private, no-store" } });
}

/** The made file as a download. Nothing on the way may keep it, and the browser is told not to guess another type. */
export function fileAnswer(file: ExportFile): Response {
  return new Response(new Uint8Array(file.bytes), {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": contentDisposition("attachment", file.fileName),
      "Content-Length": String(file.bytes.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** What the Export page's form sent, as far as it can be read. The rules check every value again. */
export type ExportFormValues = { sectionIds: unknown[]; discussion: boolean; format: unknown };

export function readExportForm(form: FormData): ExportFormValues {
  return {
    sectionIds: form.getAll(EXPORT_FIELDS.section),
    // Ticked means exactly the value the box sends; anything else is official text only.
    discussion: form.get(EXPORT_FIELDS.discussion) === DISCUSSION_TICKED,
    format: form.get(EXPORT_FIELDS.format),
  };
}

/** The names in a page's address that carry why no file was made (`problemQuery`). */
export const PROBLEM_FIELDS = ["problem", "at", "char"] as const;

/** The part of an address that says why no file was made. */
function problemQuery(problem: ExportProblem): URLSearchParams {
  const query = new URLSearchParams({ problem: problem.code });
  if (problem.code === "character" && problem.detail) {
    if (problem.detail.sectionId) query.set("at", problem.detail.sectionId);
    query.set("char", (problem.detail.character.codePointAt(0) ?? 0).toString(16));
  }
  return query;
}

/** Why a file was not made, as a problem with a code. Anything unexpected is "could not be made". */
export function asExportProblem(error: unknown): ExportProblem {
  if (error instanceof ExportProblem) return error;
  return new ExportProblem("failed");
}

/** Is this a refusal to say as it is (no permission), not a problem with the file? */
export function isPlainRefusal(error: unknown): error is AppError {
  return error instanceof AppError && !(error instanceof ExportProblem);
}

/** The Export page's address after a refusal: the reason, and the person's ticks and file type (never the discussion box). */
export function exportPageAfter(problem: ExportProblem, sent: ExportFormValues): string {
  const query = problemQuery(problem);
  const ticks = [...new Set(sent.sectionIds.filter((id): id is string => typeof id === "string" && isUuid(id)).map((id) => id.toLowerCase()))];
  if (ticks.length <= MOST_TICKS_KEPT) for (const id of ticks) query.append(EXPORT_FIELDS.section, id);
  if (isExportFileType(sent.format)) query.set(EXPORT_FIELDS.format, sent.format);
  return `/export?${query.toString()}`;
}

/** A handbook's page after a refusal; the list of handbooks when the handbook itself is not there. */
export function handbookPageAfter(problem: ExportProblem, handbookId: string): string {
  if (problem.code === "no_handbook" || !isUuid(handbookId)) return `/export/handbook?problem=no_handbook`;
  return `/export/handbook/${handbookId.toLowerCase()}?${problemQuery(problem).toString()}`;
}

type Query = { [key: string]: string | string[] | undefined };
const one = (value: string | string[] | undefined): string => (typeof value === "string" ? value : "");

/**
 * The sentence for the reason in a page's address, or null when there is
 * none (or it is not one of the app's). `nameOf` gives the words for the
 * section the address names ("2.1 Wages"), from what the page itself read;
 * nothing but a code, an id and a character's number is ever taken from
 * the address.
 */
export function problemSentence(query: Query, nameOf: (sectionId: string) => string | null, title = "the title"): string | null {
  const code = one(query.problem);
  if (!isExportProblemCode(code)) return null;
  if (code !== "character") return EXPORT_PROBLEMS[code as Exclude<ExportProblemCode, "character">];
  const at = one(query.at);
  const where = at === "" ? title : isUuid(at) ? nameOf(at.toLowerCase()) : null;
  const number = /^[0-9a-f]{1,6}$/.test(one(query.char)) ? Number.parseInt(one(query.char), 16) : Number.NaN;
  // (Only a character that can be shown: not a control character, not half of a pair.)
  const shown = number > 0x20 && number <= 0x10ffff && !(number >= 0x7f && number <= 0x9f) && !(number >= 0xd800 && number <= 0xdfff);
  if (where === null || !shown) return EXPORT_PROBLEMS.failed;
  return characterSentence(where, String.fromCodePoint(number));
}

import { eq } from "drizzle-orm";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { documents, settings } from "@/db/schema";
import { logActivity } from "./activity";
import { type Actor, AppError, assertCan } from "./permissions";
import { isTextPictureKind } from "./record-fields";
import { isUuid } from "./sections";
import { formatDateKey, isDateKey } from "./time";

/** Things Owners can change on the Settings page. */
export type AppSettings = {
  /** Target opening day, e.g. "2027-03-01". Drives the countdown on Today. */
  openingDate: string;
  /** A section counts as stale after this many days without an update. */
  staleDays: number;
  /** "Use AI" (Phase 5). Off until an Owner turns it on. While off, nothing is ever sent to the AI. */
  aiOn: boolean;
  /** True: a note is sorted by the AI when it is saved. False: only when someone presses Sort with AI. */
  aiSortAuto: boolean;
  /** The file type the Export page starts with (Phase 6). The person still chooses on the page. */
  exportFileType: ExportFileType;
  /** The picture of the library used as the logo on exports; null means the built-in Plant Perfect logo. */
  exportLogoDocumentId: string | null;
};

export const EXPORT_FILE_TYPES = ["word", "pdf"] as const;
export type ExportFileType = (typeof EXPORT_FILE_TYPES)[number];
export const EXPORT_FILE_TYPE_LABELS: Record<ExportFileType, string> = { word: "Word", pdf: "PDF" };

export function isExportFileType(value: unknown): value is ExportFileType {
  return value === "word" || value === "pdf";
}

export const DEFAULT_SETTINGS: AppSettings = {
  openingDate: "2027-03-01",
  staleDays: 30,
  aiOn: false,
  aiSortAuto: true,
  exportFileType: "word",
  exportLogoDocumentId: null,
};

const MIN_STALE_DAYS = 1;
const MAX_STALE_DAYS = 365;

function validStaleDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_STALE_DAYS &&
    value <= MAX_STALE_DAYS
  );
}

/** Current settings. Anything not yet set (or unreadable) uses its default. */
export async function loadSettings(q: Queryable): Promise<AppSettings> {
  const rows = await q.select({ key: settings.key, value: settings.value }).from(settings);
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const openingDate = stored.get("opening_date");
  const staleDays = stored.get("stale_days");
  const aiOn = stored.get("ai_on");
  const aiSortAuto = stored.get("ai_sort_auto");
  const exportFileType = stored.get("export_file_type");
  const exportLogo = stored.get("export_logo_document_id");
  return {
    exportFileType: isExportFileType(exportFileType) ? exportFileType : DEFAULT_SETTINGS.exportFileType,
    exportLogoDocumentId: typeof exportLogo === "string" && isUuid(exportLogo) ? exportLogo.toLowerCase() : null,
    aiOn: typeof aiOn === "boolean" ? aiOn : DEFAULT_SETTINGS.aiOn,
    aiSortAuto: typeof aiSortAuto === "boolean" ? aiSortAuto : DEFAULT_SETTINGS.aiSortAuto,
    openingDate: isDateKey(openingDate) ? openingDate : DEFAULT_SETTINGS.openingDate,
    staleDays: validStaleDays(staleDays) ? staleDays : DEFAULT_SETTINGS.staleDays,
  };
}

type SettingChange = { key: string; value: unknown; summary: string };

/** Store each changed setting, with one activity line for each. */
async function writeChanges(tx: Tx, actor: Actor, changes: SettingChange[], now: Date): Promise<void> {
  for (const change of changes) {
    await tx
      .insert(settings)
      .values({ key: change.key, value: change.value, updatedAt: now, updatedBy: actor.id })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: change.value, updatedAt: now, updatedBy: actor.id },
      });
    await logActivity(tx, actor.id, {
      action: "setting.changed",
      entityType: "setting",
      entityId: change.key,
      summary: change.summary,
      data: { key: change.key, value: change.value },
    });
  }
}

/**
 * The two AI choices (Phase 5): whether the AI is used at all, and whether
 * a note is sorted when it is saved or only when someone presses Sort with
 * AI. The key is not a setting: it is never stored, shown or read here.
 */
export async function saveAiSettings(
  actor: Actor,
  input: { aiOn: unknown; aiSortAuto: unknown },
): Promise<{ changed: boolean }> {
  assertCan(actor, "settings");
  const { aiOn, aiSortAuto } = input;
  if (typeof aiOn !== "boolean" || typeof aiSortAuto !== "boolean") {
    throw new AppError("The AI choices could not be read, so nothing was saved. Reload the page and try again.");
  }
  return asUser(actor.id, async (tx) => {
    const current = await loadSettings(tx);
    const changes: SettingChange[] = [];
    if (current.aiOn !== aiOn) {
      changes.push({ key: "ai_on", value: aiOn, summary: aiOn ? "Turned AI on" : "Turned AI off" });
    }
    if (current.aiSortAuto !== aiSortAuto) {
      changes.push({
        key: "ai_sort_auto",
        value: aiSortAuto,
        summary: aiSortAuto
          ? "Set AI sorting to: when a note is saved"
          : "Set AI sorting to: only when someone presses Sort with AI",
      });
    }
    await writeChanges(tx, actor, changes, new Date());
    return { changed: changes.length > 0 };
  });
}

export const LOGO_NOT_A_PICTURE = "That file can't be the logo: a logo is a JPEG, PNG or WebP picture. Nothing was changed.";
export const LOGO_NOT_FOUND = "That picture could not be found in Documents (it may have been removed), so the logo was not changed.";

/**
 * The export defaults (Phase 6): the file type the Export page starts
 * with, and the logo on exported files. `logoDocumentId` is a picture of
 * the library (uploaded from Settings through the ordinary upload), or
 * null for the built-in Plant Perfect logo. Whether discussion goes into
 * an export is not a setting and never will be: it is ticked on the Export
 * page, each time.
 */
export async function saveExportSettings(
  actor: Actor,
  input: { fileType: unknown; logoDocumentId: unknown },
): Promise<{ changed: boolean }> {
  assertCan(actor, "settings");
  const { fileType, logoDocumentId } = input;
  if (!isExportFileType(fileType) || !(logoDocumentId === null || (typeof logoDocumentId === "string" && isUuid(logoDocumentId)))) {
    throw new AppError("The export choices could not be read, so nothing was saved. Reload the page and try again.");
  }
  const logoId = logoDocumentId === null ? null : logoDocumentId.toLowerCase();
  return asUser(actor.id, async (tx) => {
    const current = await loadSettings(tx);
    const changes: SettingChange[] = [];
    if (current.exportFileType !== fileType) {
      changes.push({
        key: "export_file_type",
        value: fileType,
        summary: `Set the file type chosen first on the Export page to ${EXPORT_FILE_TYPE_LABELS[fileType]}`,
      });
    }
    if (current.exportLogoDocumentId !== logoId) {
      if (logoId !== null) {
        const [picture] = await tx
          .select({ kind: documents.kind, removedAt: documents.removedAt })
          .from(documents)
          .where(eq(documents.id, logoId));
        if (!picture || picture.removedAt) throw new AppError(LOGO_NOT_FOUND);
        if (!isTextPictureKind(picture.kind)) throw new AppError(LOGO_NOT_A_PICTURE);
      }
      changes.push({
        key: "export_logo_document_id",
        // (A setting always holds a value: no picture chosen is stored as an empty text.)
        value: logoId ?? "",
        summary: logoId ? "Set the logo on exports to an uploaded picture" : "Set the logo on exports back to the Plant Perfect logo",
      });
    }
    await writeChanges(tx, actor, changes, new Date());
    return { changed: changes.length > 0 };
  });
}

/**
 * The picture Settings names as the logo on exports, when it is still in
 * Documents: its name and where its bytes are. Null means the built-in
 * logo is used, either because none was chosen (`chosen` false) or
 * because the chosen one has been removed since (`chosen` true).
 */
export async function loadExportLogo(
  q: Queryable,
  current?: AppSettings,
): Promise<{ chosen: boolean; picture: { id: string; name: string; kind: string; storageKey: string } | null }> {
  const id = (current ?? (await loadSettings(q))).exportLogoDocumentId;
  if (!id) return { chosen: false, picture: null };
  const [row] = await q
    .select({ id: documents.id, name: documents.name, kind: documents.kind, storageKey: documents.storageKey, removedAt: documents.removedAt })
    .from(documents)
    .where(eq(documents.id, id));
  if (!row || row.removedAt || !isTextPictureKind(row.kind)) return { chosen: true, picture: null };
  return { chosen: true, picture: { id: row.id, name: row.name, kind: row.kind, storageKey: row.storageKey } };
}

export async function saveSettings(
  actor: Actor,
  input: { openingDate: unknown; staleDays: unknown },
): Promise<{ changed: boolean }> {
  assertCan(actor, "settings");
  if (!isDateKey(input.openingDate)) throw new AppError("Choose the opening date.");
  const staleDays = typeof input.staleDays === "string" ? Number(input.staleDays) : input.staleDays;
  if (!validStaleDays(staleDays)) {
    throw new AppError(
      `Enter a whole number of days between ${MIN_STALE_DAYS} and ${MAX_STALE_DAYS}.`,
    );
  }
  const next = { openingDate: input.openingDate, staleDays };

  return asUser(actor.id, async (tx) => {
    const current = await loadSettings(tx);
    const now = new Date();
    const changes: SettingChange[] = [];
    if (current.openingDate !== next.openingDate) {
      changes.push({
        key: "opening_date",
        value: next.openingDate,
        summary: `Changed the opening date to ${formatDateKey(next.openingDate)}`,
      });
    }
    if (current.staleDays !== next.staleDays) {
      changes.push({
        key: "stale_days",
        value: next.staleDays,
        summary: `Changed when sections count as stale to ${next.staleDays} days`,
      });
    }
    await writeChanges(tx, actor, changes, now);
    return { changed: changes.length > 0 };
  });
}

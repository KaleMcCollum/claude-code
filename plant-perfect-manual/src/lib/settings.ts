import { type Queryable, type Tx, asUser } from "@/db/client";
import { settings } from "@/db/schema";
import { logActivity } from "./activity";
import { type Actor, AppError, assertCan } from "./permissions";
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
};

export const DEFAULT_SETTINGS: AppSettings = {
  openingDate: "2027-03-01",
  staleDays: 30,
  aiOn: false,
  aiSortAuto: true,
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
  return {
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

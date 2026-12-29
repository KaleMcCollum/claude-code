import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeftIcon } from "@/components/icons";
import { SamePerson } from "@/components/SamePerson";
import { asUser } from "@/db/client";
import { requirePermission } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/time";
import { aiKeyState } from "@/lib/ai/client";
import { ProblemNotice } from "@/components/export/ProblemNotice";
import { FULL_EXPORT_FAILED, FULL_EXPORT_PROBLEM } from "@/lib/archive";
import { BACKUP_INTRO, backupStatusWords, loadBackupStatus } from "@/lib/backups";
import { loadExportLogo, loadSettings } from "@/lib/settings";
import { listRoles, listUsers } from "@/lib/users";
import { AiSettingsPanel } from "./AiSettingsPanel";
import { ExportSettingsPanel } from "./ExportSettingsPanel";
import { TodaySettingsPanel } from "./TodaySettingsPanel";
import { UsersPanel } from "./UsersPanel";

export const metadata: Metadata = { title: "Settings" };

const FULL_EXPORT_FIELDS = [FULL_EXPORT_PROBLEM.name] as const;

/** Only go back to a page inside this app. */
function safeReturnPath(value: string | string[] | undefined): string {
  if (typeof value !== "string") return "/";
  // A single leading slash followed by ordinary path characters only.
  if (!/^\/[A-Za-z0-9\-._~/]*$/.test(value) || value.startsWith("//")) return "/";
  if (value.startsWith("/settings")) return "/";
  return value;
}

/**
 * Settings is the one screen that opens as its own page, without the
 * sidebar, with a Back button. Owners only.
 */
export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[]; problem?: string | string[] }>;
}) {
  const user = await requirePermission("manage_users");
  const params = await searchParams;
  const backTo = safeReturnPath(params.from);
  // (Only this one code is known here; the sentence for it is fixed.)
  const fullExportFailed = params[FULL_EXPORT_PROBLEM.name] === FULL_EXPORT_PROBLEM.value;
  const [users, { roles, settings, logo, backups }] = await Promise.all([
    listUsers(user),
    asUser(user.id, async (tx) => {
      const settings = await loadSettings(tx);
      return { roles: await listRoles(tx), settings, logo: await loadExportLogo(tx, settings), backups: await loadBackupStatus(tx) };
    }),
  ]);

  const backupWords = backupStatusWords(backups);

  return (
    <main className="plain-page">
      {/* As on the other signed-in pages: if someone else signs in from another page of this browser, this page loads itself again. */}
      <SamePerson userId={user.id} />
      <Link href={backTo} className="btn back-link">
        <ArrowLeftIcon size={18} /> Back
      </Link>
      <h1>Settings</h1>

      <section className="settings-section" aria-labelledby="users-heading">
        <h2 id="users-heading">Users</h2>
        <UsersPanel
          roles={roles}
          users={users.map((row) => ({
            id: row.id,
            name: row.name,
            email: row.email,
            roleKey: row.roleKey,
            added: formatDate(row.createdAt),
            lastActive: row.lastActiveAt ? formatDateTime(row.lastActiveAt) : "Not yet signed in",
            isYou: row.id === user.id,
          }))}
        />
      </section>

      <section className="settings-section" aria-labelledby="today-heading">
        <h2 id="today-heading">Today page</h2>
        <TodaySettingsPanel openingDate={settings.openingDate} staleDays={settings.staleDays} />
      </section>

      <section className="settings-section" aria-labelledby="ai-heading">
        <h2 id="ai-heading">AI</h2>
        {/* Only whether a key is set is ever read here: the key itself never leaves the server's environment. */}
        <AiSettingsPanel aiOn={settings.aiOn} aiSortAuto={settings.aiSortAuto} keyState={aiKeyState()} />
      </section>

      <section className="settings-section" aria-labelledby="exports-heading">
        <h2 id="exports-heading">Exports</h2>
        <ExportSettingsPanel
          fileType={settings.exportFileType}
          // The built-in logo; a picture uploaded here; or one that was chosen and has since been removed from Documents.
          logo={logo.picture ? { state: "uploaded", name: logo.picture.name } : { state: logo.chosen ? "removed" : "built_in" }}
        />
      </section>

      <section className="settings-section" aria-labelledby="activity-heading">
        <h2 id="activity-heading">Activity log</h2>
        <p>
          <Link className="tap-link" href="/settings/activity">
            See every change, who made it and when
          </Link>
        </p>
      </section>

      <section className="settings-section" aria-labelledby="backups-heading">
        <h2 id="backups-heading">Backups and export</h2>
        <p>{BACKUP_INTRO}</p>
        <div className="backup-status" role="status" aria-label="Backup status">
          {backupWords.map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
        </div>
        {fullExportFailed && <ProblemNotice forget={FULL_EXPORT_FIELDS}>{FULL_EXPORT_FAILED}</ProblemNotice>}
        {/* A plain form: the answer is the file itself, as a download. */}
        <form method="post" action="/settings/export" aria-label="Full export">
          <button type="submit" className="btn">
            Download a full export
          </button>
        </form>
        <p className="muted small">
          One .zip file with every record as readable text files and every uploaded file. It holds everything in the
          manual, so keep it somewhere safe. It can be large.
        </p>
      </section>

      <section className="settings-section" aria-labelledby="later-heading">
        <h2 id="later-heading">Owner Guide</h2>
        <p className="muted">The one-page Owner Guide is added here when the app goes online.</p>
      </section>
    </main>
  );
}

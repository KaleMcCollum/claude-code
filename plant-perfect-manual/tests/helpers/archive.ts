import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll } from "vitest";
import type { Db } from "@/db/client";
import type { ArchiveManifest, BuiltArchive } from "@/lib/archive";
import { unzip } from "./export";

/** Helpers for the tests of the backup archive, the full export and the restore. */

export function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}

/** The database's own list of tables. */
export async function tableNames(db: Db): Promise<string[]> {
  return rowsOf<{ name: string }>(await db.execute(sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`)).map((t) => t.name);
}

/** Every row of these tables, as the database writes them, in a fixed order. */
export async function everything(db: Db, names: string[]): Promise<Record<string, unknown[]>> {
  const all: Record<string, unknown[]> = {};
  for (const name of names) {
    all[name] = rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(name)} t order by to_jsonb(t)::text`)).map((r) => r.row);
  }
  return all;
}

/** Everything inside an archive, by name, and its manifest. */
export async function openArchive(archive: Pick<BuiltArchive, "path">): Promise<{ entries: Map<string, Buffer>; manifest: ArchiveManifest }> {
  const entries = await unzip(new Uint8Array(await readFile(archive.path)));
  return { entries, manifest: JSON.parse(entries.get("manifest.json")!.toString("utf8")) as ArchiveManifest };
}

/**
 * Gives a test file a temporary folder of its own (archives are made in
 * the system's temporary folder), so that it can say "nothing was left
 * behind" whatever other test files are doing at the same moment.
 */
export function withOwnTempFolder(): void {
  let before: string | undefined;
  let folder: string | null = null;
  beforeAll(async () => {
    before = process.env.TMPDIR;
    folder = await mkdtemp(path.join(os.tmpdir(), "ppf-test-tmp-"));
    process.env.TMPDIR = folder;
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    if (folder) await rm(folder, { recursive: true, force: true });
  });
}

/** The half-made archives lying in the temporary folder right now. */
export async function archivesLeftBehind(): Promise<string[]> {
  return (await readdir(os.tmpdir())).filter((entry) => entry.startsWith("ppf-archive-"));
}

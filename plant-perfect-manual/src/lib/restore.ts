import { createHash } from "node:crypto";
import { type Readable, Transform } from "node:stream";
import { sql } from "drizzle-orm";
import yauzl from "yauzl";
import type { Db } from "@/db/client";
import { ARCHIVE_FORMAT, type ArchiveManifest, archiveTables, databaseSteps, schemaTables } from "./archive";
import { type LocalFileStore, isStorageKey } from "./files";
import { rowsOf } from "./sqlrows";

/**
 * Put a backup archive back: every record into an empty database, every
 * uploaded file back under its key. For `scripts/restore-backup.ts`; no
 * screen reaches this.
 *
 * The database has to be one with every database step applied and
 * first-time setup NOT run: every table empty, except the rows the steps
 * themselves put in (the roles), which the restore replaces with the
 * archive's. Anything else is refused before a single row is written.
 * Everything goes in inside one transaction: all of it or none.
 *
 * Sign-in links and signed-in devices are not in an archive, so everyone
 * signs in again afterwards.
 */

/** A refusal or failure of the restore, in a sentence for whoever runs the script. */
export class RestoreProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RestoreProblem";
  }
}

export type RestoreSummary = { rows: number; tables: number; files: number; filesAlreadyThere: number; missingFiles: number };

type Zip = yauzl.ZipFile;

function openZip(file: string): Promise<Zip> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (error, zip) => (error || !zip ? reject(error ?? new Error("not a zip")) : resolve(zip)));
  });
}

function entriesOf(zip: Zip): Promise<Map<string, yauzl.Entry>> {
  return new Promise((resolve, reject) => {
    const entries = new Map<string, yauzl.Entry>();
    zip.on("entry", (entry: yauzl.Entry) => {
      entries.set(entry.fileName, entry);
      zip.readEntry();
    });
    zip.once("end", () => resolve(entries));
    zip.once("error", reject);
    zip.readEntry();
  });
}

function streamOf(zip: Zip, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (error, stream) => (error || !stream ? reject(error ?? new Error("unreadable")) : resolve(stream))));
}

async function textOf(zip: Zip, entry: yauzl.Entry): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of await streamOf(zip, entry)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const NOT_AN_ARCHIVE = "That file is not a backup of this app (or it is damaged). Nothing was changed.";
/** How many rows go into the database in one command. */
const BATCH = 200;

export async function restoreArchive(db: Db, archivePath: string, options: { files: LocalFileStore | null }): Promise<RestoreSummary> {
  let zip: Zip;
  try {
    zip = await openZip(archivePath);
  } catch {
    throw new RestoreProblem(NOT_AN_ARCHIVE);
  }
  try {
    const entries = await entriesOf(zip).catch(() => {
      throw new RestoreProblem(NOT_AN_ARCHIVE);
    });
    const manifestEntry = entries.get("manifest.json");
    if (!manifestEntry) throw new RestoreProblem(NOT_AN_ARCHIVE);
    let manifest: ArchiveManifest;
    try {
      manifest = JSON.parse(await textOf(zip, manifestEntry)) as ArchiveManifest;
    } catch {
      throw new RestoreProblem(NOT_AN_ARCHIVE);
    }
    if (manifest?.format !== ARCHIVE_FORMAT || typeof manifest.tables !== "object" || !Array.isArray(manifest.files)) {
      throw new RestoreProblem(NOT_AN_ARCHIVE);
    }

    // The archive and this database must be at the same database step.
    const here = await databaseSteps(db);
    if (here.count !== manifest.databaseSteps?.count || here.last !== manifest.databaseSteps?.last) {
      throw new RestoreProblem(
        `That backup was made when the database had ${manifest.databaseSteps?.count ?? "an unknown number of"} steps applied (the last one numbered ${String((manifest.databaseSteps?.count ?? 1) - 1).padStart(4, "0")}); this database has ${here.count}. Use the version of the app the backup was made with, restore, then update. Nothing was changed.`,
      );
    }
    const tables = archiveTables();
    for (const table of tables) {
      if (typeof manifest.tables[table.name] !== "number" || !entries.has(`data/${table.name}.json`)) throw new RestoreProblem(NOT_AN_ARCHIVE);
    }

    // The database must be as the steps left it: nothing in any table but the roles.
    for (const table of schemaTables()) {
      if (table.name === "roles" || table.name === "system_flags") continue;
      const [{ n }] = rowsOf<{ n: number | string }>(await db.execute(sql`select count(*) as n from ${sql.identifier(table.name)}`));
      if (Number(n) !== 0) {
        throw new RestoreProblem(
          `This database is not empty (the table "${table.name}" has rows). A backup is only put back into a new database, with the database steps applied and first-time setup not run. Nothing was changed.`,
        );
      }
    }

    // The files first: a stored file is written once, so this can be run again after a failure.
    let files = 0;
    let filesAlreadyThere = 0;
    for (const file of manifest.files) {
      const entry = entries.get(file.path);
      if (!entry || !isStorageKey(file.key)) throw new RestoreProblem(NOT_AN_ARCHIVE);
      if (!options.files) throw new RestoreProblem("The place for uploaded files has not been set up (FILES_DIR), so the backup's files have nowhere to go. Nothing was changed.");
      const hash = createHash("sha256");
      // (The bytes are fingerprinted on their way through; nothing flows until the store reads.)
      const passing = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          hash.update(chunk);
          done(null, chunk);
        },
      });
      const source = await streamOf(zip, entry);
      source.on("error", (error) => passing.destroy(error));
      source.pipe(passing);
      const wrote = await options.files.restoreFile(file.key, passing);
      const sha256 = wrote ? hash.digest("hex") : await options.files.sha256(file.key);
      if (sha256 !== file.sha256) {
        throw new RestoreProblem(`The file "${file.name}" did not come out of the backup as it went in. The backup may be damaged. No record was put back.`);
      }
      if (wrote) files += 1;
      else filesAlreadyThere += 1;
    }

    let rows = 0;
    await db.transaction(async (tx) => {
      // Rows go in exactly as they were, without the rules for new rows running on them again.
      try {
        await tx.execute(sql`set local session_replication_role = replica`);
      } catch {
        throw new RestoreProblem(
          "This database account may not switch off the rules for new rows, which putting a backup back needs. Run the restore with the database's owner account (the one with full rights). Nothing was changed.",
        );
      }
      await tx.execute(sql`delete from roles`);
      for (const table of tables) {
        const name = sql.identifier(table.name);
        const lines = (await textOf(zip, entries.get(`data/${table.name}.json`) as yauzl.Entry))
          .split("\n")
          .map((line) => line.replace(/,$/, ""))
          .filter((line) => line.startsWith("{"));
        for (let at = 0; at < lines.length; at += BATCH) {
          const batch = `[${lines.slice(at, at + BATCH).join(",")}]`;
          await tx.execute(sql`insert into ${name} select * from jsonb_populate_recordset(null::${name}, ${batch}::jsonb)`);
        }
        const [{ n }] = rowsOf<{ n: number | string }>(await tx.execute(sql`select count(*) as n from ${name}`));
        if (Number(n) !== manifest.tables[table.name]) {
          throw new RestoreProblem(`The table "${table.name}" came out with ${n} rows; the backup says ${manifest.tables[table.name]}. Nothing was changed.`);
        }
        rows += Number(n);
      }
      // The counters that number new rows carry on after the highest number put back.
      const counters = rowsOf<{ table_name: string; column_name: string }>(
        await tx.execute(sql`select table_name, column_name from information_schema.columns where table_schema = 'public' and column_default like 'nextval(%'`),
      );
      for (const counter of counters) {
        const table = sql.identifier(counter.table_name);
        const column = sql.identifier(counter.column_name);
        await tx.execute(
          sql`select setval(pg_get_serial_sequence(${`public.${counter.table_name}`}, ${counter.column_name}), coalesce((select max(${column}) from ${table}), 1), (select max(${column}) from ${table}) is not null)`,
        );
      }
    });
    return { rows, tables: tables.length, files, filesAlreadyThere, missingFiles: manifest.missingFiles?.length ?? 0 };
  } finally {
    zip.close();
  }
}

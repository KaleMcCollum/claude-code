import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { finished } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import yazl from "yazl";
import { type Db, type Queryable, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { downloadName } from "./file-kinds";
import { type FileStore, isStorageKey, localFileStore } from "./files";
import type { DocKind } from "./record-fields";
import { rowsOf } from "./sqlrows";
import { centralDateKey } from "./time";

/**
 * The archive: one .zip file with every record and every uploaded file.
 * The daily backup and the "Download a full export" button in Settings
 * make the very same thing, so what an Owner can open on their own
 * computer is what a restore reads.
 *
 *   README.txt         what this is and how to open it
 *   manifest.json      when it was made, how many rows each table has,
 *                      every file with its size and fingerprint, and the
 *                      files that could not be found
 *   data/<table>.json  one file per table: a list of rows, one per line
 *   files/<key>/<the file's own name>
 *
 * Three tables are never in it: the sign-in links, the signed-in devices
 * and the switches only the database's owner can set. So no archive ever
 * holds anything a person could sign in with.
 *
 * Making an archive changes nothing in the app: the rows are read in one
 * transaction the database is told is read only, at one moment in time,
 * and nothing is written before or after it. The uploaded files are added
 * after that transaction has closed (a stored file is never written
 * again, so nothing can change under it).
 */

export const ARCHIVE_FORMAT = 1;

/** What Settings says when the full export could not be made. */
export const FULL_EXPORT_FAILED = "The full export could not be made. Nothing in the manual was changed. Try again.";

/** How the full export's address tells Settings that no archive could be made: a code in Settings' address, never the sentence. */
export const FULL_EXPORT_PROBLEM = { name: "problem", value: "full_export" } as const;

/** The tables that never go into an archive. */
export const TABLES_LEFT_OUT: readonly string[] = ["login_tokens", "sessions", "system_flags"];

type TableInfo = { name: string; orderBy: string[] };

/** Every table of the schema, by its name in the database, A to Z, with the columns that put its rows in a fixed order. */
export function schemaTables(): TableInfo[] {
  const tables: TableInfo[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const config = getTableConfig(value);
    const own = config.columns.filter((column) => column.primary).map((column) => column.name);
    const shared = config.primaryKeys.flatMap((key) => key.columns.map((column) => column.name));
    tables.push({ name: getTableName(value), orderBy: own.length > 0 ? own : shared });
  }
  return tables.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The tables an archive holds: every table of the schema but the three left out. */
export function archiveTables(): TableInfo[] {
  return schemaTables().filter((table) => !TABLES_LEFT_OUT.includes(table.name));
}

export type ArchiveFile = { key: string; documentId: string; name: string; path: string; size: number; sha256: string };
export type MissingFile = { key: string; documentId: string; name: string };

export type ArchiveManifest = {
  format: number;
  what: string;
  madeAt: string;
  /** How many database steps had been applied, and the fingerprint of the last one. A restore needs the same. */
  databaseSteps: { count: number; last: string };
  /** Per table: how many rows. */
  tables: Record<string, number>;
  files: ArchiveFile[];
  missingFiles: MissingFile[];
};

export type BuiltArchive = {
  /** Where the finished archive is: a private temporary file. */
  path: string;
  bytes: number;
  rowCount: number;
  fileCount: number;
  missingFiles: number;
  manifest: ArchiveManifest;
  /** Throw the temporary file away. Always call it, whether the archive was used or not. */
  cleanup: () => Promise<void>;
};

const README = `Plant Perfect Fargo Operations Manual: a full copy

This .zip file holds everything that was in the manual when it was made.

  data/      One file per kind of record (notes, sections, proposals,
             to-dos, quotes and so on). Each is a plain text file in the
             JSON format, one record per line. Any text editor opens
             them. They are meant for keeping, and for moving the manual
             to another program, not for reading in a spreadsheet.
  files/     Every uploaded file (photos, PDFs, pictures inside text).
             Each sits in a folder of its own, under the name it has in
             Documents.
  manifest.json
             When this copy was made, how many records of each kind it
             holds, and a list of the files with their sizes. If an
             uploaded file could not be found when the copy was made, it
             is listed there under "missingFiles".

All times are written in UTC (Fargo is five or six hours behind).
Amounts of money are whole cents.

This copy holds no sign-in links and no signed-in devices: nobody can
sign in with anything in it. It does hold everything else, and it is not
locked with a password. Keep it somewhere private.
`;

/** How many rows are read at a time. */
const PAGE = 500;

export async function databaseSteps(q: Queryable): Promise<{ count: number; last: string }> {
  const rows = rowsOf<{ hash: string }>(await q.execute(sql`select hash from drizzle.__drizzle_migrations order by id`));
  return { count: rows.length, last: rows.at(-1)?.hash ?? "" };
}

/** One table's rows as the text of its file: `[`, one row per line, `]`. Hands back how many rows. */
export async function tableAsJson(q: Queryable, table: TableInfo): Promise<{ text: string; rows: number }> {
  const name = sql.identifier(table.name);
  // (A fixed order, so that reading in pages misses nothing. Rows are turned into text by the database itself, so no number loses a digit on the way.)
  const order = table.orderBy.length > 0 ? sql.join(table.orderBy.map((column) => sql`t.${sql.identifier(column)}`), sql`, `) : sql`t::text`;
  const lines: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = rowsOf<{ row: string }>(
      await q.execute(sql`select to_jsonb(t)::text as row from ${name} t order by ${order} limit ${PAGE} offset ${offset}`),
    );
    for (const { row } of page) lines.push(row);
    if (page.length < PAGE) break;
  }
  return { text: lines.length > 0 ? `[\n${lines.join(",\n")}\n]\n` : "[]\n", rows: lines.length };
}

type DocumentRow = { id: string; name: string; kind: DocKind; storage_key: string };

/**
 * Make the archive in a temporary file that only the app's own user can
 * read. `db` and `files` exist for tests; `now` too.
 */
export async function buildArchive(
  options: { now?: Date; db?: Db; files?: FileStore | null; /** For tests: called before each table is read. */ beforeTable?: (name: string) => Promise<void> } = {},
): Promise<BuiltArchive> {
  const now = options.now ?? new Date();
  const db = options.db ?? (await getDb());
  const store = options.files === undefined ? localFileStore() : options.files;
  // (A folder made this way can be opened by the app's own user only.)
  const folder = await mkdtemp(path.join(os.tmpdir(), "ppf-archive-"));
  const cleanup = () => rm(folder, { recursive: true, force: true });
  try {
    const target = path.join(folder, "archive.zip");
    const zip = new yazl.ZipFile();
    const written = finished(zip.outputStream.pipe(createWriteStream(target, { mode: 0o600 })));
    // (If writing fails, the wait at the end says so; until then it must not count as an error nobody handles.)
    written.catch(() => {});
    zip.addBuffer(Buffer.from(README, "utf8"), "README.txt", { mtime: now });

    const tables: Record<string, number> = {};
    let rowCount = 0;
    const read = await db.transaction(async (tx) => {
      // One moment in time for every table, and nothing can be written.
      await tx.execute(sql`set transaction isolation level repeatable read read only`);
      await tx.execute(sql`set local time zone 'UTC'`);
      for (const table of archiveTables()) {
        await options.beforeTable?.(table.name);
        const { text, rows } = await tableAsJson(tx, table);
        zip.addBuffer(Buffer.from(text, "utf8"), `data/${table.name}.json`, { mtime: now });
        tables[table.name] = rows;
        rowCount += rows;
      }
      return {
        steps: await databaseSteps(tx),
        documents: rowsOf<DocumentRow>(await tx.execute(sql`select id, name, kind, storage_key from documents order by id`)),
      };
    });

    const files: ArchiveFile[] = [];
    const missingFiles: MissingFile[] = [];
    for (const document of read.documents) {
      const key = document.storage_key;
      const lost = { key, documentId: document.id, name: document.name };
      const size = store && isStorageKey(key) ? await store.size(key).catch(() => null) : null;
      if (!store || size === null) {
        missingFiles.push(lost);
        continue;
      }
      const inZip = `files/${key}/${downloadName(document.name, document.kind)}`;
      const hash = createHash("sha256");
      let seen = 0;
      const counting = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          hash.update(chunk);
          seen += chunk.length;
          done(null, chunk);
        },
      });
      let source: Readable;
      try {
        source = Readable.fromWeb((await store.open(key)) as unknown as NodeReadableStream);
      } catch {
        missingFiles.push(lost);
        continue;
      }
      source.on("error", (error) => counting.destroy(error));
      source.pipe(counting);
      // (Photos and PDFs are packed already: they are stored as they are.)
      zip.addReadStream(counting, inZip, { compress: false, mtime: now });
      await finished(counting);
      files.push({ key, documentId: document.id, name: document.name, path: inZip, size: seen, sha256: hash.digest("hex") });
    }

    const manifest: ArchiveManifest = {
      format: ARCHIVE_FORMAT,
      what: "Plant Perfect Fargo Operations Manual: every record and every uploaded file",
      madeAt: now.toISOString(),
      databaseSteps: read.steps,
      tables,
      files,
      missingFiles,
    };
    zip.addBuffer(Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"), "manifest.json", { mtime: now });
    zip.end();
    await written;
    const { size: bytes } = await stat(target);
    return { path: target, bytes, rowCount, fileCount: files.length, missingFiles: missingFiles.length, manifest, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** "plant-perfect-backup-2026-12-03.zip": the name of the archive for a US Central day. */
export function archiveName(what: "backup" | "export", now: Date = new Date()): string {
  return `plant-perfect-${what}-${centralDateKey(now)}.zip`;
}

/**
 * Put a backup archive back into a new, empty database.
 *
 *   DATABASE_URL=... FILES_DIR=... npx tsx scripts/restore-backup.ts <archive.zip>
 *
 * Needs DATABASE_URL (the address of the database, for an account with
 * full rights) and FILES_DIR (where uploaded files are kept). The database
 * must be new: this script applies the database steps itself and does NOT
 * run first-time setup. It refuses a database that already holds records.
 * See "Putting a backup back" in README.md.
 */
import { closeDb, getDb, migrateServerDatabase } from "../src/db/client";
import { localFileStore } from "../src/lib/files";
import { RestoreProblem, restoreArchive } from "../src/lib/restore";

async function main() {
  const archive = process.argv[2];
  if (!archive) throw new RestoreProblem("Say which backup to put back: npx tsx scripts/restore-backup.ts <archive.zip>");
  if (!process.env.DATABASE_URL) throw new RestoreProblem("DATABASE_URL is not set: say which database the backup goes into.");
  if (!process.env.FILES_DIR) throw new RestoreProblem("FILES_DIR is not set: say where the uploaded files go.");
  await migrateServerDatabase();
  const summary = await restoreArchive(await getDb(), archive, { files: localFileStore() });
  console.log(`Put back ${summary.rows} records in ${summary.tables} tables and ${summary.files} uploaded files.`);
  if (summary.filesAlreadyThere > 0) console.log(`${summary.filesAlreadyThere} uploaded files were there already and were left as they were.`);
  if (summary.missingFiles > 0) console.log(`${summary.missingFiles} uploaded files were missing when the backup was made, so they are not back (manifest.json in the archive lists them).`);
  console.log("Everyone has to sign in again.");
}

main()
  .catch((error) => {
    if (error instanceof RestoreProblem) console.error(error.message);
    else console.error(error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());

import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { type Db, sqlErrorText } from "@/db/client";
import * as schema from "@/db/schema";
import { SEED_RECORDS_HOMES, SEED_SECTIONS } from "@/db/seed";
import {
  DECIDED_KEEPS_FILES,
  linkDocumentToSection,
  listAttachments,
  listDocuments,
  loadDocument,
  recordDocument,
  removeDocument,
  startUpload,
  takeOffDocument,
} from "@/lib/documents";
import { LocalBackupStore, loadBackupStatus, runDailyBackup } from "@/lib/backups";
import { exportHandbook, exportSections } from "@/lib/export";
import { addHandbook, loadHandbook } from "@/lib/handbooks";
import { FakeAi } from "@/lib/ai/fake";
import { aiActionsForNotes } from "@/lib/ai/log";
import { sortNoteWithAi } from "@/lib/ai/sort";
import { undoAiAction } from "@/lib/ai/undo";
import { loadHomeBlock, loadLinkedRecords } from "@/lib/home-blocks";
import { addMilestone, listMilestones, loadTimeline, tieValue } from "@/lib/milestones";
import { loadNoticeChoices, saveNoticeChoices } from "@/lib/notices/choices";
import { sendDueNotices } from "@/lib/notices/send";
import { approvalLine, listVersions, loadOfficial, saveOfficial } from "@/lib/official";
import { addOrder, listConfirmedOrders, listOrders, listOrdersOfVendor, restoreOrder } from "@/lib/orders";
import { addPayment, listPayments, listPaymentsOfQuote, listPaymentsOfVendor, paymentTotals, removePayment, restorePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import {
  type ProposalView,
  activeApprovers,
  approveProposal,
  displayTitle,
  editProposal,
  endorseProposal,
  listDecisions,
  listOneOwnerDecisions,
  listOpenProposals,
  loadProposal,
  loadTextChange,
  waitingText,
} from "@/lib/proposals";
import { addQuote, compareQuotes, listQuotes, listQuotesOfVendor, removeQuote, restoreQuote, setQuoteStatus } from "@/lib/quotes";
import { homeSection, loadRecordsHomes } from "@/lib/records";
import { docToText } from "@/lib/richtext";
import { search } from "@/lib/search";
import { loadSettings, saveAiSettings } from "@/lib/settings";
import { archiveSection, flattenTree, loadTree, renameSection, restoreSection } from "@/lib/sections";
import { loadComingUp, loadTodayTodos } from "@/lib/today";
import { addTodo, listTodos, tickTodo, todoStartFromNote, todosForNotes } from "@/lib/todos";
import { addUser, listAssignable, removeUser } from "@/lib/users";
import { NEW_VENDOR, addVendor, listRemovedVendors, listVendors, removeVendor } from "@/lib/vendors";
import { type Handle, emptyDatabase } from "./helpers/empty-db";
import { sampleFile, storeFile, streamOf, testStore, withTestFiles } from "./helpers/files";

// (The last test uploads files: they go into a folder of this test file's own.)
withTestFiles();

/**
 * Official text saved before proposals existed (Phases 1 and 2) must come
 * through the Phase 3 database change with nothing lost: same words, same
 * approvals, same dates. The first test builds the database the old way,
 * saves text the way Phase 1 did, then applies the newer steps on top.
 *
 * The second test does the same for a database that already had proposals
 * (Phase 3 as first built) and then gets the hardening steps. The third
 * starts from the hardened database (step 0009), with people and proposals
 * in every state, and applies the steps from the second review.
 *
 * The fourth starts from the database as Phase 3 was approved (step 0011)
 * and applies the first steps of Phase 4 (operations records): five of the
 * starting sections become the "home" of a list of records, but only where
 * a section can still be told to be the one first-time setup made.
 *
 * The fifth starts from the database as the first slice of Phase 4 left it
 * (step 0013), with vendors and order deadlines in every state, and applies
 * the steps for quotes and payments.
 *
 * The sixth starts from the database as the second slice left it (step
 * 0015), with vendors, order deadlines, quotes and payments in every state,
 * and applies the steps for to-dos and the milestones of the timeline.
 *
 * The seventh starts from the database as the third slice left it (step
 * 0017), with every kind of record, notes and proposals, and applies the
 * steps for the documents library.
 *
 * The eighth starts from the database as Phase 4 was first built (step
 * 0019), with records of every kind, some of them removed, and applies the
 * step from the review of Phase 4 (a removed record keeps who removed it
 * and when).
 *
 * The last starts from the database as Phase 5 left it (step 0024) and
 * applies the steps of Phase 6 for exports and saved handbooks; the one
 * after it starts from those (step 0026) and applies the steps for emails
 * and backups.
 *
 * All write their starting data with full database access, which the rule
 * against back-dating does not bind, so they need no `allow_set_time` switch.
 */

const REAL_FOLDER = path.join(process.cwd(), "drizzle");
/** The last database step of Phase 2. */
const LAST_OLD_STEP = "0004_capture_hardening";
/** The last database step of Phase 3 as it was first built. */
const LAST_PHASE_3_STEP = "0007_decisions_security";
/** The last database step of the Phase 3 hardening. */
const LAST_HARDENING_STEP = "0009_decisions_hardening_security";
/** The last database step of Phase 3 as the owner approved it. */
const LAST_PHASE_3_REVIEW_STEP = "0011_decisions_review_security";
/** The last database step of Phase 4's first slice (vendors and order deadlines). */
const LAST_RECORDS_SLICE_1_STEP = "0013_records_security";
/** The last database step of Phase 4's second slice (quotes and payments). */
const LAST_RECORDS_SLICE_2_STEP = "0015_quotes_payments_security";
/** The last database step of Phase 4's third slice (to-dos and milestones). */
const LAST_RECORDS_SLICE_3_STEP = "0017_todos_milestones_security";
/** The last database step of Phase 4's fourth slice (documents), before the review of the phase. */
const LAST_RECORDS_SLICE_4_STEP = "0019_documents_security";

const cleanups: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

/** A copy of the database steps that stops after the step called `lastStep`. */
async function oldStepsFolder(lastStep: string = LAST_OLD_STEP): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ppf-old-steps-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  await cp(REAL_FOLDER, folder, { recursive: true });
  const journalPath = path.join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === lastStep);
  if (last < 0) throw new Error(`No database step called ${lastStep}`);
  journal.entries = journal.entries.slice(0, last + 1);
  await writeFile(journalPath, JSON.stringify(journal));
  return folder;
}

/**
 * A copy of all the database steps with one more, made-up step after them
 * (as a later phase might add), so it can be applied the way a deploy does.
 */
async function folderWithLaterStep(statements: string[]): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ppf-later-step-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  await cp(REAL_FOLDER, folder, { recursive: true });
  const journalPath = path.join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const last = journal.entries.at(-1)!;
  const tag = "9999_made_up_later_step";
  journal.entries.push({ idx: last.idx + 1, version: last.version, when: last.when + 60_000, tag, breakpoints: true });
  await writeFile(journalPath, JSON.stringify(journal));
  await writeFile(path.join(folder, `${tag}.sql`), statements.join("--> statement-breakpoint\n"));
  return folder;
}

/**
 * Let the app's own functions (which open "the" database themselves) work on
 * this test's database for the rest of the test file.
 */
function useAsTheAppDatabase(handle: Handle): void {
  globalThis.__ppfDb = Promise.resolve({ db: handle.db, close: async () => {} });
  cleanups.push(async () => {
    globalThis.__ppfDb = undefined;
  });
}

/**
 * What a carried-over database looks like after every step, where nothing
 * of its own may have changed: exactly as before, apart from the one
 * permission a later step (0026, saved handbooks) gives the Owner role.
 */
function withLaterPermissions<T extends { roles: unknown[] }>(before: T): T {
  return {
    ...before,
    roles: (before.roles as { key: string; permissions: string[] }[]).map((role) =>
      role.key === "owner" ? { ...role, permissions: [...role.permissions, "handbook"] } : role,
    ),
  };
}

function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}

const doc = (text: string) =>
  JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** Which sections are the home of a list of records, as `[list, section title]`, in the order of the lists' names. */
async function recordsHomes(db: Db): Promise<[string, string][]> {
  return rowsOf<{ kind: string; title: string }>(
    await db.execute(sql`select records_home::text as kind, title from sections where records_home is not null order by records_home::text, title`),
  ).map((home) => [home.kind, home.title]);
}

describe("official text saved before proposals existed", () => {
  it("keeps its words, approvals and dates, and shows up as one-person decisions", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder());

    // The database as it was at the end of Phase 2: no proposals yet.
    const before = rowsOf<{ name: string }>(
      await db.execute(sql`select table_name as name from information_schema.tables where table_schema = 'public'`),
    ).map((t) => t.name);
    expect(before).toContain("official_versions");
    expect(before).not.toContain("proposals");

    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const kale = (await one<{ id: string }>(
      sql`insert into users (name, email, role_key) values ('Kale', 'kale@example.com', 'owner') returning id`,
    )).id;
    const casey = (await one<{ id: string }>(
      sql`insert into users (name, email, role_key) values ('Casey', 'casey@example.com', 'owner') returning id`,
    )).id;
    const karen = (await one<{ id: string }>(
      sql`insert into users (name, email, role_key) values ('Karen', 'karen@example.com', 'advisor') returning id`,
    )).id;
    const wages = (await one<{ id: string }>(
      sql`insert into sections (title, position, created_by, updated_by) values ('Wages', 1, ${kale}, ${kale}) returning id`,
    )).id;
    const hours = (await one<{ id: string }>(
      sql`insert into sections (title, position, created_by, updated_by) values ('Store Hours', 2, ${kale}, ${kale}) returning id`,
    )).id;

    // Phase 1 "Edit official": a version, approved by the Owner who saved it.
    const saveOldWay = async (section: string, version: number, text: string, by: string, at: string) => {
      const { id } = await one<{ id: string }>(sql`
        insert into official_versions (section_id, version, content, content_text, created_by, created_at)
        values (${section}, ${version}, ${doc(text)}::jsonb, ${text}, ${by}, ${at}::timestamptz) returning id`);
      await db.execute(sql`
        insert into approvals (official_version_id, user_id, created_at) values (${id}, ${by}, ${at}::timestamptz)`);
      return id;
    };
    const v1 = await saveOldWay(wages, 1, "Starting wage, Coffee Shop: $13.00/hr.", kale, "2026-11-02T16:00:00Z");
    const v2 = await saveOldWay(wages, 2, "Starting wage, Coffee Shop: $15.00/hr.", casey, "2026-11-09T21:30:00Z");
    const h1 = await saveOldWay(hours, 1, "Open 9 to 6, every day.", kale, "2026-09-01T15:00:00Z");
    // The second Owner had added an approval to one of them (Phase 1 allowed that).
    const h2 = await saveOldWay(hours, 2, "Open 9 to 7, every day.", kale, "2026-11-05T15:00:00Z");
    await db.execute(sql`
      insert into approvals (official_version_id, user_id, created_at) values (${h2}, ${casey}, '2026-11-06T15:00:00Z'::timestamptz)`);
    // Two people who were given the same name (one of them removed since),
    // and a third whose name is what the second would otherwise be renamed to.
    const otherCasey = (await one<{ id: string }>(
      sql`insert into users (name, email, role_key, removed_at, created_at)
          values ('casey', 'kale.other@example.com', 'owner', now(), now() + interval '1 second') returning id`,
    )).id;
    const caseyTwo = (await one<{ id: string }>(
      sql`insert into users (name, email, role_key) values ('Casey (2)', 'casey.two@example.com', 'advisor') returning id`,
    )).id;

    // A Phase 2 note with a comment, which must also come through untouched.
    await db.execute(sql`insert into daily_logs (log_date, created_by) values ('2026-11-08', ${kale})`);
    const note = (await one<{ id: string }>(sql`
      insert into notes (body, body_text, log_date, created_by, updated_by, created_at)
      values (${doc("Karen thinks $15 is right")}::jsonb, 'Karen thinks $15 is right', '2026-11-08', ${kale}, ${kale}, '2026-11-08T18:00:00Z')
      returning id`)).id;
    await db.execute(sql`
      insert into comments (note_id, body, body_text, created_by)
      values (${note}, ${doc("Agreed.")}::jsonb, 'Agreed.', ${karen})`);

    // Now the Phase 3 steps.
    await handle.migrate(REAL_FOLDER);

    // Every old version has a proposal of its own, already approved.
    const carried = await db.select().from(schema.proposals);
    expect(carried.map((p) => p.id).sort()).toEqual([v1, v2, h1, h2].sort());
    const second = carried.find((p) => p.id === v2)!;
    expect(second).toMatchObject({
      type: "official_text",
      title: "Edited directly",
      direct: true,
      status: "approved",
      sectionId: wages,
      baseVersionId: v1,
      proposedBy: casey,
      decidedBy: casey,
      proposedOfficialText: "Starting wage, Coffee Shop: $15.00/hr.",
      revision: 1,
    });
    expect(second.decidedAt?.toISOString()).toBe("2026-11-09T21:30:00.000Z");
    expect(second.createdAt.toISOString()).toBe("2026-11-09T21:30:00.000Z");
    expect(carried.find((p) => p.id === v1)?.baseVersionId).toBeNull();

    // The approvals moved onto those proposals; the old column is gone.
    const approvalRows = await db.select().from(schema.approvals);
    expect(approvalRows.map((a) => `${a.proposalId}:${a.userId}`).sort()).toEqual(
      [`${v1}:${kale}`, `${v2}:${casey}`, `${h1}:${kale}`, `${h2}:${kale}`, `${h2}:${casey}`].sort(),
    );
    // Each approval was given on its proposal's one and only wording.
    expect(approvalRows.map((a) => a.revision)).toEqual([1, 1, 1, 1, 1]);
    // Whether one person decided: yes where there is one approval, no where there are two.
    const alone = (id: string) => carried.find((p) => p.id === id)?.decidedAlone;
    expect([alone(v1), alone(v2), alone(h1), alone(h2)]).toEqual([true, true, true, false]);
    // Nothing carried over is tied to a deciding transaction, so no version can be added to it.
    expect(carried.map((p) => p.decidedTxid)).toEqual([null, null, null, null]);
    const columns = rowsOf<{ name: string }>(
      await db.execute(
        sql`select column_name as name from information_schema.columns where table_name = 'approvals'`,
      ),
    ).map((c) => c.name);
    expect(columns).not.toContain("official_version_id");

    // The app reads it exactly as before: same words, same approval line.
    const current = await loadOfficial(db, wages);
    expect(current).toMatchObject({ id: v2, version: 2, origin: "direct", proposedByName: "Casey" });
    expect(JSON.stringify(current!.content)).toContain("Starting wage, Coffee Shop: $15.00/hr.");
    expect(approvalLine(current!.approvals)).toBe("Approved by Casey, Nov 9, 2026");
    const history = await listVersions(db, wages);
    expect(history.map((v) => [v.version, approvalLine(v.approvals)])).toEqual([
      [2, "Approved by Casey, Nov 9, 2026"],
      [1, "Approved by Kale, Nov 2, 2026"],
    ]);
    expect((await loadProposal(db, v2))?.approvals.map((a) => a.name)).toEqual(["Casey"]);

    // They are decisions like any other: in the log, and flagged for the
    // other Owner while recent and still the current text.
    const tree = await loadTree(db);
    const log = await listDecisions(db, tree, {}, 50);
    expect(log.map((p) => p.id)).toEqual([v2, h2, v1, h1]);
    // Flagged for the other Owner while recent: both one-person changes to
    // Wages (the older one marked as no longer the current text), not the
    // one both approved, and not the one from September.
    const flagged = await listOneOwnerDecisions(db, new Date("2026-11-11T18:00:00Z"));
    expect(flagged.map((p) => [p.id, p.superseded])).toEqual([
      [v2, false],
      [v1, true],
    ]);
    expect((await loadProposal(db, h2))?.approvals.map((a) => a.name)).toEqual(["Kale", "Casey"]);
    expect(await loadProposal(db, h2)).toMatchObject({ decidedAlone: false, soloOpen: false, superseded: false });
    expect(await loadProposal(db, h1)).toMatchObject({ decidedAlone: true, soloOpen: true, superseded: true });

    // The two people called Casey can be told apart: the one added later was
    // renamed, the change is in the activity log, and it cannot happen again.
    const names = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users);
    expect(names.find((u) => u.id === casey)?.name).toBe("Casey");
    expect(names.find((u) => u.id === caseyTwo)?.name).toBe("Casey (2)");
    expect(names.find((u) => u.id === otherCasey)?.name).toBe("casey (3)");
    const renames = await db.select().from(schema.activityLog);
    expect(renames.map((e) => [e.action, e.entityId, e.summary, e.userId])).toEqual([
      ["user.renamed", otherCasey, "Renamed casey to casey (3), because two people had the same name", null],
    ]);
    await expect(
      db.execute(sql`insert into users (name, email, role_key) values ('KALE', 'kale.two@example.com', 'advisor')`),
    ).rejects.toThrow();

    // None of this database's sections came from first-time setup, so none is the home of a list of records.
    expect(await recordsHomes(db)).toEqual([]);

    // The note and its comment are still there, and comments still need a subject.
    const commentRows = await db.select().from(schema.comments);
    expect(commentRows).toHaveLength(1);
    expect(commentRows[0]).toMatchObject({ noteId: note, proposalId: null, bodyText: "Agreed." });
    await expect(
      db.execute(sql`insert into comments (body, body_text, created_by) values (${doc("x")}::jsonb, 'x', ${karen})`),
    ).rejects.toThrow();
  });
});

describe("proposals made before the hardening steps", () => {
  it("keep everything, and each approval and endorsement is tied to its proposal's wording", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_PHASE_3_STEP));

    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key) values (${name}, ${email}, ${role}) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    const casey = await person("Casey", "casey@example.com", "owner");
    const karen = await person("Karen", "karen@example.com", "advisor");
    const wages = (await one<{ id: string }>(
      sql`insert into sections (title, position, created_by, updated_by) values ('Wages', 1, ${kale}, ${kale}) returning id`,
    )).id;

    // As Phase 3 stored them. An open proposal that its proposer changed
    // twice (revision 3) before Karen endorsed it:
    const open = (await one<{ id: string }>(sql`
      insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, revision, created_at)
      values ('decision', 'Raise to $16', ${wages}, ${doc("$16.00/hr")}::jsonb, '$16.00/hr', ${kale}, 3, '2026-11-08T15:00:00Z') returning id`)).id;
    await db.execute(sql`insert into approvals (proposal_id, user_id, created_at) values (${open}, ${kale}, '2026-11-08T15:00:00Z')`);
    await db.execute(sql`insert into endorsements (proposal_id, user_id, created_at) values (${open}, ${karen}, '2026-11-09T15:00:00Z')`);
    // An approved proposal with its version: approved by one person, or by both.
    const approved = async (title: string, text: string, version: number, at: string, approvers: string[]) => {
      const { id } = await one<{ id: string }>(sql`
        insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, status, decided_at, decided_by, created_at)
        values ('decision', ${title}, ${wages}, ${doc(text)}::jsonb, ${text}, ${approvers[0]}, 'approved', ${at}::timestamptz, ${approvers.at(-1)!}, ${at}::timestamptz)
        returning id`);
      // One minute apart, in the order given.
      for (const [index, who] of approvers.entries()) {
        await db.execute(sql`
          insert into approvals (proposal_id, user_id, created_at)
          values (${id}, ${who}, ${at}::timestamptz + ${index} * interval '1 minute')`);
      }
      await db.execute(sql`
        insert into official_versions (section_id, version, content, content_text, created_by, created_at, proposal_id)
        values (${wages}, ${version}, ${doc(text)}::jsonb, ${text}, ${approvers.at(-1)!}, ${at}::timestamptz, ${id})`);
      return id;
    };
    const both = await approved("Start at $14", "$14.00/hr", 1, "2026-11-03T15:00:00Z", [kale, casey]);
    const solo = await approved("Start at $15", "$15.00/hr", 2, "2026-11-07T15:00:00Z", [casey]);
    // An open structure proposal.
    const structure = (await one<{ id: string }>(sql`
      insert into proposals (type, title, section_id, structure_change, proposed_by)
      values ('structure', 'Archive 1 Wages', ${wages}, '{"action":"archive"}'::jsonb, ${casey}) returning id`)).id;
    await db.execute(sql`insert into approvals (proposal_id, user_id) values (${structure}, ${casey})`);

    // Now the hardening steps.
    await handle.migrate(REAL_FOLDER);

    const proposalRows = await db.select().from(schema.proposals);
    const byId = (id: string) => proposalRows.find((p) => p.id === id)!;
    expect(proposalRows).toHaveLength(4);
    expect(byId(open)).toMatchObject({ status: "open", revision: 3, decidedAlone: false, decidedTxid: null });
    expect(byId(both)).toMatchObject({ status: "approved", decidedAlone: false, decidedTxid: null });
    expect(byId(solo)).toMatchObject({ status: "approved", decidedAlone: true, decidedTxid: null });
    expect(byId(solo).decidedAt?.toISOString()).toBe("2026-11-07T15:00:00.000Z");
    expect(byId(structure)).toMatchObject({ status: "open", structureChange: { action: "archive" } });

    const approvalRows = await db.select().from(schema.approvals);
    const revisionOf = (proposalId: string, userId: string) =>
      approvalRows.find((a) => a.proposalId === proposalId && a.userId === userId)?.revision;
    expect(approvalRows).toHaveLength(5);
    expect([revisionOf(open, kale), revisionOf(both, kale), revisionOf(both, casey), revisionOf(solo, casey), revisionOf(structure, casey)]).toEqual([
      3, 1, 1, 1, 1,
    ]);
    const endorsementRows = await db.select().from(schema.endorsements);
    expect(endorsementRows.map((e) => [e.proposalId, e.userId, e.revision, e.createdAt.toISOString()])).toEqual([
      [open, karen, 3, "2026-11-09T15:00:00.000Z"],
    ]);

    // The app reads them as before, with the new answers filled in.
    expect(await loadProposal(db, solo)).toMatchObject({ decidedAlone: true, soloOpen: true, superseded: false, resultVersion: { version: 2 } });
    expect(await loadProposal(db, both)).toMatchObject({ decidedAlone: false, soloOpen: false, superseded: true, resultVersion: { version: 1 } });
    const flagged = await listOneOwnerDecisions(db, new Date("2026-11-11T18:00:00Z"));
    expect(flagged.map((p) => p.id)).toEqual([solo]);
    expect((await listVersions(db, wages)).map((v) => [v.version, approvalLine(v.approvals)])).toEqual([
      [2, "Approved by Casey, Nov 7, 2026"],
      [1, "Approved by Kale and Casey, Nov 3, 2026"],
    ]);

    // The one section here was added by a person: it is not the home of a list of records.
    expect(await recordsHomes(db)).toEqual([]);

    // The new rules hold for what was carried over. An endorsement given on
    // older wording than the proposal's is refused; one on its wording is taken.
    await expect(
      db.execute(sql`insert into endorsements (proposal_id, user_id, revision) values (${open}, ${casey}, 1)`),
    ).rejects.toThrow();
    await db.execute(sql`insert into endorsements (proposal_id, user_id, revision) values (${open}, ${casey}, 3)`);
    // A decided proposal still cannot be changed (the rule was switched off only for the carry-over itself).
    await expect(db.execute(sql`update proposals set title = 'Rewritten' where id = ${solo}`)).rejects.toThrow();
    await expect(db.execute(sql`update proposals set decided_alone = false where id = ${solo}`)).rejects.toThrow();

    // A trap for a later database step. Since step 0009 every proposal that
    // a step touches leaves a check waiting for the end of the transaction,
    // and the database refuses to alter the table while checks are waiting.
    // A deploy runs all its steps in one transaction, so a step that fills in
    // old proposals the way 0008 did (guard off, update, guard on) would stop
    // the deploy. It only shows on a database that already holds proposals,
    // like this one: on an empty database every such step passes. (Both the
    // embedded database and a real Postgres server refuse it here.)
    const fillIn = (settle: boolean) => [
      `ALTER TABLE "proposals" ADD COLUMN "made_up_note" text;`,
      `ALTER TABLE "proposals" DISABLE TRIGGER proposals_guard;`,
      `UPDATE "proposals" SET "made_up_note" = 'filled in';`,
      ...(settle ? [`SET CONSTRAINTS ALL IMMEDIATE;`] : []),
      `ALTER TABLE "proposals" ENABLE TRIGGER proposals_guard;`,
      `ALTER TABLE "proposals" ALTER COLUMN "made_up_note" SET NOT NULL;`,
    ];
    // Written the old way, the step is refused and nothing of it stays.
    const oldWay = await handle.migrate(await folderWithLaterStep(fillIn(false))).then(
      () => "It was accepted.",
      (error: unknown) => sqlErrorText(error),
    );
    expect(oldWay).toMatch(/cannot ALTER TABLE "proposals" because it has pending trigger events/);
    const columns = rowsOf<{ name: string }>(
      await db.execute(sql`select column_name as name from information_schema.columns where table_name = 'proposals'`),
    ).map((c) => c.name);
    expect(columns).not.toContain("made_up_note");
    // Written as CLAUDE.md says (run the waiting checks before altering the table again), it goes through.
    await handle.migrate(await folderWithLaterStep(fillIn(true)));
    const filled = rowsOf<{ note: string }>(await db.execute(sql`select made_up_note as note from proposals`));
    expect(filled.map((r) => r.note)).toEqual(["filled in", "filled in", "filled in", "filled in"]);
    // The guard is back on afterwards.
    await expect(db.execute(sql`update proposals set title = 'Rewritten' where id = ${solo}`)).rejects.toThrow();
  });
});

describe("a hardened database that gets the steps from the second review", () => {
  it("keeps its people and its proposals in every state, cleans up names that only look different, and carries on working", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_HARDENING_STEP));

    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    // (Characters that draw nothing are made from their numbers, never typed.)
    const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
    const SOFT_HYPHEN = String.fromCodePoint(0x00ad);
    const person = async (name: string, email: string, role: string, was: { signedIn: boolean; removed?: boolean; minutesLater?: number }) =>
      (
        await one<{ id: string }>(sql`
          insert into users (name, email, role_key, last_active_at, removed_at, created_at)
          values (${name}, ${email}, ${role},
                  ${was.signedIn ? sql`now()` : sql`null`},
                  ${was.removed ? sql`now()` : sql`null`},
                  now() + ${was.minutesLater ?? 0} * interval '1 minute')
          returning id`)
      ).id;
    const kale = await person("Kale", "kale@example.com", "owner", { signedIn: true });
    const casey = await person("Casey", "casey@example.com", "owner", { signedIn: true });
    const karen = await person("Karen", "karen@example.com", "advisor", { signedIn: true });
    // A second "Casey" that only looked the same (the name ends in a
    // character that draws nothing). It signed in, proposed something, and was removed.
    const twin = await person(`Casey${ZERO_WIDTH_SPACE}`, "kale.second@example.com", "owner", { signedIn: true, removed: true, minutesLater: 1 });
    // Two entries made with a mistyped address and removed again; nobody ever signed in with them.
    const ghost = await person(`Ka${SOFT_HYPHEN}ren`, "kraen@example.com", "advisor", { signedIn: false, removed: true, minutesLater: 2 });
    const pat = await person("Pat", "pta@example.com", "advisor", { signedIn: false, removed: true, minutesLater: 3 });
    // The real Pat, added afterwards (the name was pasted, with a character that draws nothing), not signed in yet.
    const WORD_JOINER = String.fromCodePoint(0x2060);
    const patNow = await person(`Pat${WORD_JOINER}`, "pat@example.com", "advisor", { signedIn: false, minutesLater: 4 });
    const lee = await person("Lee", "ele@example.com", "advisor", { signedIn: false, removed: true, minutesLater: 5 });
    // A name with a tab in it; a name that is nothing but a character that
    // draws nothing; and one where even the email address gives no name.
    const sam = await person(`Sam${String.fromCodePoint(0x0009)}B`, "sam@example.com", "advisor", { signedIn: true, minutesLater: 6 });
    const dee = await person(ZERO_WIDTH_SPACE, "dee@example.com", "advisor", { signedIn: false, minutesLater: 7 });
    const nobody = await person(SOFT_HYPHEN, `${ZERO_WIDTH_SPACE}@example.com`, "advisor", { signedIn: false, removed: true, minutesLater: 8 });

    const sectionRow = async (title: string, position: number, parent: string | null, archived = false) =>
      (
        await one<{ id: string }>(sql`
          insert into sections (title, position, parent_id, created_by, updated_by, archived_at, archived_by)
          values (${title}, ${position}, ${parent}, ${kale}, ${kale}, ${archived ? sql`now()` : sql`null`}, ${archived ? kale : null})
          returning id`)
      ).id;
    const people = await sectionRow("People", 1, null);
    const wages = await sectionRow("Wages", 1, people);
    const benefits = await sectionRow("Benefits", 2, people);
    const hiring = await sectionRow("Hiring", 3, people);
    const oldPlans = await sectionRow("Old plans", 2, null, true);

    /** An approved text proposal with its approvals and its version, as the hardened app stored them. */
    const approvedText = (o: { title: string; text: string; by: string[]; daysAgo: number; alone: boolean; direct?: boolean; base: string | null }) =>
      db.transaction(async (tx) => {
        const at = sql`now() - ${o.daysAgo} * interval '1 day'`;
        const [{ id }] = rowsOf<{ id: string }>(
          await tx.execute(sql`
            insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, status,
                                   decided_at, decided_by, decided_alone, direct, base_version_id, created_at)
            values ('decision', ${o.title}, ${wages}, ${doc(o.text)}::jsonb, ${o.text}, ${o.by[0]}, 'approved',
                    ${at}, ${o.by.at(-1)!}, ${o.alone}, ${o.direct ?? false}, ${o.base}, ${at})
            returning id`),
        );
        // One minute apart, in the order given.
        for (const [index, who] of o.by.entries()) {
          await tx.execute(sql`
            insert into approvals (proposal_id, user_id, revision, created_at)
            values (${id}, ${who}, 1, ${at} + ${index} * interval '1 minute')`);
        }
        const [{ versionId }] = rowsOf<{ versionId: string }>(
          await tx.execute(sql`
            insert into official_versions (section_id, version, content, content_text, created_by, created_at, proposal_id)
            values (${wages}, 1, ${doc(o.text)}::jsonb, ${o.text}, ${o.by.at(-1)!}, ${at}, ${id})
            returning id as "versionId"`),
        );
        return { id, versionId };
      });
    const both = await approvedText({ title: "Start at $14", text: "$14.00/hr", by: [kale, casey], daysAgo: 20, alone: false, base: null });
    const solo = await approvedText({ title: "Edited directly", text: "$15.00/hr", by: [kale], daysAgo: 3, alone: true, direct: true, base: both.versionId });
    const withTwin = await approvedText({ title: "Owner draw", text: "$15.00/hr. Kale may draw $5,000.", by: [twin, kale], daysAgo: 2, alone: false, base: solo.versionId });

    /** A proposal that is not approved, with its proposer's approval. */
    const other = async (o: {
      title: string;
      section: string;
      by: string;
      text?: string;
      change?: object;
      revision?: number;
      base?: string | null;
      status?: "open" | "declined" | "withdrawn" | "approved";
      decidedBy?: string;
      reason?: string;
    }) => {
      const status = o.status ?? "open";
      const { id } = await one<{ id: string }>(sql`
        insert into proposals (type, title, section_id, proposed_official, proposed_official_text, structure_change, proposed_by,
                               revision, base_version_id, status, decided_at, decided_by, decline_reason)
        values (${o.change ? "structure" : "decision"}::proposal_type, ${o.title}, ${o.section},
                ${o.text ? doc(o.text) : null}::jsonb, ${o.text ?? null}, ${o.change ? JSON.stringify(o.change) : null}::jsonb, ${o.by},
                ${o.revision ?? 1}, ${o.base ?? null}, ${status}::proposal_status,
                ${status === "open" ? sql`null` : sql`now() - interval '1 day'`}, ${o.decidedBy ?? null}, ${o.reason ?? null})
        returning id`);
      await db.execute(sql`insert into approvals (proposal_id, user_id, revision) values (${id}, ${o.by}, ${o.revision ?? 1})`);
      return id;
    };
    // Open, written against the current text, changed once by its proposer, endorsed by Karen.
    const upToDate = await other({ title: "Raise to $16", section: wages, by: casey, text: "$16.00/hr. Kale may draw $5,000.", revision: 2, base: withTwin.versionId });
    await db.execute(sql`insert into endorsements (proposal_id, user_id, revision) values (${upToDate}, ${karen}, 2)`);
    // Open, written long ago against the very first text.
    const stale = await other({ title: "Start at $13", section: wages, by: kale, text: "$13.00/hr", base: both.versionId });
    const rename = await other({ title: 'Rename 1.2 Benefits to "Perks"', section: benefits, by: kale, change: { action: "rename", title: "Perks", fromTitle: "Benefits" } });
    const oldStructure = await other({ title: "Archive 2 Old plans", section: oldPlans, by: kale, change: { action: "archive" }, status: "approved", decidedBy: casey });
    await db.execute(sql`insert into approvals (proposal_id, user_id, revision) values (${oldStructure}, ${casey}, 1)`);
    const declined = await other({ title: "Start at $11", section: wages, by: kale, text: "$11.00/hr", status: "declined", decidedBy: casey, reason: "Too low." });
    const withdrawn = await other({ title: "Hire in June", section: hiring, by: casey, text: "We hire in June.", status: "withdrawn", decidedBy: casey });
    /** Every proposal exactly as stored, leaving out the one field the new steps add. */
    const stored = async () =>
      rowsOf<{ row: Record<string, unknown> }>(
        await db.execute(sql`select to_jsonb(p) - 'decided_title' - 'by_ai' - 'wording_by_ai' - 'wording_original' as row from proposals p order by p.id`),
      ).map((r) => r.row);
    const before = await stored();
    expect(before).toHaveLength(9);

    // Now the steps from the second review.
    await handle.migrate(REAL_FOLDER);

    // People. The look-alike is cleaned and then told apart; each change is
    // in the activity log. Entries that never signed in keep a clean name
    // and no longer hold it.
    const names = new Map((await db.select().from(schema.users)).map((u) => [u.id, u.name]));
    expect([kale, casey, karen, twin, ghost, pat, patNow, lee, sam, dee, nobody].map((id) => names.get(id))).toEqual([
      "Kale",
      "Casey",
      "Karen",
      "Casey (2)",
      "Karen",
      "Pat",
      // The real Pat keeps the name: the earlier entry never signed in, so it does not count.
      "Pat",
      "Lee",
      "Sam B",
      // With nothing left of the name, the first part of the email address; failing that, "Person".
      "dee",
      "Person",
    ]);
    const renames = (await db.select().from(schema.activityLog).orderBy(schema.activityLog.id)).filter((e) => e.action === "user.renamed");
    expect(renames.map((e) => [e.entityId, e.summary, e.userId])).toEqual([
      [twin, "Took characters that cannot be seen out of the name Casey", null],
      [ghost, "Took characters that cannot be seen out of the name Karen", null],
      [patNow, "Took characters that cannot be seen out of the name Pat", null],
      [sam, "Took characters that cannot be seen out of the name Sam B", null],
      [dee, "Took characters that cannot be seen out of the name dee", null],
      [nobody, "Took characters that cannot be seen out of the name Person", null],
      [twin, "Renamed Casey to Casey (2), because two people had the same name", null],
    ]);
    expect(renames.at(-1)?.data).toEqual({ from: "Casey", to: "Casey (2)" });
    expect(renames[0].data).toEqual({ from: `Casey${ZERO_WIDTH_SPACE}`, to: "Casey" });

    // Sections: all added by a person, so none is the home of a list of records.
    expect(await recordsHomes(db)).toEqual([]);

    // Proposals: every one is still there, as it was.
    expect(await stored()).toEqual(before);
    expect((await db.select().from(schema.proposals)).map((p) => p.decidedTitle)).toEqual(Array(9).fill(null));
    expect((await db.select().from(schema.approvals)).length).toBe(12);

    // The app reads them, with the new answers filled in.
    const view = async (id: string) => (await loadProposal(db, id)) as ProposalView;
    const tree = await loadTree(db);
    expect((await listOpenProposals(db)).map((p) => p.id).sort()).toEqual([upToDate, stale, rename].sort());
    expect(await view(upToDate)).toMatchObject({ status: "open", revision: 2, outOfDate: false, proposerCanChange: false });
    expect(await view(stale)).toMatchObject({ status: "open", outOfDate: true, proposerCanChange: true });
    expect(waitingText(await view(stale), await activeApprovers(db), casey)).toBe("Waiting for Kale to check it against the new official text");
    expect(waitingText(await view(upToDate), await activeApprovers(db), kale)).toBe("Waiting for you");
    expect(await view(declined)).toMatchObject({ status: "declined", declineReason: "Too low.", outOfDate: false });
    expect(await view(withdrawn)).toMatchObject({ status: "withdrawn", decidedByName: "Casey" });
    // The decision the look-alike took part in now shows which Casey that was.
    expect(approvalLine((await view(withTwin.id)).approvals)).toMatch(/^Approved by Casey \(2\) and Kale, /);
    expect(await view(solo.id)).toMatchObject({ decidedAlone: true, soloOpen: true, superseded: true, direct: true });
    expect((await listOneOwnerDecisions(db)).map((p) => p.id)).toEqual([solo.id]);
    expect((await listDecisions(db, tree, {}, 50)).map((p) => p.id)).toEqual([oldStructure, withTwin.id, solo.id, both.id]);
    // A section change approved before its sentence was recorded shows the title it was stored with.
    expect(displayTitle(await view(oldStructure), tree)).toBe("Archive 2 Old plans");
    expect((await listVersions(db, wages)).map((v) => [v.version, docToText(v.content)])).toEqual([
      [3, "$15.00/hr. Kale may draw $5,000."],
      [2, "$15.00/hr"],
      [1, "$14.00/hr"],
    ]);

    // And people carry on using the app on these records.
    useAsTheAppDatabase(handle);
    const actor = async (email: string): Promise<Actor> => {
      const [row] = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          roleKey: schema.users.roleKey,
          roleName: schema.roles.name,
          permissions: schema.roles.permissions,
        })
        .from(schema.users)
        .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
        .where(eq(schema.users.email, email));
      return row;
    };
    const [kaleNow, caseyNow, karenNow] = [await actor("kale@example.com"), await actor("casey@example.com"), await actor("karen@example.com")];
    const page = async (id: string) => {
      const p = await view(id);
      const change = await loadTextChange(db, p);
      return { revision: p.revision, currentVersionId: change?.currentVersionId };
    };
    const official = async () => docToText((await loadOfficial(db, wages))!.content);

    // The proposal that is up to date: the other Owner approves, two people decided.
    expect(await approveProposal(kaleNow, upToDate, await page(upToDate))).toEqual({ approved: true, waitingFor: [] });
    expect(await view(upToDate)).toMatchObject({ status: "approved", decidedAlone: false });
    expect(await official()).toBe("$16.00/hr. Kale may draw $5,000.");
    // The old one is out of date: refused until Kale has checked it against the text as it is now.
    await expect(approveProposal(caseyNow, stale, await page(stale))).rejects.toThrow(
      "The official text of this section has changed since Kale proposed this.",
    );
    await editProposal(
      kaleNow,
      stale,
      { kind: "decision", sectionId: wages, title: "Start at $13", proposedOfficial: JSON.parse(doc("$13.00/hr")) },
      { currentVersionId: (await page(stale)).currentVersionId },
    );
    expect(await approveProposal(caseyNow, stale, await page(stale))).toEqual({ approved: true, waitingFor: [] });
    expect(await official()).toBe("$13.00/hr");
    // The section change: approved, and recorded under the sentence that was approved.
    expect(await approveProposal(caseyNow, rename, { revision: 1 })).toEqual({ approved: true, waitingFor: [] });
    expect(await view(rename)).toMatchObject({ status: "approved", decidedTitle: 'Rename 1.2 Benefits to "Perks"' });
    expect((await loadTree(db))[0].children.map((n) => n.title)).toEqual(["Wages", "Perks", "Hiring"]);
    // A direct edit, and an endorsement of something long declined.
    expect(await saveOfficial(kaleNow, hiring, JSON.parse(doc("We hire in March.")))).toEqual({ changed: true, version: 1 });
    await expect(endorseProposal(karenNow, declined, { revision: 1 })).rejects.toThrow("declined or withdrawn");

    // People: the mistyped Lee no longer holds that name; the removed
    // look-alike comes back only under the name it now has; names in use are taken.
    const mail = { baseUrl: "https://manual.example.com", send: async () => {} };
    const newLee = await addUser(kaleNow, { name: "Lee", email: "lee@example.com", roleKey: "advisor" }, mail);
    expect(newLee.userId).not.toBe(lee);
    await expect(addUser(kaleNow, { name: "casey", email: "another@example.com", roleKey: "advisor" }, mail)).rejects.toThrow("already called Casey");
    await expect(addUser(kaleNow, { name: "PAT", email: "another@example.com", roleKey: "advisor" }, mail)).rejects.toThrow("already called Pat");
    expect(await addUser(kaleNow, { name: "Kale Two", email: "kale.second@example.com", roleKey: "advisor" }, mail)).toMatchObject({
      userId: twin,
      keptName: "Casey (2)",
    });
    await removeUser(kaleNow, twin);
    const [removed] = await db.select().from(schema.users).where(eq(schema.users.id, twin));
    expect(removed).toMatchObject({ name: "Casey (2)", removedBy: kale, updatedBy: kale });

    // What was decided before still cannot be changed.
    await expect(db.execute(sql`update proposals set title = 'Rewritten' where id = ${solo.id}`)).rejects.toThrow();
    await expect(db.execute(sql`update proposals set decided_title = 'Rewritten' where id = ${oldStructure}`)).rejects.toThrow();
  });
});

describe("a database from before operations records that gets the first steps of Phase 4", () => {
  /** The five starting sections that become the home of a list: the section above each (if any), and its name. */
  const STARTING_HOMES: [above: string | null, title: string][] = [
    ["Vendors and Purchasing", "Vendor Contacts"],
    ["Vendors and Purchasing", "Order Deadlines"],
    ["Finance", "Quotes"],
    ["Finance", "Payments Log"],
    [null, "Opening Timeline"],
  ];

  /** The database as Phase 3 left it, with the starting sections as first-time setup made them (in nobody's name). */
  async function approvedPhase3Database() {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_PHASE_3_REVIEW_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    const casey = await person("Casey", "casey@example.com", "owner");
    const karen = await person("Karen", "karen@example.com", "advisor");
    // (The seed of that time, written out: this database has no column for a home section yet.)
    for (const [i, top] of SEED_SECTIONS.entries()) {
      const parent = await one<{ id: string }>(sql`insert into sections (title, position) values (${top.title}, ${i + 1}) returning id`);
      for (const [j, title] of top.children.entries()) {
        await db.execute(sql`insert into sections (title, position, parent_id) values (${title}, ${j + 1}, ${parent.id})`);
      }
    }
    /** The section first-time setup made under this name. */
    const sectionId = async (title: string) => (await one<{ id: string }>(sql`select id from sections where title = ${title} and created_by is null`)).id;
    return { handle, db, one, kale, casey, karen, sectionId };
  }
  const actor = async (db: Db, email: string): Promise<Actor> => {
    const [row] = await db
      .select({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        roleKey: schema.users.roleKey,
        roleName: schema.roles.name,
        permissions: schema.roles.permissions,
      })
      .from(schema.users)
      .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
      .where(eq(schema.users.email, email));
    return row;
  };

  it("marks the starting sections that are still what first-time setup made, keeps everything else as it was, and the lists work", async () => {
    const { handle, db, one, kale, casey, sectionId } = await approvedPhase3Database();

    // What the owners did to their sections before the lists existed:
    // renamed 10 Opening Timeline,
    const timeline = await sectionId("Opening Timeline");
    await db.execute(sql`update sections set title = 'Road to opening', updated_by = ${kale}, updated_at = now() where id = ${timeline}`);
    // archived 7.2 Order Deadlines,
    const orderDeadlines = await sectionId("Order Deadlines");
    await db.execute(sql`update sections set archived_at = now(), archived_by = ${casey} where id = ${orderDeadlines}`);
    // and added a second section called Quotes, by hand, next to the one from setup.
    const finance = await sectionId("Finance");
    const seededQuotes = await sectionId("Quotes");
    const quotesByHand = (
      await one<{ id: string }>(
        sql`insert into sections (title, position, parent_id, created_by, updated_by) values ('Quotes', 4, ${finance}, ${kale}, ${kale}) returning id`,
      )
    ).id;
    // The kinds of records such a database holds: official text with its approved proposal, an open proposal, a note.
    const wages = await sectionId("Wages");
    // (An approved proposal and its official version are saved in one step: the database insists.)
    await db.transaction(async (tx) => {
      const [{ id }] = rowsOf<{ id: string }>(
        await tx.execute(sql`
          insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, status, decided_at, decided_by, decided_alone, direct, created_at)
          values ('decision', 'Edited directly', ${wages}, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${kale}, 'approved', now() - interval '3 days', ${kale}, true, true, now() - interval '3 days')
          returning id`),
      );
      await tx.execute(sql`insert into approvals (proposal_id, user_id, revision, created_at) values (${id}, ${kale}, 1, now() - interval '3 days')`);
      await tx.execute(sql`
        insert into official_versions (section_id, version, content, content_text, created_by, created_at, proposal_id)
        values (${wages}, 1, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${kale}, now() - interval '3 days', ${id})`);
    });
    const open = (
      await one<{ id: string }>(sql`
        insert into proposals (type, title, section_id, structure_change, proposed_by)
        values ('structure', 'Archive 8.2 Quotes', ${seededQuotes}, '{"action":"archive"}'::jsonb, ${casey}) returning id`)
    ).id;
    await db.execute(sql`insert into approvals (proposal_id, user_id, revision) values (${open}, ${casey}, 1)`);
    await db.execute(sql`insert into daily_logs (log_date, created_by) values ('2026-11-20', ${kale})`);
    await db.execute(sql`
      insert into notes (body, body_text, log_date, created_by, updated_by, created_at)
      values (${doc("Ask Red River Roasters about cups")}::jsonb, 'Ask Red River Roasters about cups', '2026-11-20', ${kale}, ${kale}, '2026-11-20T18:00:00Z')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, summary) values (${kale}, 'section.renamed', 'section', 'Renamed section "Opening Timeline" to "Road to opening"')`);

    const everything = async () => ({
      proposals: rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(p) - 'by_ai' - 'wording_by_ai' - 'wording_original' as row from proposals p order by p.id`)).map((r) => r.row),
      log: rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(a) as row from activity_log a order by a.id`)).map((r) => r.row),
      sections: rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(s) - 'records_home' as row from sections s order by s.id`)).map((r) => r.row),
      owner: rowsOf<{ permissions: string[] }>(await db.execute(sql`select permissions from roles where key = 'owner'`))[0].permissions,
    });
    const before = await everything();
    expect(before.owner).not.toContain("manage_records");
    expect(before.proposals).toHaveLength(2);
    expect(before.sections).toHaveLength(40);

    // Now the first steps of Phase 4.
    await handle.migrate(REAL_FOLDER);

    // Which lists got a home: not the renamed one; the archived one does
    // (it shows its list again if it is restored); and where two sections
    // are called Quotes, the one first-time setup made.
    expect(await recordsHomes(db)).toEqual([
      ["orders", "Order Deadlines"],
      ["payments", "Payments Log"],
      ["quotes", "Quotes"],
      ["vendors", "Vendor Contacts"],
    ]);
    const homes = await loadRecordsHomes(db);
    expect(homes.byKind.get("quotes")).toBe(seededQuotes);
    expect(homes.bySection.has(quotesByHand)).toBe(false);
    expect(homes.bySection.has(timeline)).toBe(false);
    expect(homes.byKind.get("orders")).toBe(orderDeadlines);

    // Nothing else changed: no proposal, no line in the activity log, no section's name, place or dates.
    const after = await everything();
    expect(after.proposals).toEqual(before.proposals);
    expect(after.log).toEqual(before.log);
    expect(after.sections).toEqual(before.sections);
    // Owners may now manage records (once); Advisors may not.
    // (A later step, 0026, gives Owners the permission for saved handbooks as well.)
    expect(after.owner).toEqual([...before.owner, "manage_records", "handbook"]);
    expect(rowsOf<{ permissions: string[] }>(await db.execute(sql`select permissions from roles where key = 'advisor'`))[0].permissions).not.toContain("manage_records");
    expect(await db.select().from(schema.vendors)).toEqual([]);
    expect(await db.select().from(schema.orderDeadlines)).toEqual([]);

    // And people carry on using the app on this database.
    useAsTheAppDatabase(handle);
    const [kaleNow, caseyNow, karenNow] = [await actor(db, "kale@example.com"), await actor(db, "casey@example.com"), await actor(db, "karen@example.com")];
    expect((await listAssignable(db)).map((who) => who.name)).toEqual(["Kale", "Casey"]);
    const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    const vendor = await addVendor(kaleNow, { ...blank, company: "Red River Roasters" });
    await addOrder(caseyNow, { vendorId: vendor.id, what: "Coffee cups, 12 oz", dueDate: "2026-12-03", businessTag: "coffee_shop" });
    await addOrder(caseyNow, { vendorId: NEW_VENDOR, newVendor: "Dakota Seed Co.", what: "Vegetable seed", dueDate: "2027-01-15", businessTag: "" });
    await expect(addVendor(karenNow, { ...blank, company: "Sneaky Supplies" })).rejects.toThrow("You don't have permission to do that.");
    expect((await listVendors(db)).rows.map((v) => v.label)).toEqual(["Dakota Seed Co.", "Red River Roasters"]);
    expect((await listOrders(db, "2026-11-30")).rows.map((order) => [order.what, order.vendor.label])).toEqual([
      ["Coffee cups, 12 oz", "Red River Roasters"],
      ["Vegetable seed", "Dakota Seed Co."],
    ]);
    // A home section keeps its list through a rename; the archived one is the
    // home again, with a link, once it is restored.
    const payments = homes.byKind.get("payments")!;
    await renameSection(kaleNow, payments, "Payments");
    expect(homeSection(await loadRecordsHomes(db), await loadTree(db), "payments")).toMatchObject({ id: payments, title: "Payments" });
    expect(homeSection(homes, await loadTree(db), "orders")).toBeNull();
    await restoreSection(caseyNow, orderDeadlines);
    expect(homeSection(homes, await loadTree(db), "orders")).toMatchObject({ id: orderDeadlines, number: "7.2" });
    await archiveSection(caseyNow, orderDeadlines);
    // The list that got no home stays without one: the app cannot hand it out.
    expect(homeSection(homes, await loadTree(db), "timeline")).toBeNull();
    expect(flattenTree(await loadTree(db)).filter((node) => node.title === "Quotes")).toHaveLength(2);
  });

  it("gives no home to a section a person added under a starting name, in the very place of the one that was renamed", async () => {
    const { handle, db, kale, sectionId } = await approvedPhase3Database();
    for (const [above, title] of STARTING_HOMES) {
      const original = await sectionId(title);
      const parent = above ? await sectionId(above) : null;
      await db.execute(sql`update sections set title = ${`${title} (old)`} where id = ${original}`);
      await db.execute(sql`insert into sections (title, position, parent_id, created_by, updated_by) values (${title}, 50, ${parent}, ${kale}, ${kale})`);
    }
    await handle.migrate(REAL_FOLDER);
    expect(await recordsHomes(db)).toEqual([]);
    const homes = await loadRecordsHomes(db);
    expect([homes.byKind.size, homes.bySection.size]).toEqual([0, 0]);
    expect(homeSection(homes, await loadTree(db), "timeline")).toBeNull();
    // The step wrote nothing into the activity log.
    expect(await db.select().from(schema.activityLog)).toEqual([]);
    // The lists themselves work all the same (they are reached from Today).
    useAsTheAppDatabase(handle);
    const kaleNow = await actor(db, "kale@example.com");
    await addOrder(kaleNow, { vendorId: NEW_VENDOR, newVendor: "Red River Roasters", what: "Syrups", dueDate: "2026-12-01", businessTag: "" });
    expect((await listOrders(db, "2026-11-30")).rows.map((order) => order.what)).toEqual(["Syrups"]);
  });

  it("gives no home to a starting section that no longer sits under the section it started under", async () => {
    const { handle, db, sectionId } = await approvedPhase3Database();
    // The two sections above were renamed; the four under them still have their starting names.
    await db.execute(sql`update sections set title = 'Buying' where id = ${await sectionId("Vendors and Purchasing")}`);
    await db.execute(sql`update sections set title = 'Money' where id = ${await sectionId("Finance")}`);
    await handle.migrate(REAL_FOLDER);
    // (Opening Timeline has no section above it, so nothing was asked of it.)
    expect(await recordsHomes(db)).toEqual([["timeline", "Opening Timeline"]]);
  });

  it("gives no home where the starting sections were set up twice, and the step still goes through", async () => {
    const { handle, db, sectionId } = await approvedPhase3Database();
    for (const [above, title] of STARTING_HOMES) {
      const parent = above ? await sectionId(above) : null;
      // A second one of the same name, in the same place, also in nobody's name.
      await db.execute(sql`insert into sections (title, position, parent_id) values (${title}, 60, ${parent})`);
    }
    await handle.migrate(REAL_FOLDER);
    expect(await recordsHomes(db)).toEqual([]);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from sections`))[0].n).toBe(44);
  });
});

describe("a database with vendors and order deadlines that gets the steps for quotes and payments", () => {
  const actor = async (db: Db, email: string): Promise<Actor> => {
    const [row] = await db
      .select({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        roleKey: schema.users.roleKey,
        roleName: schema.roles.name,
        permissions: schema.roles.permissions,
      })
      .from(schema.users)
      .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
      .where(eq(schema.users.email, email));
    return row;
  };

  it("keeps every record exactly as it was, adds the two lists empty, and people carry on with all four", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_RECORDS_SLICE_1_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    const casey = await person("Casey", "casey@example.com", "owner");
    await person("Karen", "karen@example.com", "advisor");
    // The starting sections as first-time setup made them on a database of that time, the five home sections marked.
    const homeOf = (top: string, child: string | null) =>
      Object.entries(SEED_RECORDS_HOMES).find(([, place]) => place.top === top && place.child === child)?.[0] ?? null;
    for (const [i, top] of SEED_SECTIONS.entries()) {
      const parent = await one<{ id: string }>(
        sql`insert into sections (title, position, records_home) values (${top.title}, ${i + 1}, ${homeOf(top.title, null)}::records_kind) returning id`,
      );
      for (const [j, title] of top.children.entries()) {
        await db.execute(
          sql`insert into sections (title, position, parent_id, records_home) values (${title}, ${j + 1}, ${parent.id}, ${homeOf(top.title, title)}::records_kind)`,
        );
      }
    }
    expect(await recordsHomes(db)).toEqual([
      ["orders", "Order Deadlines"],
      ["payments", "Payments Log"],
      ["quotes", "Quotes"],
      ["timeline", "Opening Timeline"],
      ["vendors", "Vendor Contacts"],
    ]);

    // What the owners recorded with the first slice: vendors (one with notes, one removed since) ...
    const roasters = (
      await one<{ id: string }>(sql`
        insert into vendors (name, company, phone, email, handles, business_tag, last_contacted, notes, notes_text, created_by, updated_by, created_at, updated_at)
        values ('Sam', 'Red River Roasters', '(701) 555-0100', 'sam@example.com', 'Coffee beans', 'coffee_shop', '2026-11-10',
                ${doc("Net 30.")}::jsonb, 'Net 30.', ${kale}, ${casey}, now() - interval '9 days', now() - interval '2 days')
        returning id`)
    ).id;
    const pottery = (
      await one<{ id: string }>(sql`
        insert into vendors (company, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Old Mill Pottery', ${casey}, ${kale}, now() - interval '8 days', now() - interval '1 day', now() - interval '1 day', ${kale})
        returning id`)
    ).id;
    // ... and order deadlines: one waiting, one confirmed by someone else, one with the removed vendor, one removed.
    await db.execute(sql`
      insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, business_tag, notes, notes_text, created_by, updated_by, created_at, updated_at)
      values (${roasters}, 'House blend, first order', '2026-12-03', 'not_started', now() - interval '7 days', ${kale}, 'coffee_shop',
              ${doc("Whole bean.")}::jsonb, 'Whole bean.', ${kale}, ${kale}, now() - interval '7 days', now() - interval '7 days')`);
    await db.execute(sql`
      insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
      values (${roasters}, 'Syrups', '2026-11-01', 'confirmed', now() - interval '3 days', ${casey}, ${kale}, ${casey}, now() - interval '6 days', now() - interval '3 days')`);
    await db.execute(sql`
      insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
      values (${pottery}, 'Clay pots', '2026-12-10', 'submitted', now() - interval '4 days', ${kale}, ${casey}, ${kale}, now() - interval '5 days', now() - interval '4 days')`);
    await db.execute(sql`
      insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
      values (${roasters}, 'Paper cups', '2026-12-05', 'not_started', now() - interval '5 days', ${casey}, ${casey}, ${casey}, now() - interval '5 days', now() - interval '2 days', now() - interval '2 days', ${casey})`);
    // And what any database of the app holds: official text with its approved proposal, a note, lines in the activity log.
    const wages = (await one<{ id: string }>(sql`select id from sections where title = 'Wages'`)).id;
    await db.transaction(async (tx) => {
      const [{ id }] = rowsOf<{ id: string }>(
        await tx.execute(sql`
          insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, status, decided_at, decided_by, decided_alone, direct, created_at)
          values ('decision', 'Edited directly', ${wages}, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${kale}, 'approved', now() - interval '3 days', ${kale}, true, true, now() - interval '3 days')
          returning id`),
      );
      await tx.execute(sql`insert into approvals (proposal_id, user_id, revision, created_at) values (${id}, ${kale}, 1, now() - interval '3 days')`);
      await tx.execute(sql`
        insert into official_versions (section_id, version, content, content_text, created_by, created_at, proposal_id)
        values (${wages}, 1, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${kale}, now() - interval '3 days', ${id})`);
    });
    await db.execute(sql`insert into daily_logs (log_date, created_by) values ('2026-11-20', ${kale})`);
    await db.execute(sql`
      insert into notes (body, body_text, log_date, created_by, updated_by, created_at)
      values (${doc("Ask for a second striping quote")}::jsonb, 'Ask for a second striping quote', '2026-11-20', ${kale}, ${kale}, '2026-11-20T18:00:00Z')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${kale}, 'vendor.added', 'vendor', ${roasters}, 'Added the vendor "Sam, Red River Roasters"')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${kale}, 'vendor.removed', 'vendor', ${pottery}, 'Removed the vendor "Old Mill Pottery"')`);

    // (Left out: the marks the Phase 5 steps add to notes and proposals, each false on every row that was there.)
    const whole = async (table: ReturnType<typeof sql>, newer = sql`'{sorted_by_ai,wording_by_ai}'::text[]`) =>
      rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) - ${newer} as row from ${table} t order by t.id`)).map((r) => r.row);
    const everything = async () => ({
      vendors: await whole(sql`vendors`),
      orders: await whole(sql`order_deadlines`),
      sections: await whole(sql`sections`),
      proposals: await whole(sql`proposals`, sql`'{by_ai,wording_by_ai,wording_original}'::text[]`),
      versions: await whole(sql`official_versions`),
      notes: await whole(sql`notes`),
      users: await whole(sql`users`),
      log: await whole(sql`activity_log`),
      roles: rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(r) as row from roles r order by r.key`)).map((r) => r.row),
    });
    const before = await everything();
    expect([before.vendors.length, before.orders.length, before.sections.length, before.proposals.length, before.log.length]).toEqual([2, 4, 39, 1, 2]);
    const tables = async () =>
      rowsOf<{ name: string }>(await db.execute(sql`select tablename as name from pg_tables where schemaname = 'public' and tablename in ('quotes', 'payments') order by 1`)).map((t) => t.name);
    expect(await tables()).toEqual([]);

    // Now the steps for quotes and payments.
    await handle.migrate(REAL_FOLDER);

    // Not one existing row changed: no vendor, no order deadline, no section (homes included), no proposal,
    // no person, no role, and no line was written into the activity log.
    expect(await everything()).toEqual(withLaterPermissions(before));
    // The two new lists are there, empty, and protected like the others.
    expect(await tables()).toEqual(["payments", "quotes"]);
    expect(await db.select().from(schema.quotes)).toEqual([]);
    expect(await db.select().from(schema.payments)).toEqual([]);
    const guarded = rowsOf<{ name: string; protected: boolean; deletes: boolean }>(
      await db.execute(sql`
        select c.relname as name, c.relrowsecurity as protected, has_table_privilege('ppf_app', c.oid, 'DELETE') as deletes
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('quotes', 'payments') order by 1`),
    );
    expect(guarded).toEqual([
      { name: "payments", protected: true, deletes: false },
      { name: "quotes", protected: true, deletes: false },
    ]);

    // And people carry on, with what was there and with the new lists together.
    useAsTheAppDatabase(handle);
    const [kaleNow, caseyNow, karenNow] = [await actor(db, "kale@example.com"), await actor(db, "casey@example.com"), await actor(db, "karen@example.com")];
    const today = "2026-11-30";
    expect((await listVendors(db)).rows.map((v) => v.label)).toEqual(["Sam, Red River Roasters"]);
    expect((await listRemovedVendors(db)).map((v) => [v.label, v.removedByName])).toEqual([["Old Mill Pottery", "Kale"]]);
    expect((await listOrders(db, today)).rows.map((order) => [order.what, order.vendor.label, order.status])).toEqual([
      ["House blend, first order", "Sam, Red River Roasters", "not_started"],
      ["Clay pots", "Old Mill Pottery (removed)", "submitted"],
    ]);
    expect((await listConfirmedOrders(db, today)).rows.map((order) => [order.what, order.statusByName])).toEqual([["Syrups", "Casey"]]);

    // A quote from a vendor that was already there, and one from a new vendor, for the same project.
    const first = await addQuote(kaleNow, { project: "Espresso machine install", vendorId: roasters, amount: "1,850", receivedOn: "2026-11-25", validUntil: "2026-12-20", workDate: "2027-01-12", businessTag: "coffee_shop", sectionId: "" });
    const second = await addQuote(caseyNow, { project: "espresso machine install", vendorId: NEW_VENDOR, newVendor: "Northside Electric", amount: "2,100", receivedOn: "", validUntil: "", workDate: "", status: "received", businessTag: "coffee_shop", sectionId: wages });
    await expect(addQuote(kaleNow, { project: "Patio pots", vendorId: pottery, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "garden_center", sectionId: "" })).rejects.toThrow(
      "Old Mill Pottery has been removed, so it can't be chosen. Choose another vendor.",
    );
    await expect(addQuote(karenNow, { project: "Sneaky", vendorId: roasters, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" })).rejects.toThrow(
      "You don't have permission to do that.",
    );
    await setQuoteStatus(caseyNow, first.id, "approved");
    expect((await listQuotes(db)).rows.map((quote) => [quote.project, quote.vendor.label, quote.amount, quote.status, quote.statusByName, quote.sameProject])).toEqual([
      ["espresso machine install", "Northside Electric", "$2,100.00", "received", "Casey", 2],
      ["Espresso machine install", "Sam, Red River Roasters", "$1,850.00", "approved", "Casey", 2],
    ]);
    expect((await compareQuotes(db, "Espresso machine install")).quotes.map((quote) => quote.vendor.label)).toEqual(["Sam, Red River Roasters", "Northside Electric"]);
    expect((await listQuotes(db)).rows[0].section).toMatchObject({ label: "2.1 Wages", archived: false });

    // Payments: to the old vendor for its quote, to a typed name, and none by the Advisor.
    await addPayment(caseyNow, { paidOn: "2026-11-28", vendorId: roasters, amount: "925", method: "check", purpose: "Half up front", businessTag: "coffee_shop", quoteId: first.id });
    await addPayment(kaleNow, { paidOn: "2026-11-29", vendorId: "typed", paidTo: "County permit office", amount: "85.50", method: "card", purpose: "Sign permit", businessTag: "both", quoteId: "" });
    await expect(addPayment(karenNow, { paidOn: "2026-11-29", vendorId: roasters, amount: "1", method: "cash", purpose: "", businessTag: "both", quoteId: "" })).rejects.toThrow(
      "You don't have permission to do that.",
    );
    expect((await listPayments(db)).rows.map((payment) => [payment.paidOn, payment.amount, payment.paidTo.label, payment.quote?.label ?? null])).toEqual([
      ["2026-11-29", "$85.50", "County permit office", null],
      ["2026-11-28", "$925.00", "Sam, Red River Roasters", "Espresso machine install (Sam, Red River Roasters)"],
    ]);
    expect(await paymentTotals(db)).toMatchObject({ gardenCenter: "$0.00", coffeeShop: "$925.00", both: "$85.50", all: "$1,010.50", count: 2 });
    expect(await listPaymentsOfQuote(db, first.id)).toMatchObject({ count: 1, total: "$925.00" });

    // The old vendor's page now lists its order deadlines, its quote and its payment together.
    expect((await listOrdersOfVendor(db, roasters, today)).map((order) => order.what)).toEqual(["Syrups", "House blend, first order"]);
    expect((await listQuotesOfVendor(db, roasters)).rows.map((quote) => quote.project)).toEqual(["Espresso machine install"]);
    expect((await listPaymentsOfVendor(db, roasters)).rows.map((payment) => payment.amount)).toEqual(["$925.00"]);
    // The home sections of the two lists, marked long before, now show them.
    const homes = await loadRecordsHomes(db);
    expect(await loadHomeBlock(db, homes.byKind.get("quotes")!, today)).toMatchObject({ kind: "quotes", rows: [{ id: second.id }, { id: first.id }] });
    expect(await loadHomeBlock(db, homes.byKind.get("payments")!, today)).toMatchObject({ kind: "payments", rows: [{ amount: "$85.50" }, { amount: "$925.00" }] });
    // An order deadline can still be added, to the vendor a quote just added.
    await addOrder(kaleNow, { vendorId: second.vendorId, what: "Outlet covers", dueDate: "2026-12-15", businessTag: "" });
    expect((await listOrders(db, today)).rows.map((order) => order.what)).toContain("Outlet covers");
  });
});

describe("a database with quotes and payments that gets the steps for to-dos and milestones", () => {
  const actor = async (db: Db, email: string): Promise<Actor> => {
    const [row] = await db
      .select({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        roleKey: schema.users.roleKey,
        roleName: schema.roles.name,
        permissions: schema.roles.permissions,
      })
      .from(schema.users)
      .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
      .where(eq(schema.users.email, email));
    return row;
  };

  it("keeps every record exactly as it was, adds the two lists empty, and the old records can be tied to, linked and found", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_RECORDS_SLICE_2_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    const casey = await person("Casey", "casey@example.com", "owner");
    await person("Karen", "karen@example.com", "advisor");
    // The starting sections as first-time setup made them, the five home sections marked.
    const homeOf = (top: string, child: string | null) =>
      Object.entries(SEED_RECORDS_HOMES).find(([, place]) => place.top === top && place.child === child)?.[0] ?? null;
    for (const [i, top] of SEED_SECTIONS.entries()) {
      const parent = await one<{ id: string }>(
        sql`insert into sections (title, position, records_home) values (${top.title}, ${i + 1}, ${homeOf(top.title, null)}::records_kind) returning id`,
      );
      for (const [j, title] of top.children.entries()) {
        await db.execute(
          sql`insert into sections (title, position, parent_id, records_home) values (${title}, ${j + 1}, ${parent.id}, ${homeOf(top.title, title)}::records_kind)`,
        );
      }
    }
    const sectionId = async (title: string) => (await one<{ id: string }>(sql`select id from sections where title = ${title}`)).id;
    const signage = await sectionId("Signage");
    const timelineHome = await sectionId("Opening Timeline");

    // What the owners recorded with the first two slices: vendors (one removed since) ...
    const signs = (
      await one<{ id: string }>(sql`
        insert into vendors (name, company, handles, business_tag, notes, notes_text, created_by, updated_by, created_at, updated_at)
        values ('Sam', 'Prairie Sign Works', 'Signs', 'garden_center', ${doc("Net 30.")}::jsonb, 'Net 30.', ${kale}, ${casey}, now() - interval '9 days', now() - interval '2 days')
        returning id`)
    ).id;
    const pottery = (
      await one<{ id: string }>(sql`
        insert into vendors (company, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Old Mill Pottery', ${casey}, ${kale}, now() - interval '8 days', now() - interval '1 day', now() - interval '1 day', ${kale})
        returning id`)
    ).id;
    // ... order deadlines: one waiting, one confirmed, one removed ...
    const posts = (
      await one<{ id: string }>(sql`
        insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
        values (${signs}, 'Sign posts', '2026-12-03', 'not_started', now() - interval '7 days', ${kale}, ${kale}, ${kale}, now() - interval '7 days', now() - interval '7 days')
        returning id`)
    ).id;
    await db.execute(sql`
      insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
      values (${signs}, 'Banner cloth', '2026-11-01', 'confirmed', now() - interval '3 days', ${casey}, ${kale}, ${casey}, now() - interval '6 days', now() - interval '3 days')`);
    await db.execute(sql`
      insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
      values (${pottery}, 'Clay pots', '2026-12-05', 'not_started', now() - interval '5 days', ${casey}, ${casey}, ${casey}, now() - interval '5 days', now() - interval '2 days', now() - interval '2 days', ${casey})`);
    // ... quotes: one approved with a work date and a linked section, one still waiting with a date to follow up, one removed ...
    const frontSign = (
      await one<{ id: string }>(sql`
        insert into quotes (project, vendor_id, amount_cents, received_on, valid_until, work_date, status, status_at, status_by, business_tag, section_id, notes, notes_text, created_by, updated_by, created_at, updated_at)
        values ('Front sign', ${signs}, 420050, '2026-11-20', '2026-12-20', '2027-01-12', 'approved', now() - interval '2 days', ${casey}, 'garden_center', ${signage},
                ${doc("Lit from behind.")}::jsonb, 'Lit from behind.', ${kale}, ${casey}, now() - interval '6 days', now() - interval '2 days')
        returning id`)
    ).id;
    await db.execute(sql`
      insert into quotes (project, vendor_id, valid_until, status, status_at, status_by, business_tag, created_by, updated_by, created_at, updated_at)
      values ('Window lettering', ${signs}, '2026-12-08', 'requested', now() - interval '5 days', ${kale}, 'both', ${kale}, ${kale}, now() - interval '5 days', now() - interval '5 days')`);
    await db.execute(sql`
      insert into quotes (project, vendor_id, status, status_at, status_by, business_tag, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
      values ('Patio pots', ${pottery}, 'received', now() - interval '4 days', ${casey}, 'garden_center', ${casey}, ${kale}, now() - interval '4 days', now() - interval '1 day', now() - interval '1 day', ${kale})`);
    // ... and payments: to a vendor for its quote, to a typed name, and one removed.
    await db.execute(sql`
      insert into payments (paid_on, vendor_id, amount_cents, method, purpose, business_tag, quote_id, created_by, updated_by, created_at, updated_at)
      values ('2026-11-28', ${signs}, 210000, 'check', 'Half up front', 'garden_center', ${frontSign}, ${casey}, ${casey}, now() - interval '2 days', now() - interval '2 days')`);
    await db.execute(sql`
      insert into payments (paid_on, paid_to, amount_cents, method, purpose, business_tag, created_by, updated_by, created_at, updated_at)
      values ('2026-11-29', 'County permit office', 8550, 'card', 'Sign permit', 'both', ${kale}, ${kale}, now() - interval '1 day', now() - interval '1 day')`);
    await db.execute(sql`
      insert into payments (paid_on, paid_to, amount_cents, method, business_tag, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
      values ('2026-11-30', 'Typed by mistake', 100, 'cash', 'both', ${kale}, ${kale}, now() - interval '1 day', now() - interval '1 hour', now() - interval '1 hour', ${kale})`);
    // And what any database of the app holds: official text with its approved proposal, a note filed under a section, lines in the activity log.
    const wages = await sectionId("Wages");
    await db.transaction(async (tx) => {
      const [{ id }] = rowsOf<{ id: string }>(
        await tx.execute(sql`
          insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, status, decided_at, decided_by, decided_alone, direct, created_at)
          values ('decision', 'Edited directly', ${wages}, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${kale}, 'approved', now() - interval '3 days', ${kale}, true, true, now() - interval '3 days')
          returning id`),
      );
      await tx.execute(sql`insert into approvals (proposal_id, user_id, revision, created_at) values (${id}, ${kale}, 1, now() - interval '3 days')`);
      await tx.execute(sql`
        insert into official_versions (section_id, version, content, content_text, created_by, created_at, proposal_id)
        values (${wages}, 1, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${kale}, now() - interval '3 days', ${id})`);
    });
    await db.execute(sql`insert into daily_logs (log_date, created_by) values ('2026-11-20', ${kale})`);
    const note = (
      await one<{ id: string }>(sql`
        insert into notes (body, body_text, log_date, business_tag, sorted_at, sorted_by, created_by, updated_by, created_at)
        values (${doc("Ask the sign shop about a second quote")}::jsonb, 'Ask the sign shop about a second quote', '2026-11-20', 'garden_center', '2026-11-20T19:00:00Z', ${kale}, ${kale}, ${kale}, '2026-11-20T18:00:00Z')
        returning id`)
    ).id;
    await db.execute(sql`insert into note_sections (note_id, section_id, created_by, created_at) values (${note}, ${signage}, ${kale}, '2026-11-20T19:00:00Z')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${kale}, 'quote.added', 'quote', ${frontSign}, 'Added the quote "Front sign" (Sam, Prairie Sign Works)')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${casey}, 'quote.status_set', 'quote', ${frontSign}, 'Set the quote "Front sign" (Sam, Prairie Sign Works) to Approved')`);

    // (Left out: the marks the Phase 5 steps add to notes and proposals, each false on every row that was there.)
    const whole = async (table: ReturnType<typeof sql>, newer = sql`'{sorted_by_ai,wording_by_ai}'::text[]`) =>
      rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) - ${newer} as row from ${table} t order by t.id`)).map((r) => r.row);
    const everything = async () => ({
      vendors: await whole(sql`vendors`),
      orders: await whole(sql`order_deadlines`),
      quotes: await whole(sql`quotes`),
      payments: await whole(sql`payments`),
      sections: await whole(sql`sections`),
      proposals: await whole(sql`proposals`, sql`'{by_ai,wording_by_ai,wording_original}'::text[]`),
      versions: await whole(sql`official_versions`),
      notes: await whole(sql`notes`),
      filings: await whole(sql`note_sections`),
      users: await whole(sql`users`),
      log: await whole(sql`activity_log`),
      roles: rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(r) as row from roles r order by r.key`)).map((r) => r.row),
    });
    const before = await everything();
    expect([before.vendors.length, before.orders.length, before.quotes.length, before.payments.length, before.sections.length, before.notes.length, before.log.length]).toEqual([2, 3, 3, 3, 39, 1, 2]);
    const tables = async () =>
      rowsOf<{ name: string }>(await db.execute(sql`select tablename as name from pg_tables where schemaname = 'public' and tablename in ('todos', 'milestones') order by 1`)).map((t) => t.name);
    expect(await tables()).toEqual([]);

    // Now the steps for to-dos and milestones.
    await handle.migrate(REAL_FOLDER);

    // Not one existing row changed: no vendor, order deadline, quote or payment, no section (homes included),
    // no proposal, note, person or role, and no line was written into the activity log.
    expect(await everything()).toEqual(withLaterPermissions(before));
    // The two new lists are there, empty, and protected like the others.
    expect(await tables()).toEqual(["milestones", "todos"]);
    expect(await db.select().from(schema.todos)).toEqual([]);
    expect(await db.select().from(schema.milestones)).toEqual([]);
    const guarded = rowsOf<{ name: string; protected: boolean; deletes: boolean }>(
      await db.execute(sql`
        select c.relname as name, c.relrowsecurity as protected, has_table_privilege('ppf_app', c.oid, 'DELETE') as deletes
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('todos', 'milestones') order by 1`),
    );
    expect(guarded).toEqual([
      { name: "milestones", protected: true, deletes: false },
      { name: "todos", protected: true, deletes: false },
    ]);

    // And people carry on, with what was there and with the new lists together.
    useAsTheAppDatabase(handle);
    const [kaleNow, caseyNow, karenNow] = [await actor(db, "kale@example.com"), await actor(db, "casey@example.com"), await actor(db, "karen@example.com")];
    const today = "2026-11-30";
    // With nothing added yet, both new parts of Today read the old records: what is coming up in the next 14 days.
    expect((await loadTodayTodos(db, today)).groups).toEqual([]);
    expect((await loadComingUp(db, today)).rows.map((row) => [row.kindWords, row.title, row.date])).toEqual([
      ["Order by", "Sign posts", "2026-12-03"],
      ["Quote valid until", "Window lettering", "2026-12-08"],
    ]);
    expect(await loadTimeline(db, today, "2027-03-01")).toMatchObject({ count: 0, noDate: [], nextId: null });
    expect(await loadHomeBlock(db, timelineHome, today)).toMatchObject({ kind: "timeline", rows: [], emptyText: "No milestones yet." });

    // A to-do made from the note written long before: it starts with that note's business and its one section.
    const start = await todoStartFromNote(db, note);
    expect(start).toMatchObject({ sourceNote: { id: note, label: "Note by Kale, Nov 20, 2026" }, businessTag: "garden_center", section: { id: signage, label: "5.2 Signage" } });
    const second = await addTodo(caseyNow, { title: "Ask for a second sign quote", dueDate: "2026-11-28", assignedTo: kale, businessTag: "garden_center", sectionId: signage, sourceNoteId: note });
    const call = await addTodo(kaleNow, { title: "Call the electrician" });
    await expect(addTodo(karenNow, { title: "Sneaky" })).rejects.toThrow("You don't have permission to do that.");
    expect((await todosForNotes(db, [note])).get(note)).toEqual([{ id: second.id, title: "Ask for a second sign quote", status: "open", statusWords: "open", byAi: false }]);
    expect((await listTodos(db, today)).rows.map((todo) => [todo.title, todo.overdue, todo.assignedTo?.name ?? null, todo.section?.label ?? null])).toEqual([
      ["Ask for a second sign quote", true, "Kale", "5.2 Signage"],
      ["Call the electrician", false, null, null],
    ]);
    expect((await loadTodayTodos(db, today)).groups.map((group) => [group.heading, group.todos.map((todo) => todo.title)])).toEqual([["Kale", ["Ask for a second sign quote"]]]);

    // Milestones tied to records that were there before: the old quote's work date, the old order's date.
    const lit = await addMilestone(kaleNow, { name: "Front sign up", assignedTo: casey, tiedTo: tieValue("quote", frontSign) });
    const ordered = await addMilestone(caseyNow, { name: "Posts ordered", assignedTo: "", tiedTo: tieValue("order", posts) });
    await addMilestone(kaleNow, { name: "Second quote in", assignedTo: "", tiedTo: tieValue("todo", second.id) });
    await addMilestone(kaleNow, { name: "Doors open", assignedTo: "", tiedTo: "", targetDate: "2027-03-01" });
    await expect(addMilestone(karenNow, { name: "Sneaky", assignedTo: "", tiedTo: "", targetDate: "2027-03-01" })).rejects.toThrow("You don't have permission to do that.");
    expect((await listMilestones(db, today)).map((milestone) => [milestone.name, milestone.date, milestone.statusWords, milestone.state])).toEqual([
      ["Second quote in", "2026-11-28", "Not started", "overdue"],
      ["Posts ordered", "2026-12-03", "Not started", "ahead"],
      ["Front sign up", "2027-01-12", "Approved", "ahead"],
      ["Doors open", "2027-03-01", "Not started", "ahead"],
    ]);
    expect((await listMilestones(db, today)).find((milestone) => milestone.id === lit.id)).toMatchObject({
      assignedTo: { name: "Casey" },
      tieWords: 'The date and status come from the quote "Front sign" (Sam, Prairie Sign Works). Change them there.',
    });
    // Today now names the order's milestone on the order's own row, and the to-do's milestone as overdue.
    expect((await loadComingUp(db, today)).rows.map((row) => [row.kindWords, row.title, row.lateWords, row.milestoneWords])).toEqual([
      ["Milestone", "Second quote in", "Overdue, was due Nov 28", null],
      ["Order by", "Sign posts", null, "(milestone: Posts ordered)"],
      ["Quote valid until", "Window lettering", null, null],
    ]);
    // Ticking the to-do finishes its milestone.
    await tickTodo(kaleNow, second.id, true);
    expect((await listMilestones(db, today))[0]).toMatchObject({ name: "Second quote in", statusWords: "Done", state: "done" });
    expect((await loadTodayTodos(db, today)).groups).toEqual([]);

    // The home section of the timeline, marked long before, now shows it; the old quote's section lists the quote
    // (the to-do linked to it is done, so it is not listed any more); and search finds old and new together.
    const homes = await loadRecordsHomes(db);
    expect(homes.byKind.get("timeline")).toBe(timelineHome);
    expect(await loadHomeBlock(db, timelineHome, today)).toMatchObject({ kind: "timeline", rows: [{ id: ordered.id }, { id: lit.id }, { name: "Doors open" }] });
    expect(await loadLinkedRecords(db, signage, today)).toMatchObject({ todos: [], quotes: [{ project: "Front sign", amount: "$4,200.50" }] });
    // (A quote, an order deadline and a payment are also found by their vendor's name.)
    const found = await search(db, await loadTree(db), "sign");
    expect(found.quotes.map((hit) => hit.project)).toEqual(["Window lettering", "Front sign"]);
    expect(found.todos.map((hit) => [hit.title, hit.status])).toEqual([["Ask for a second sign quote", "done"]]);
    expect(found.vendors.map((hit) => hit.label)).toEqual(["Sam, Prairie Sign Works"]);
    expect(found.orders.map((hit) => hit.what)).toEqual(["Banner cloth", "Sign posts"]);
    expect(found.payments.map((hit) => hit.title)).toEqual(["$85.50 to County permit office", "$2,100.00 to Sam, Prairie Sign Works"]);
    expect(found.milestones.map((hit) => hit.name)).toEqual(["Front sign up"]);
    expect((await listTodos(db, today)).rows.map((todo) => todo.id)).toEqual([call.id]);
  });
});

describe("a database with every kind of record that gets the steps for the documents library", () => {
  const actor = async (db: Db, email: string): Promise<Actor> => {
    const [row] = await db
      .select({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        roleKey: schema.users.roleKey,
        roleName: schema.roles.name,
        permissions: schema.roles.permissions,
      })
      .from(schema.users)
      .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
      .where(eq(schema.users.email, email));
    return row;
  };

  it("keeps every record exactly as it was, adds the library empty, and files can be added to what was there before", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_RECORDS_SLICE_3_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    const casey = await person("Casey", "casey@example.com", "owner");
    await person("Karen", "karen@example.com", "advisor");
    // The starting sections as first-time setup made them, the five home sections marked.
    const homeOf = (top: string, child: string | null) =>
      Object.entries(SEED_RECORDS_HOMES).find(([, place]) => place.top === top && place.child === child)?.[0] ?? null;
    for (const [i, top] of SEED_SECTIONS.entries()) {
      const parent = await one<{ id: string }>(
        sql`insert into sections (title, position, records_home) values (${top.title}, ${i + 1}, ${homeOf(top.title, null)}::records_kind) returning id`,
      );
      for (const [j, title] of top.children.entries()) {
        await db.execute(
          sql`insert into sections (title, position, parent_id, records_home) values (${title}, ${j + 1}, ${parent.id}, ${homeOf(top.title, title)}::records_kind)`,
        );
      }
    }
    const sectionId = async (title: string) => (await one<{ id: string }>(sql`select id from sections where title = ${title}`)).id;
    const signage = await sectionId("Signage");
    const wages = await sectionId("Wages");
    const hiring = await sectionId("Hiring");

    // What the owners recorded with the first three slices: a vendor, an order deadline ...
    const signs = (
      await one<{ id: string }>(sql`
        insert into vendors (name, company, business_tag, created_by, updated_by, created_at, updated_at)
        values ('Sam', 'Prairie Sign Works', 'garden_center', ${kale}, ${kale}, now() - interval '9 days', now() - interval '9 days')
        returning id`)
    ).id;
    const posts = (
      await one<{ id: string }>(sql`
        insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
        values (${signs}, 'Sign posts', '2026-12-03', 'not_started', now() - interval '7 days', ${kale}, ${kale}, ${kale}, now() - interval '7 days', now() - interval '7 days')
        returning id`)
    ).id;
    // ... quotes (one of them removed) ...
    const frontSign = (
      await one<{ id: string }>(sql`
        insert into quotes (project, vendor_id, amount_cents, work_date, status, status_at, status_by, business_tag, section_id, created_by, updated_by, created_at, updated_at)
        values ('Front sign', ${signs}, 420050, '2027-01-12', 'approved', now() - interval '2 days', ${casey}, 'garden_center', ${signage}, ${kale}, ${casey}, now() - interval '6 days', now() - interval '2 days')
        returning id`)
    ).id;
    const oldQuote = (
      await one<{ id: string }>(sql`
        insert into quotes (project, vendor_id, status, status_at, status_by, business_tag, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Patio pots', ${signs}, 'received', now() - interval '4 days', ${casey}, 'both', ${casey}, ${kale}, now() - interval '4 days', now() - interval '1 day', now() - interval '1 day', ${kale})
        returning id`)
    ).id;
    // ... payments, to a vendor and to a typed name ...
    const deposit = (
      await one<{ id: string }>(sql`
        insert into payments (paid_on, vendor_id, amount_cents, method, purpose, business_tag, quote_id, created_by, updated_by, created_at, updated_at)
        values ('2026-11-28', ${signs}, 210000, 'check', 'Half up front', 'garden_center', ${frontSign}, ${casey}, ${casey}, now() - interval '2 days', now() - interval '2 days')
        returning id`)
    ).id;
    await db.execute(sql`
      insert into payments (paid_on, paid_to, amount_cents, method, purpose, business_tag, created_by, updated_by, created_at, updated_at)
      values ('2026-11-29', 'County permit office', 8550, 'card', 'Sign permit', 'both', ${kale}, ${kale}, now() - interval '1 day', now() - interval '1 day')`);
    // ... a note filed under a section, with a to-do made from it, another to-do that is done, one removed ...
    await db.execute(sql`insert into daily_logs (log_date, created_by) values ('2026-11-20', ${kale})`);
    const note = (
      await one<{ id: string }>(sql`
        insert into notes (body, body_text, log_date, business_tag, sorted_at, sorted_by, created_by, updated_by, created_at)
        values (${doc("The sign shop sent its permit")}::jsonb, 'The sign shop sent its permit', '2026-11-20', 'garden_center', '2026-11-20T19:00:00Z', ${kale}, ${kale}, ${kale}, '2026-11-20T18:00:00Z')
        returning id`)
    ).id;
    await db.execute(sql`insert into note_sections (note_id, section_id, created_by, created_at) values (${note}, ${signage}, ${kale}, '2026-11-20T19:00:00Z')`);
    const todo = (
      await one<{ id: string }>(sql`
        insert into todos (title, description, description_text, assigned_to, due_date, status, status_at, status_by, priority, business_tag, section_id, source_note_id, created_by, updated_by, created_at, updated_at)
        values ('File the sign permit', ${doc("In the blue folder.")}::jsonb, 'In the blue folder.', ${casey}, '2026-12-01', 'in_progress', now() - interval '1 day', ${casey}, 'high', 'garden_center', ${signage}, ${note},
                ${kale}, ${casey}, now() - interval '3 days', now() - interval '1 day')
        returning id`)
    ).id;
    await db.execute(sql`
      insert into todos (title, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
      values ('Measure the sign post', 'done', now() - interval '2 days', ${kale}, ${kale}, ${kale}, now() - interval '5 days', now() - interval '2 days')`);
    await db.execute(sql`
      insert into todos (title, status, status_at, status_by, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
      values ('Neon sign idea', 'open', now() - interval '5 days', ${casey}, ${casey}, ${casey}, now() - interval '5 days', now() - interval '4 days', now() - interval '4 days', ${casey})`);
    // ... milestones: one with its own date, one tied to each kind of record ...
    await db.execute(sql`
      insert into milestones (name, target_date, status, status_at, status_by, assigned_to, created_by, updated_by, created_at, updated_at)
      values ('Doors open', '2027-03-01', 'not_started', now() - interval '3 days', ${kale}, ${casey}, ${kale}, ${kale}, now() - interval '3 days', now() - interval '3 days')`);
    await db.execute(sql`insert into milestones (name, tied_quote_id, created_by, updated_by, created_at, updated_at) values ('Front sign up', ${frontSign}, ${kale}, ${kale}, now() - interval '3 days', now() - interval '3 days')`);
    await db.execute(sql`insert into milestones (name, tied_order_id, created_by, updated_by, created_at, updated_at) values ('Posts ordered', ${posts}, ${casey}, ${casey}, now() - interval '3 days', now() - interval '3 days')`);
    await db.execute(sql`insert into milestones (name, tied_todo_id, created_by, updated_by, created_at, updated_at) values ('Permit filed', ${todo}, ${kale}, ${kale}, now() - interval '3 days', now() - interval '3 days')`);
    // ... and proposals: one approved with its official version, one declined, one still open.
    const approved = await db.transaction(async (tx) => {
      const [{ id }] = rowsOf<{ id: string }>(
        await tx.execute(sql`
          insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, status, decided_at, decided_by, decided_alone, created_at)
          values ('decision', 'Starting wage', ${wages}, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${kale}, 'approved', now() - interval '3 days', ${casey}, false, now() - interval '4 days')
          returning id`),
      );
      await tx.execute(sql`insert into approvals (proposal_id, user_id, revision, created_at) values (${id}, ${kale}, 1, now() - interval '4 days')`);
      await tx.execute(sql`insert into approvals (proposal_id, user_id, revision, created_at) values (${id}, ${casey}, 1, now() - interval '3 days')`);
      await tx.execute(sql`
        insert into official_versions (section_id, version, content, content_text, created_by, created_at, proposal_id)
        values (${wages}, 1, ${doc("$15.00/hr")}::jsonb, '$15.00/hr', ${casey}, now() - interval '3 days', ${id})`);
      return id;
    });
    // (Written straight into the table as declined. Its proposer's approval is left out: the database takes no
    // approval on a declined proposal, from anyone.)
    const declined = (
      await one<{ id: string }>(sql`
        insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, status, decided_at, decided_by, created_at)
        values ('decision', 'Hire in June', ${hiring}, ${doc("We hire in June.")}::jsonb, 'We hire in June.', ${kale}, 'declined', now() - interval '2 days', ${casey}, now() - interval '3 days')
        returning id`)
    ).id;
    const open = (
      await one<{ id: string }>(sql`
        insert into proposals (type, title, section_id, business_tag, proposed_official, proposed_official_text, proposed_by, created_at)
        values ('decision', 'Hire in March', ${hiring}, 'coffee_shop', ${doc("We hire in March.")}::jsonb, 'We hire in March.', ${casey}, now() - interval '1 day')
        returning id`)
    ).id;
    await db.execute(sql`insert into approvals (proposal_id, user_id, revision, created_at) values (${open}, ${casey}, 1, now() - interval '1 day')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${kale}, 'quote.added', 'quote', ${frontSign}, 'Added the quote "Front sign" (Sam, Prairie Sign Works)')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${casey}, 'todo.status_set', 'todo', ${todo}, 'Set the to-do "File the sign permit" to In progress')`);

    // (Left out: the marks the Phase 5 steps add to notes and proposals, each false on every row that was there.)
    const whole = async (table: ReturnType<typeof sql>, newer = sql`'{sorted_by_ai,wording_by_ai}'::text[]`) =>
      rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) - ${newer} as row from ${table} t order by t.id`)).map((r) => r.row);
    const everything = async () => ({
      vendors: await whole(sql`vendors`),
      orders: await whole(sql`order_deadlines`),
      quotes: await whole(sql`quotes`),
      payments: await whole(sql`payments`),
      todos: await whole(sql`todos`),
      milestones: await whole(sql`milestones`),
      sections: await whole(sql`sections`),
      proposals: await whole(sql`proposals`, sql`'{by_ai,wording_by_ai,wording_original}'::text[]`),
      approvals: await whole(sql`approvals`),
      versions: await whole(sql`official_versions`),
      notes: await whole(sql`notes`),
      filings: await whole(sql`note_sections`),
      users: await whole(sql`users`),
      log: await whole(sql`activity_log`),
      roles: rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(r) as row from roles r order by r.key`)).map((r) => r.row),
    });
    const before = await everything();
    expect([before.vendors.length, before.orders.length, before.quotes.length, before.payments.length, before.todos.length, before.milestones.length]).toEqual([1, 1, 2, 2, 3, 4]);
    expect([before.sections.length, before.proposals.length, before.approvals.length, before.notes.length, before.log.length]).toEqual([39, 3, 3, 1, 2]);
    const tables = async () =>
      rowsOf<{ name: string }>(await db.execute(sql`select tablename as name from pg_tables where schemaname = 'public' and tablename in ('documents', 'document_links') order by 1`)).map((t) => t.name);
    expect(await tables()).toEqual([]);

    // Now the steps for the documents library.
    await handle.migrate(REAL_FOLDER);

    // Not one existing row changed: no record of any kind, no section, no proposal with its approvals and
    // versions, no note, person or role, and no line was written into the activity log.
    expect(await everything()).toEqual(withLaterPermissions(before));
    // The two new tables are there, empty, and protected like the others.
    expect(await tables()).toEqual(["document_links", "documents"]);
    expect(await db.select().from(schema.documents)).toEqual([]);
    expect(await db.select().from(schema.documentLinks)).toEqual([]);
    const guarded = rowsOf<{ name: string; protected: boolean; deletes: boolean }>(
      await db.execute(sql`
        select c.relname as name, c.relrowsecurity as protected, has_table_privilege('ppf_app', c.oid, 'DELETE') as deletes
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('documents', 'document_links') order by 1`),
    );
    expect(guarded).toEqual([
      { name: "document_links", protected: true, deletes: false },
      { name: "documents", protected: true, deletes: false },
    ]);

    // And people carry on: files are added to the records that were there long before.
    useAsTheAppDatabase(handle);
    const [kaleNow, caseyNow, karenNow] = [await actor(db, "kale@example.com"), await actor(db, "casey@example.com"), await actor(db, "karen@example.com")];
    const today = "2026-11-30";
    expect(await listDocuments(db)).toEqual({ rows: [], more: false });
    expect(await loadLinkedRecords(db, signage, today)).toMatchObject({ todos: [{ title: "File the sign permit" }], quotes: [{ project: "Front sign" }], documents: [] });
    expect((await search(db, await loadTree(db), "sign")).documents).toEqual([]);
    const upload = async (by: Actor, name: string, bytes: Uint8Array, attachTo?: { kind: string; id: string }) => {
      // The two steps of an upload, with the bytes put into the store in between.
      const start = await startUpload(by);
      await testStore().receive(start.key, streamOf(bytes), bytes.length);
      return (await recordDocument(by, { key: start.key, name, attachTo })).id;
    };
    await expect(startUpload(karenNow)).rejects.toThrow("You don't have permission to do that.");
    await expect(recordDocument(karenNow, { key: await storeFile(sampleFile.pdf("sneaky")), name: "Sneaky.pdf" })).rejects.toThrow("You don't have permission to do that.");

    const quoteScan = await upload(kaleNow, "Front sign quote.pdf", sampleFile.pdf("quote"), { kind: "quote", id: frontSign });
    const receipt = await upload(caseyNow, "Deposit receipt.jpg", sampleFile.jpeg("receipt"), { kind: "payment", id: deposit });
    const permit = await upload(kaleNow, "Sign permit.png", sampleFile.png("permit"), { kind: "note", id: note });
    const survey = await upload(kaleNow, "Wage survey.xlsx", sampleFile.zip("survey"), { kind: "proposal", id: approved });
    const refusedPaper = await upload(kaleNow, "June plan.docx", sampleFile.zip("june"), { kind: "proposal", id: declined });
    const draft = await upload(caseyNow, "March plan.txt", sampleFile.text("Hire two people in March."), { kind: "proposal", id: open });
    const loose = await upload(caseyNow, "Shop floor plan.pdf", sampleFile.pdf("floor plan"));
    await expect(upload(kaleNow, "Pots.pdf", sampleFile.pdf("pots"), { kind: "quote", id: oldQuote })).rejects.toThrow("That quote was removed. Restore it first.");

    // A file added on a record starts with that record's business.
    const view = async (id: string) => (await loadDocument(db, id))!;
    expect([(await view(quoteScan)).businessTag, (await view(receipt)).businessTag, (await view(permit)).businessTag, (await view(survey)).businessTag, (await view(draft)).businessTag, (await view(loose)).businessTag]).toEqual([
      "garden_center",
      "garden_center",
      "garden_center",
      null,
      "coffee_shop",
      null,
    ]);
    expect((await view(quoteScan)).records.map((use) => [use.kindWords, use.label])).toEqual([["Quote", "Front sign (Sam, Prairie Sign Works)"]]);
    expect((await view(receipt)).records.map((use) => [use.kindWords, use.label])).toEqual([["Payment", "$2,100.00 to Sam, Prairie Sign Works"]]);
    expect((await view(permit)).records.map((use) => [use.kindWords, use.label])).toEqual([["Note", "Note by Kale, Nov 20, 2026"]]);
    expect((await view(survey)).records.map((use) => [use.kindWords, use.label, use.canTakeOff])).toEqual([["Proposal", "Starting wage", false]]);
    expect((await view(refusedPaper)).records.map((use) => [use.label, use.canTakeOff])).toEqual([["Hire in June", false]]);
    expect((await view(draft)).records.map((use) => [use.label, use.canTakeOff])).toEqual([["Hire in March", true]]);
    expect((await listAttachments(db, "quote", frontSign)).map((file) => [file.document.name, file.addedByName])).toEqual([["Front sign quote.pdf", "Kale"]]);
    expect((await listAttachments(db, "payment", deposit)).map((file) => file.document.name)).toEqual(["Deposit receipt.jpg"]);
    expect((await listAttachments(db, "note", note)).map((file) => file.document.name)).toEqual(["Sign permit.png"]);
    // The proposals decided before the library existed keep their files; the open one can still lose its.
    await expect(takeOffDocument(caseyNow, (await view(survey)).records[0].linkId)).rejects.toThrow(DECIDED_KEEPS_FILES);
    await expect(takeOffDocument(caseyNow, (await view(refusedPaper)).records[0].linkId)).rejects.toThrow(DECIDED_KEEPS_FILES);
    await takeOffDocument(kaleNow, (await view(draft)).records[0].linkId);
    expect(await listAttachments(db, "proposal", open)).toEqual([]);

    // Linked to sections that were there before; the library, a section's page and search show them.
    await linkDocumentToSection(kaleNow, loose, signage);
    await linkDocumentToSection(caseyNow, quoteScan, signage);
    await expect(linkDocumentToSection(karenNow, receipt, signage)).rejects.toThrow("You don't have permission to do that.");
    expect((await listDocuments(db)).rows.map((document) => document.name)).toEqual([
      "Deposit receipt.jpg",
      "Front sign quote.pdf",
      "June plan.docx",
      "March plan.txt",
      "Shop floor plan.pdf",
      "Sign permit.png",
      "Wage survey.xlsx",
    ]);
    expect((await listDocuments(db, { sectionId: signage })).rows.map((document) => document.name)).toEqual(["Front sign quote.pdf", "Shop floor plan.pdf"]);
    expect((await listDocuments(db, { business: "coffee_shop" })).rows.map((document) => document.name)).toEqual(["March plan.txt"]);
    expect((await loadLinkedRecords(db, signage, today))!.documents.map((document) => document.name)).toEqual(["Front sign quote.pdf", "Shop floor plan.pdf"]);
    const found = await search(db, await loadTree(db), "sign");
    expect(found.documents.map((hit) => hit.name).sort()).toEqual(["Front sign quote.pdf", "Sign permit.png"]);
    expect(found.quotes.map((hit) => hit.project)).toEqual(["Front sign"]);
    expect(found.todos.map((hit) => hit.title)).toEqual(["File the sign permit", "Measure the sign post"]);
    // Removing a document hides it where it was attached; the old records are as they were.
    await removeDocument(caseyNow, quoteScan);
    expect(await listAttachments(db, "quote", frontSign)).toEqual([]);
    expect((await loadLinkedRecords(db, signage, today))!.documents.map((document) => document.name)).toEqual(["Shop floor plan.pdf"]);
    const after = await everything();
    for (const kind of ["vendors", "orders", "quotes", "payments", "todos", "milestones", "sections", "proposals", "approvals", "versions", "notes", "filings", "users", "roles"] as const) {
      expect(after[kind], kind).toEqual(withLaterPermissions(before)[kind]);
    }
  });
});

describe("a database with Phase 4 as first built that gets the step from its review", () => {
  it("keeps every record exactly as it was, removed ones with who removed them and when, and from then on a removal is never re-written", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_RECORDS_SLICE_4_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    const casey = await person("Casey", "casey@example.com", "owner");

    // One record of every kind that is in use, and one of every kind that was removed (by Kale, two days ago).
    const REMOVED = sql`now() - interval '2 days'`;
    const signs = (
      await one<{ id: string }>(sql`
        insert into vendors (company, created_by, updated_by, created_at, updated_at)
        values ('Prairie Sign Works', ${kale}, ${kale}, now() - interval '9 days', now() - interval '9 days') returning id`)
    ).id;
    const oldVendor = (
      await one<{ id: string }>(sql`
        insert into vendors (company, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Northside Electric', ${casey}, ${kale}, now() - interval '9 days', ${REMOVED}, ${REMOVED}, ${kale}) returning id`)
    ).id;
    const posts = (
      await one<{ id: string }>(sql`
        insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
        values (${signs}, 'Sign posts', '2026-12-03', 'submitted', now() - interval '3 days', ${casey}, ${kale}, ${casey}, now() - interval '7 days', now() - interval '3 days') returning id`)
    ).id;
    const oldOrder = (
      await one<{ id: string }>(sql`
        insert into order_deadlines (vendor_id, what, due_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values (${signs}, 'Banner', '2026-12-05', 'not_started', now() - interval '7 days', ${kale}, ${kale}, ${kale}, now() - interval '7 days', ${REMOVED}, ${REMOVED}, ${kale}) returning id`)
    ).id;
    const frontSign = (
      await one<{ id: string }>(sql`
        insert into quotes (project, vendor_id, amount_cents, status, status_at, status_by, business_tag, created_by, updated_by, created_at, updated_at)
        values ('Front sign', ${signs}, 420050, 'approved', now() - interval '3 days', ${casey}, 'garden_center', ${kale}, ${casey}, now() - interval '6 days', now() - interval '3 days') returning id`)
    ).id;
    const oldQuote = (
      await one<{ id: string }>(sql`
        insert into quotes (project, vendor_id, status, status_at, status_by, business_tag, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Patio pots', ${signs}, 'received', now() - interval '4 days', ${casey}, 'both', ${casey}, ${kale}, now() - interval '4 days', ${REMOVED}, ${REMOVED}, ${kale}) returning id`)
    ).id;
    const deposit = (
      await one<{ id: string }>(sql`
        insert into payments (paid_on, vendor_id, amount_cents, method, business_tag, quote_id, created_by, updated_by, created_at, updated_at)
        values ('2026-11-28', ${signs}, 210000, 'check', 'garden_center', ${frontSign}, ${casey}, ${casey}, now() - interval '3 days', now() - interval '3 days') returning id`)
    ).id;
    const oldPayment = (
      await one<{ id: string }>(sql`
        insert into payments (paid_on, paid_to, amount_cents, method, business_tag, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('2026-11-29', 'County permit office', 8550, 'card', 'both', ${casey}, ${kale}, now() - interval '3 days', ${REMOVED}, ${REMOVED}, ${kale}) returning id`)
    ).id;
    await db.execute(sql`
      insert into todos (title, status, status_at, status_by, created_by, updated_by, created_at, updated_at)
      values ('File the sign permit', 'in_progress', now() - interval '3 days', ${casey}, ${kale}, ${casey}, now() - interval '5 days', now() - interval '3 days')`);
    const oldTodo = (
      await one<{ id: string }>(sql`
        insert into todos (title, status, status_at, status_by, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Neon sign idea', 'open', now() - interval '5 days', ${casey}, ${casey}, ${kale}, now() - interval '5 days', ${REMOVED}, ${REMOVED}, ${kale}) returning id`)
    ).id;
    await db.execute(sql`insert into milestones (name, tied_quote_id, created_by, updated_by, created_at, updated_at) values ('Front sign up', ${frontSign}, ${kale}, ${kale}, now() - interval '3 days', now() - interval '3 days')`);
    const oldMilestone = (
      await one<{ id: string }>(sql`
        insert into milestones (name, target_date, status, status_at, status_by, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Soft opening', '2027-02-20', 'not_started', now() - interval '5 days', ${casey}, ${casey}, ${kale}, now() - interval '5 days', ${REMOVED}, ${REMOVED}, ${kale}) returning id`)
    ).id;
    const scan = (
      await one<{ id: string }>(sql`
        insert into documents (name, kind, size_bytes, storage_key, created_by, updated_by, created_at, updated_at)
        values ('Front sign quote.pdf', 'pdf', 1200, '0123456789abcdef0123456789abcdef', ${kale}, ${kale}, now() - interval '4 days', now() - interval '4 days') returning id`)
    ).id;
    await db.execute(sql`insert into document_links (document_id, quote_id, created_by, created_at) values (${scan}, ${frontSign}, ${kale}, now() - interval '4 days')`);
    const oldDocument = (
      await one<{ id: string }>(sql`
        insert into documents (name, kind, size_bytes, storage_key, created_by, updated_by, created_at, updated_at, removed_at, removed_by)
        values ('Blurry photo.jpg', 'jpeg', 900, 'fedcba9876543210fedcba9876543210', ${casey}, ${kale}, now() - interval '4 days', ${REMOVED}, ${REMOVED}, ${kale}) returning id`)
    ).id;
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${kale}, 'payment.removed', 'payment', ${oldPayment}, 'Removed the payment of $85.50 to County permit office')`);

    // (Left out: the marks the Phase 5 steps add to notes and proposals, each false on every row that was there.)
    const whole = async (table: ReturnType<typeof sql>, newer = sql`'{sorted_by_ai,wording_by_ai}'::text[]`) =>
      rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) - ${newer} as row from ${table} t order by t.id`)).map((r) => r.row);
    const everything = async () => ({
      vendors: await whole(sql`vendors`),
      orders: await whole(sql`order_deadlines`),
      quotes: await whole(sql`quotes`),
      payments: await whole(sql`payments`),
      todos: await whole(sql`todos`),
      milestones: await whole(sql`milestones`),
      documents: await whole(sql`documents`),
      links: await whole(sql`document_links`),
      users: await whole(sql`users`),
      log: await whole(sql`activity_log`),
    });
    const before = await everything();
    expect(Object.values(before).map((rows) => rows.length)).toEqual([2, 2, 2, 2, 2, 2, 2, 1, 2, 1]);
    const removedOnes = [
      ["vendors", oldVendor],
      ["order_deadlines", oldOrder],
      ["quotes", oldQuote],
      ["payments", oldPayment],
      ["todos", oldTodo],
      ["milestones", oldMilestone],
      ["documents", oldDocument],
    ] as const;
    /** As the app's limited role, in that person's name: put a new time and that person's name on a removal. */
    const restamp = (table: string, id: string, by: string) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.user_id', ${by}, true)`);
        await tx.execute(sql`set local role ppf_app`);
        return rowsOf<{ id: string }>(await tx.execute(sql`update ${sql.identifier(table)} set removed_at = now(), removed_by = ${by} where id = ${id} returning id`));
      });
    // Before the step, the database took that from a second Owner: tried on one record, and put back by hand.
    const [paymentBefore] = rowsOf<{ at: string }>(await db.execute(sql`select removed_at::text as at from payments where id = ${oldPayment}`));
    expect(await restamp("payments", oldPayment, casey)).toHaveLength(1);
    expect(await one<{ by: string }>(sql`select removed_by as by from payments where id = ${oldPayment}`)).toEqual({ by: casey });
    await db.execute(sql`update payments set removed_at = ${paymentBefore.at}::timestamptz, removed_by = ${kale}, updated_at = ${paymentBefore.at}::timestamptz, updated_by = ${kale} where id = ${oldPayment}`);
    expect(await everything()).toEqual(before);

    // Now the step from the review.
    await handle.migrate(REAL_FOLDER);

    // Not one row changed, and no line was written into the activity log.
    expect(await everything()).toEqual(before);
    // A record removed before the step keeps who removed it and when: the other Owner cannot put their name on it.
    for (const [table, id] of removedOnes) {
      const refused = await restamp(table, id, casey).then(
        () => "accepted",
        (error: unknown) => sqlErrorText(error),
      );
      expect(refused, table).toMatch(/that is removed keeps when it was removed/);
    }
    expect(await everything()).toEqual(before);

    // And people carry on: what was removed is restored, what is in use is removed, each in the name of whoever pressed.
    useAsTheAppDatabase(handle);
    const actor = async (email: string): Promise<Actor> => {
      const [row] = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          roleKey: schema.users.roleKey,
          roleName: schema.roles.name,
          permissions: schema.roles.permissions,
        })
        .from(schema.users)
        .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
        .where(eq(schema.users.email, email));
      return row;
    };
    const [kaleNow, caseyNow] = [await actor("kale@example.com"), await actor("casey@example.com")];
    await restorePayment(caseyNow, oldPayment);
    await restoreQuote(caseyNow, oldQuote);
    await restoreOrder(caseyNow, oldOrder);
    expect((await listPayments(db)).rows).toHaveLength(2);
    expect((await listQuotes(db)).rows.map((quote) => quote.project).sort()).toEqual(["Front sign", "Patio pots"]);
    await removePayment(caseyNow, deposit);
    await removePayment(kaleNow, deposit);
    expect(await one<{ by: string }>(sql`select removed_by as by from payments where id = ${deposit}`)).toEqual({ by: casey });
    await removeQuote(kaleNow, oldQuote);
    expect(await one<{ by: string }>(sql`select removed_by as by from quotes where id = ${oldQuote}`)).toEqual({ by: kale });
    await removeVendor(caseyNow, signs);
    expect((await listRemovedVendors(db)).map((vendor) => vendor.company).sort()).toEqual(["Northside Electric", "Prairie Sign Works"]);
    await removeDocument(caseyNow, scan);
    expect(await one<{ by: string }>(sql`select removed_by as by from documents where id = ${scan}`)).toEqual({ by: casey });
    // What nobody pressed is as it was.
    expect(await one<{ by: string; status: string }>(sql`select status_by as by, status::text as status from order_deadlines where id = ${posts}`)).toEqual({ by: casey, status: "submitted" });
  });
});

/** The last database step before Phase 5 (AI). */
const LAST_STEP_BEFORE_AI = "0020_records_removed_once_security";

describe("a database from before the AI features that gets the steps of Phase 5", () => {
  it("keeps every record exactly as it was, marks nothing as the AI's, starts with AI off, and people carry on", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_STEP_BEFORE_AI));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    const casey = await person("Casey", "casey@example.com", "owner");
    const top = (await one<{ id: string }>(sql`insert into sections (title, position) values ('People', 1) returning id`)).id;
    const wages = (await one<{ id: string }>(sql`insert into sections (title, position, parent_id) values ('Wages', 1, ${top}) returning id`)).id;
    const hiring = (await one<{ id: string }>(sql`insert into sections (title, position, parent_id) values ('Hiring', 2, ${top}) returning id`)).id;

    // Notes: one sorted by hand and filed, one edited by its author, one still unsorted.
    await db.execute(sql`insert into daily_logs (log_date, created_by) values ('2026-11-20', ${kale})`);
    const note = async (text: string, by: string) =>
      (
        await one<{ id: string }>(sql`
          insert into notes (body, body_text, log_date, created_by, updated_by, created_at)
          values (${doc(text)}::jsonb, ${text}, '2026-11-20', ${by}, ${by}, '2026-11-20T18:00:00Z') returning id`)
      ).id;
    const filed = await note("Seasonal wages go up in spring", kale);
    await db.execute(sql`insert into note_sections (note_id, section_id, created_by) values (${filed}, ${wages}, ${casey})`);
    await db.execute(sql`update notes set sorted_at = now() - interval '1 day', sorted_by = ${casey}, business_tag = 'both' where id = ${filed}`);
    const edited = await note("Hirng starts in March", casey);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${casey}, true)`);
      await tx.execute(sql`update notes set body = ${doc("Hiring starts in March")}::jsonb, body_text = 'Hiring starts in March' where id = ${edited}`);
    });
    const waiting = await note("Wages for the weekend crew", kale);
    // A proposal, a to-do from a note, and a line in the log.
    await db.execute(sql`
      insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, created_at)
      values ('decision', 'Hire in March', ${hiring}, ${doc("We hire in March.")}::jsonb, 'We hire in March.', ${casey}, now() - interval '1 day')`);
    await db.execute(sql`
      insert into todos (title, status, status_at, status_by, source_note_id, section_id, created_by, updated_by, created_at, updated_at)
      values ('Post the hiring ad', 'open', now() - interval '2 days', ${kale}, ${edited}, ${hiring}, ${kale}, ${kale}, now() - interval '2 days', now() - interval '2 days')`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, entity_id, summary) values (${kale}, 'note.added', 'note', ${waiting}, 'Added a note')`);

    const newer = sql`'{sorted_by_ai,wording_by_ai,by_ai,wording_original}'::text[]`;
    const whole = async (table: ReturnType<typeof sql>, without = sql`'{}'::text[]`) =>
      rowsOf<{ row: Record<string, unknown> }>(await db.execute(sql`select to_jsonb(t) - ${without} as row from ${table} t order by t.id`)).map((r) => r.row);
    const everything = async (without = sql`'{}'::text[]`) => ({
      notes: await whole(sql`notes`, without),
      revisions: await whole(sql`note_revisions`),
      filings: await whole(sql`note_sections`),
      proposals: await whole(sql`proposals`, without),
      todos: await whole(sql`todos`),
      sections: await whole(sql`sections`),
      users: await whole(sql`users`),
      log: await whole(sql`activity_log`),
      settings: rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(s) as row from settings s order by s.key`)).map((r) => r.row),
    });
    const before = await everything();
    expect(Object.values(before).map((rows) => rows.length)).toEqual([3, 1, 1, 1, 1, 3, 2, 1, 0]);

    // Now the steps of Phase 5.
    await handle.migrate(REAL_FOLDER);

    // Not one row changed; the only difference is the new marks, and every one of them says "not the AI".
    expect(await everything(newer)).toEqual(before);
    const after = await everything();
    expect(after.notes.map((row) => [row.sorted_by_ai, row.wording_by_ai])).toEqual([[false, false], [false, false], [false, false]]);
    expect(after.proposals.map((row) => [row.by_ai, row.wording_by_ai])).toEqual([[false, false]]);
    expect(after.filings.map((row) => row.by_ai)).toEqual([false]);
    expect(after.todos.map((row) => row.by_ai)).toEqual([false]);
    expect(await whole(sql`ai_actions`)).toEqual([]);
    // AI is off until an Owner turns it on, and no setting was written for anyone.
    expect(await loadSettings(db)).toMatchObject({ aiOn: false, aiSortAuto: true });

    // And people carry on: with AI off nothing happens to the note that was waiting.
    useAsTheAppDatabase(handle);
    const actor = async (email: string): Promise<Actor> => {
      const [row] = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          roleKey: schema.users.roleKey,
          roleName: schema.roles.name,
          permissions: schema.roles.permissions,
        })
        .from(schema.users)
        .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
        .where(eq(schema.users.email, email));
      return row;
    };
    const [kaleNow, caseyNow] = [await actor("kale@example.com"), await actor("casey@example.com")];
    const ai = new FakeAi();
    expect(await sortNoteWithAi(kaleNow, waiting, { ai })).toEqual({ outcome: "off" });
    expect((await everything(newer)).notes).toEqual(before.notes);

    // An Owner turns it on: the old note is filed by the AI, its words as they were, and Undo puts it back.
    await saveAiSettings(caseyNow, { aiOn: true, aiSortAuto: true });
    expect(await sortNoteWithAi(kaleNow, waiting, { ai })).toEqual({ outcome: "sorted" });
    expect(await one(sql`select body_text, sorted_by_ai, sorted_by, edited_at from notes where id = ${waiting}`)).toEqual({
      body_text: "Wages for the weekend crew",
      sorted_by_ai: true,
      sorted_by: kale,
      edited_at: null,
    });
    const [action] = (await aiActionsForNotes(db, [waiting])).get(waiting)!;
    expect(action.summary).toBe("Filed under 1.1 Wages");
    expect(await undoAiAction(caseyNow, action.id)).toEqual({ done: true, words: "Undone." });
    expect(await one(sql`select body_text, sorted_at, sorted_by_ai from notes where id = ${waiting}`)).toEqual({
      body_text: "Wages for the weekend crew",
      sorted_at: null,
      sorted_by_ai: false,
    });
    // The notes people sorted and edited before are untouched by all of it.
    const others = (rows: Record<string, unknown>[]) => rows.filter((row) => row.id !== waiting);
    expect(others((await everything(newer)).notes)).toEqual(others(before.notes));
    expect((await everything()).filings.filter((row) => row.note_id === filed)).toEqual(after.filings);
  });
});

/** The last database step of Phase 5 as it was first built, before its review. */
const LAST_AI_STEP = "0022_ai_security";

describe("a database with the AI features that gets the step for the words from before the AI's wording", () => {
  it("keeps every proposal exactly as it was, with no original, and a suggestion taken afterwards keeps one", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_AI_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, 'owner', now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com");
    const casey = await person("Casey", "casey@example.com");
    const top = (await one<{ id: string }>(sql`insert into sections (title, position) values ('People', 1) returning id`)).id;
    const wages = (await one<{ id: string }>(sql`insert into sections (title, position, parent_id) values ('Wages', 1, ${top}) returning id`)).id;
    const proposal = async (title: string, text: string, by: string, more = sql``, values = sql``) =>
      (
        await one<{ id: string }>(sql`
          insert into proposals (type, title, section_id, proposed_official, proposed_official_text, proposed_by, created_at${more})
          values ('decision', ${title}, ${wages}, ${doc(text)}::jsonb, ${text}, ${by}, now() - interval '1 day'${values}) returning id`)
      ).id;
    // Open and plain; open with a suggestion already taken; made by the AI; and one that was declined.
    const plain = await proposal("Start at 15", "we start at 15", kale);
    const marked = await proposal("Raise in spring", "Wages rise in spring.", casey, sql`, wording_by_ai`, sql`, true`);
    await proposal("Weekend pay", "Weekends pay more.", kale, sql`, by_ai`, sql`, true`);
    const declined = await proposal(
      "Start at 14",
      "We start at 14.",
      casey,
      sql`, wording_by_ai, status, decided_at, decided_by, decline_reason`,
      sql`, true, 'declined', now() - interval '1 hour', ${kale}, 'Too low'`,
    );
    for (const [id, by] of [[plain, kale], [marked, casey]]) {
      await db.execute(sql`insert into approvals (proposal_id, user_id, revision) values (${id}, ${by}, 1)`);
    }

    const whole = async (without = sql`'{}'::text[]`) =>
      rowsOf<{ row: Record<string, unknown> }>(await db.execute(sql`select to_jsonb(p) - ${without} as row from proposals p order by p.id`)).map((r) => r.row);
    const before = await whole();
    expect(before).toHaveLength(4);

    await handle.migrate(REAL_FOLDER);

    // Not one proposal changed, and none has an original: nothing was kept before this step.
    expect(await whole(sql`'{wording_original}'::text[]`)).toEqual(before);
    expect((await whole()).map((row) => row.wording_original)).toEqual([null, null, null, null]);

    useAsTheAppDatabase(handle);
    const actor = async (email: string): Promise<Actor> => {
      const [row] = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          roleKey: schema.users.roleKey,
          roleName: schema.roles.name,
          permissions: schema.roles.permissions,
        })
        .from(schema.users)
        .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
        .where(eq(schema.users.email, email));
      return row;
    };
    const [kaleNow, caseyNow] = [await actor("kale@example.com"), await actor("casey@example.com")];
    const words = (text: string) => JSON.parse(doc(text)) as Record<string, unknown>;
    const save = (as: Actor, id: string, title: string, text: string, original: string) =>
      editProposal(as, id, { kind: "decision", sectionId: wages, title, businessTag: "", proposedOfficial: words(text), aiAssisted: true, wordingOriginal: words(original) });
    // The plain one takes a suggestion now: marked, with its proposer's own words to view.
    await save(kaleNow, plain, "Start at 15", "Starting pay is $15 an hour.", "we start at 15");
    expect(await loadProposal(db, plain)).toMatchObject({ wordingByAi: true, wordingOriginal: words("we start at 15"), revision: 2 });
    // The one marked before the step changes like any other, and stays without an original.
    await save(caseyNow, marked, "Raise in spring", "Wages rise each spring.", "wages go up");
    expect(await loadProposal(db, marked)).toMatchObject({ wordingByAi: true, wordingOriginal: null, revision: 2 });
    // The declined one is as it was.
    expect((await whole(sql`'{wording_original}'::text[]`)).find((row) => row.id === declined)).toEqual(before.find((row) => row.id === declined));
  });
});

/** The last database step of Phase 5 (the AI features, after their review). */
const LAST_PHASE_5_STEP = "0024_ai_wording_original_security";

describe("a database as Phase 5 left it that gets the steps for exports and saved handbooks", () => {
  it("keeps every row of every table exactly as it was, gives Owners the handbook permission once, and people carry on", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_PHASE_5_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    await person("Casey", "casey@example.com", "owner");
    await person("Karen", "karen@example.com", "advisor");
    const top = (await one<{ id: string }>(sql`insert into sections (title, position) values ('People', 1) returning id`)).id;
    const wages = (await one<{ id: string }>(sql`insert into sections (title, position, parent_id) values ('Wages', 1, ${top}) returning id`)).id;
    const hiring = (await one<{ id: string }>(sql`insert into sections (title, position, parent_id) values ('Hiring', 2, ${top}) returning id`)).id;
    await db.execute(sql`insert into settings (key, value, updated_by) values ('stale_days', '45'::jsonb, ${kale}), ('ai_on', 'true'::jsonb, ${kale})`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, summary) values (${kale}, 'made.up', 'section', 'A made-up line from before')`);

    const tables = async () =>
      rowsOf<{ name: string }>(await db.execute(sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`)).map((t) => t.name);
    const everything = async (names: string[]) => {
      const all: Record<string, unknown[]> = {};
      for (const name of names) {
        all[name] = rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(name)} t order by to_jsonb(t)::text`)).map((r) => r.row);
      }
      return all;
    };
    const oldTables = await tables();
    expect(oldTables).not.toContain("handbook_configs");
    const before = await everything(oldTables);
    expect(before.users).toHaveLength(3);
    const ownerBefore = (before.roles as { key: string; permissions: string[] }[]).find((role) => role.key === "owner")!.permissions;
    expect(ownerBefore).not.toContain("handbook");

    await handle.migrate(REAL_FOLDER);

    // One new table, empty and protected; every row from before as it was, apart from the Owners' one new permission.
    // (The other three are from the steps after these, 0027 and 0028: emails and backups.)
    expect((await tables()).filter((name) => !oldTables.includes(name))).toEqual(["backup_runs", "handbook_configs", "notices_sent", "notification_choices"]);
    expect(await db.select().from(schema.handbookConfigs)).toEqual([]);
    expect(await one<{ protected: boolean }>(sql`select relrowsecurity as protected from pg_class where relname = 'handbook_configs'`)).toEqual({ protected: true });
    expect(await everything(oldTables)).toEqual(withLaterPermissions(before as typeof before & { roles: unknown[] }));
    const permissions = async (key: string) => (await one<{ permissions: string[] }>(sql`select permissions from roles where key = ${key}`)).permissions;
    expect(await permissions("owner")).toEqual([...ownerBefore, "handbook"]);
    expect(await permissions("advisor")).not.toContain("handbook");
    // The settings from before are read as before, and the two new ones start at their defaults.
    expect(await loadSettings(db)).toMatchObject({ staleDays: 45, aiOn: true, exportFileType: "word", exportLogoDocumentId: null });

    // Applying the steps again (as every deploy does) adds the permission no second time.
    await handle.migrate(REAL_FOLDER);
    expect((await permissions("owner")).filter((permission) => permission === "handbook")).toHaveLength(1);

    useAsTheAppDatabase(handle);
    const actor = async (email: string): Promise<Actor> => {
      const [row] = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          roleKey: schema.users.roleKey,
          roleName: schema.roles.name,
          permissions: schema.roles.permissions,
        })
        .from(schema.users)
        .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
        .where(eq(schema.users.email, email));
      return row;
    };
    const [kaleNow, caseyNow, karenNow] = [await actor("kale@example.com"), await actor("casey@example.com"), await actor("karen@example.com")];
    const words = (text: string) => JSON.parse(doc(text)) as Parameters<typeof saveOfficial>[2];
    await saveOfficial(kaleNow, wages, words("Marker CARRIED-WAGES"));
    await saveOfficial(caseyNow, hiring, words("Marker CARRIED-HIRING"));
    const { id } = await addHandbook(caseyNow, { title: "Made-up carried handbook", sectionIds: [hiring, wages] });
    expect((await loadHandbook(db, id))?.parts.map((part) => part.title)).toEqual(["Hiring", "Wages"]);
    await expect(addHandbook(karenNow, { title: "Made-up", sectionIds: [wages] })).rejects.toThrow("You don't have permission to do that.");
    expect((await exportHandbook(kaleNow, id, "word")).fileName).toBe("Made-up-carried-handbook.docx");
    expect((await exportSections(karenNow, { sectionIds: [wages], format: "pdf" })).fileName).toBe("1.1-Wages.pdf");
  });
});

/** The last database step of Phase 6's first part (exports and saved handbooks). */
const LAST_EXPORT_STEP = "0026_export_security";

describe("a database with saved handbooks that gets the steps for emails and backups", () => {
  it("keeps every row of every table exactly as it was, adds the three tables empty and protected, and people carry on", async () => {
    const handle = await emptyDatabase();
    cleanups.push(handle.close);
    const { db } = handle;
    await handle.migrate(await oldStepsFolder(LAST_EXPORT_STEP));
    const one = async <T>(query: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(query))[0];
    const person = async (name: string, email: string, role: string) =>
      (await one<{ id: string }>(sql`insert into users (name, email, role_key, last_active_at) values (${name}, ${email}, ${role}, now()) returning id`)).id;
    const kale = await person("Kale", "kale@example.com", "owner");
    await person("Casey", "casey@example.com", "owner");
    await person("Karen", "karen@example.com", "advisor");
    const top = (await one<{ id: string }>(sql`insert into sections (title, position) values ('People', 1) returning id`)).id;
    const wages = (await one<{ id: string }>(sql`insert into sections (title, position, parent_id) values ('Wages', 1, ${top}) returning id`)).id;
    await db.execute(sql`insert into handbook_configs (title, section_ids, created_by) values ('Made-up handbook from before', array[${wages}]::uuid[], ${kale})`);
    await db.execute(sql`insert into todos (title, assigned_to, created_by, updated_by) values ('Made-up to-do from before', ${kale}, ${kale}, ${kale})`);
    await db.execute(sql`insert into activity_log (user_id, action, entity_type, summary) values (${kale}, 'made.up', 'section', 'A made-up line from before')`);

    const tables = async () =>
      rowsOf<{ name: string }>(await db.execute(sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`)).map((t) => t.name);
    const everything = async (names: string[]) => {
      const all: Record<string, unknown[]> = {};
      for (const name of names) {
        all[name] = rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(name)} t order by to_jsonb(t)::text`)).map((r) => r.row);
      }
      return all;
    };
    const oldTables = await tables();
    const before = await everything(oldTables);
    expect(before.handbook_configs).toHaveLength(1);
    expect(before.todos).toHaveLength(1);

    await handle.migrate(REAL_FOLDER);

    const added = ["backup_runs", "notices_sent", "notification_choices"];
    expect((await tables()).filter((name) => !oldTables.includes(name))).toEqual(added);
    expect(await everything(added)).toEqual({ backup_runs: [], notices_sent: [], notification_choices: [] });
    for (const name of added) {
      expect(await one<{ protected: boolean }>(sql`select relrowsecurity as protected from pg_class where relname = ${name}`), name).toEqual({ protected: true });
    }
    // Nothing from before was touched: no permission is added by these steps either.
    expect(await everything(oldTables)).toEqual(before);
    await handle.migrate(REAL_FOLDER);
    expect(await everything(oldTables)).toEqual(before);

    useAsTheAppDatabase(handle);
    const actor = async (email: string): Promise<Actor> => {
      const [row] = await db
        .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, roleKey: schema.users.roleKey, roleName: schema.roles.name, permissions: schema.roles.permissions })
        .from(schema.users)
        .innerJoin(schema.roles, eq(schema.roles.key, schema.users.roleKey))
        .where(eq(schema.users.email, email));
      return row;
    };
    const [kaleNow, caseyNow, karenNow] = [await actor("kale@example.com"), await actor("casey@example.com"), await actor("karen@example.com")];
    // Everyone starts at the usual choices, and can change their own.
    expect((await loadNoticeChoices(db, caseyNow)).map((choice) => choice.on)).toEqual([true, true, true, true]);
    expect((await loadNoticeChoices(db, karenNow)).map((choice) => choice.on)).toEqual([false]);
    expect(await saveNoticeChoices(karenNow, { digest: true })).toEqual({ changed: true });

    // The to-do from before is old news: nobody is emailed about it. One given now is.
    const sent: string[] = [];
    const send = async (email: { to: string; subject: string }) => void sent.push(`${email.to}: ${email.subject}`);
    await sendDueNotices({ send, baseUrl: "https://manual.example.com" });
    expect(sent).toEqual([]);
    await addTodo(kaleNow, { title: "Made-up to-do after the steps", assignedTo: caseyNow.id });
    await sendDueNotices({ send, baseUrl: "https://manual.example.com" });
    expect(sent).toEqual(["casey@example.com: To-do for you: Made-up to-do after the steps"]);

    // A backup of the carried-over database is made and recorded.
    const folder = await mkdtemp(path.join(os.tmpdir(), "ppf-carried-backups-"));
    cleanups.push(() => rm(folder, { recursive: true, force: true }));
    expect(await runDailyBackup({ store: new LocalBackupStore(folder) })).toBe("made");
    expect((await loadBackupStatus(db)).last).toMatchObject({ status: "ok", missingFiles: 0 });
  });
});

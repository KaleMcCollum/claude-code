/**
 * Test-only starting data for e2e/phase6.cjs. scripts/run-e2e.sh runs this
 * on the brand-new test database before the app starts. Everything in it
 * is made up.
 *
 * It makes, through the same rules the app uses:
 *  - Karen, an Advisor (no email is sent for it: the `send` here does nothing);
 *  - official text for 2 People, 2.1 Wages (with a table and a picture
 *    inside the text), 2.2 Benefits and 3.1 Store Hours;
 *  - discussion on 2.1 Wages: a note filed there, a comment on it by
 *    Karen, and Karen's endorsement of the official text.
 * The browser test exports section 2 and checks which of these words are
 * in the file and which are not.
 */
import { eq } from "drizzle-orm";
import { asSystem, closeDb } from "../src/db/client";
import { roles, users } from "../src/db/schema";
import { recordDocument } from "../src/lib/documents";
import { LocalFileStore, newStorageKey } from "../src/lib/files";
import { addComment, addNote, sortNote } from "../src/lib/notes";
import { loadOfficial, saveOfficial } from "../src/lib/official";
import type { Actor } from "../src/lib/permissions";
import { endorseProposal } from "../src/lib/proposals";
import type { RichDoc, RichNode } from "../src/lib/richtext";
import { flattenTree, loadTree } from "../src/lib/sections";
import { addUser } from "../src/lib/users";
import { seedFiles } from "./sample-files.cjs";

const p = (text: string): RichNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: RichNode[]): RichDoc => ({ type: "doc", content });
const cell = (type: "tableHeader" | "tableCell", text: string): RichNode => ({ type, attrs: { colspan: 1, rowspan: 1 }, content: [p(text)] });

async function actorFor(email: string): Promise<Actor> {
  const [row] = await asSystem((db) =>
    db
      .select({ id: users.id, name: users.name, email: users.email, roleKey: users.roleKey, roleName: roles.name, permissions: roles.permissions })
      .from(users)
      .innerJoin(roles, eq(roles.key, users.roleKey))
      .where(eq(users.email, email)),
  );
  if (!row) throw new Error(`The test database has no user ${email} (check SEED_OWNERS).`);
  return row;
}

async function main() {
  const kale = await actorFor("kale@example.com");
  const casey = await actorFor("casey@example.com");
  await addUser(kale, { name: "Karen", email: "karen@example.com", roleKey: "advisor" }, { baseUrl: "http://localhost", send: async () => {} });
  const karen = await actorFor("karen@example.com");

  const tree = await asSystem((db) => loadTree(db));
  const sectionId = (number: string) => {
    const node = flattenTree(tree).find((candidate) => candidate.number === number);
    if (!node) throw new Error(`The test database has no section ${number}.`);
    return node.id;
  };
  const wages = sectionId("2.1");

  // A picture in the library, put inside the official text of 2.1 Wages.
  const filesDir = process.env.FILES_DIR;
  if (!filesDir) throw new Error("FILES_DIR is not set (scripts/run-e2e.sh sets it).");
  const store = new LocalFileStore(filesDir);
  const bytes: Uint8Array = seedFiles.frontCounter();
  const key = newStorageKey();
  await store.startUpload(key, bytes.length);
  await store.receive(key, new Blob([new Uint8Array(bytes)]).stream(), bytes.length);
  const chart = await recordDocument(kale, { key, name: "Made-up pay chart.png" });

  await saveOfficial(kale, sectionId("2"), doc(p("P6-OFFICIAL-PEOPLE Everyone named in this test is made up.")));
  await saveOfficial(
    casey,
    wages,
    doc(
      p("P6-OFFICIAL-WAGES The made-up starting rate is posted by the time clock."),
      {
        type: "table",
        content: [
          { type: "tableRow", content: [cell("tableHeader", "P6-HEAD Made-up role"), cell("tableHeader", "Made-up rate")] },
          { type: "tableRow", content: [cell("tableCell", "P6-CELL Register helper"), cell("tableCell", "Posted rate")] },
        ],
      },
      { type: "picture", attrs: { documentId: chart.id } },
      p("P6-AFTER-PICTURE Ask at the office for the full chart."),
    ),
  );
  await saveOfficial(kale, sectionId("2.2"), doc(p("P6-OFFICIAL-BENEFITS A made-up store discount starts after 30 days.")));
  await saveOfficial(kale, sectionId("3.1"), doc(p("P6-OTHER-SECTION Made-up hours: open when the gate is open.")));
  // A character the fonts of a PDF made here cannot draw (Word keeps it).
  await saveOfficial(kale, sectionId("3.4"), doc(p("P6-CANNOT-DRAW A made-up sign reads \u6F22.")));

  // Discussion on 2.1 Wages.
  const note = await addNote(kale, { body: doc(p("P6-NOTE-DISCUSSION Should the posted rate change in spring?")) });
  await sortNote(kale, note.id, tree, { sectionIds: [wages], businessTag: "both", sorted: true });
  await addComment(karen, note.id, doc(p("P6-COMMENT-DISCUSSION Ask again in March.")));
  const official = await asSystem((db) => loadOfficial(db, wages));
  if (!official) throw new Error("2.1 Wages has no official text.");
  await endorseProposal(karen, official.proposalId, { revision: 1 });

  await closeDb();
  console.log("Made Karen, official text for 2, 2.1, 2.2, 3.1 and 3.4, and discussion on 2.1.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

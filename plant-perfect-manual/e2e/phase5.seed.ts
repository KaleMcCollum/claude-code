/**
 * Test-only starting data for e2e/phase5.cjs. scripts/run-e2e.sh runs this
 * on the brand-new test database before the app starts. Everything in it
 * is made up.
 *
 * It saves one official text, for 3.4 Scheduling, 30 days ago, through the
 * same rule the app uses for "Edit official" (saveOfficial) with a `now` in
 * the past: the browser test presses "Draft with AI" on that section and
 * checks that this text is still the official one afterwards. (How a text
 * is saved in the past, and why the switch for it is taken out again, is
 * explained in e2e/phase3.seed.ts.)
 */
import { eq } from "drizzle-orm";
import { asSystem, closeDb } from "../src/db/client";
import { roles, systemFlags, users } from "../src/db/schema";
import { saveOfficial } from "../src/lib/official";
import type { Actor } from "../src/lib/permissions";
import type { RichDoc } from "../src/lib/richtext";
import { flattenTree, loadTree } from "../src/lib/sections";

const DAY_MS = 24 * 60 * 60 * 1000;

const doc = (...paragraphs: string[]): RichDoc => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

async function actorFor(email: string): Promise<Actor> {
  const [row] = await asSystem((db) =>
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        roleKey: users.roleKey,
        roleName: roles.name,
        permissions: roles.permissions,
      })
      .from(users)
      .innerJoin(roles, eq(roles.key, users.roleKey))
      .where(eq(users.email, email)),
  );
  if (!row) throw new Error(`The test database has no user ${email} (check SEED_OWNERS).`);
  return row;
}

async function main() {
  const kale = await actorFor("kale@example.com");
  const sections = flattenTree(await asSystem((db) => loadTree(db)));
  const scheduling = sections.find((section) => section.title === "Scheduling");
  if (!scheduling) throw new Error('The test database has no section "Scheduling".');

  await asSystem((db) => db.insert(systemFlags).values({ key: "allow_set_time", value: true }).onConflictDoNothing());
  try {
    await saveOfficial(kale, scheduling.id, doc("The schedule is posted on the back door every Thursday."), {
      now: new Date(Date.now() - 30 * DAY_MS),
    });
  } finally {
    await asSystem((db) => db.delete(systemFlags).where(eq(systemFlags.key, "allow_set_time")));
  }
  const left = await asSystem((db) => db.select().from(systemFlags));
  if (left.length > 0) throw new Error("The set-time switch is still on. The app must not be tested with it on.");
  await closeDb();
  console.log("Saved official text for Scheduling (30 days ago).");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

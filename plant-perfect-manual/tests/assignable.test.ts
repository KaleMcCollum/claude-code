import { describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { roles } from "@/db/schema";
import { PERMISSIONS } from "@/lib/permissions";
import { addUser, changeUserRole, listAssignable, loadUserNames, removeUser } from "@/lib/users";
import { actorFor, fakeMailer, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * "Assigned to" on a to-do or a timeline milestone offers the people who
 * can change records and have not been removed. Someone who is later
 * removed, or made an Advisor, keeps what was assigned to them (their name
 * still resolves); they are just no longer offered for a new pick.
 */

const names = async () => (await asSystem((db) => listAssignable(db))).map((person) => person.name);

describe("who a to-do or a milestone can be assigned to", () => {
  it("the Owners, in the order they were added; not an Advisor", async () => {
    await insertUser("Karen", "karen@example.com", "advisor");
    // (The two starting Owners were added in the same moment, so they stand by name.)
    expect(await names()).toEqual(["Casey", "Kale"]);
    const list = await asSystem((db) => listAssignable(db));
    expect(list[1]).toEqual({ id: (await actorFor("kale@example.com")).id, name: "Kale" });
  });

  it("goes by the permission to manage records, not by the name of a role", async () => {
    await asSystem((db) =>
      db.insert(roles).values([
        { key: "keeper", name: "Record keeper", permissions: ["read", "manage_records"] },
        { key: "almost", name: "Almost an Owner", permissions: PERMISSIONS.filter((permission) => permission !== "manage_records") },
      ]),
    );
    await insertUser("Kit", "kit@example.com", "keeper");
    await insertUser("Al", "al@example.com", "almost");
    expect(await names()).toEqual(["Casey", "Kale", "Kit"]);
  });

  it("someone removed, or made an Advisor, is no longer offered, and their name still resolves", async () => {
    const kale = await actorFor("kale@example.com");
    const casey = await actorFor("casey@example.com");
    const kit = await actorFor("kit@example.com");
    await removeUser(kale, kit.id);
    await changeUserRole(kale, casey.id, "advisor");
    expect(await names()).toEqual(["Kale"]);
    const everyone = await asSystem((db) => loadUserNames(db));
    expect([everyone.get(kit.id), everyone.get(casey.id)]).toEqual(["Kit", "Casey"]);

    // Back as before: offered again.
    await changeUserRole(kale, casey.id, "owner");
    const mail = fakeMailer();
    await addUser(kale, { name: "Kit", email: "kit@example.com", roleKey: "keeper" }, { baseUrl: "https://manual.example.com", send: mail.send });
    expect(await names()).toEqual(["Casey", "Kale", "Kit"]);
  });

  it("anyone who can read sees the same list (an Advisor sees who something is assigned to)", async () => {
    const karen = await actorFor("karen@example.com");
    expect((await asUser(karen.id, (tx) => listAssignable(tx))).map((person) => person.name)).toEqual(["Casey", "Kale", "Kit"]);
  });
});

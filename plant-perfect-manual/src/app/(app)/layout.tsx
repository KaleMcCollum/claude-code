import { DraftOwner } from "@/components/DraftOwner";
import { SamePerson } from "@/components/SamePerson";
import { Sidebar, type TreeItem } from "@/components/Sidebar";
import { MayAddPictures } from "@/components/TextPictures";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/permissions";
import { countAwaiting } from "@/lib/proposals";
import { type SectionNode, loadTree } from "@/lib/sections";

function toItems(nodes: SectionNode[]): TreeItem[] {
  return nodes.map((node) => ({
    id: node.id,
    number: node.number,
    title: node.title,
    children: toItems(node.children),
  }));
}

/**
 * Every signed-in page: the fixed sidebar on the left, the page on the right.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const { tree, waiting } = await asUser(user.id, async (tx) => ({
    tree: await loadTree(tx),
    waiting: await countAwaiting(tx, user),
  }));
  return (
    // Text typed and not yet saved is kept on the device under this person's
    // id, so it is only ever offered back to them.
    <DraftOwner userId={user.id}>
      {/* Whoever may manage records may put pictures into text; the editors read it from here. */}
      <MayAddPictures allowed={can(user, "manage_records")}>
      {/* If someone else signs in from another page of this browser, this page loads itself again. */}
      <SamePerson userId={user.id} />
      <div className="shell">
        <Sidebar
          tree={toItems(tree)}
          userName={user.name}
          proposalsWaiting={waiting}
          canWriteNotes={can(user, "write_notes")}
          canManageSections={can(user, "structure")}
          canOpenSettings={can(user, "manage_users") || can(user, "settings")}
        />
        <main className="main">
          <div className="page">{children}</div>
        </main>
      </div>
      </MayAddPictures>
    </DraftOwner>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { SectionTicks, type TickNode } from "@/components/export/SectionTicks";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { DISCUSSION_TICKED, EXPORT_FIELDS, problemSentence } from "@/lib/export/request";
import { can } from "@/lib/permissions";
import { type SectionNode, findNode, flattenTree, isUuid, loadTree } from "@/lib/sections";
import { EXPORT_FILE_TYPES, EXPORT_FILE_TYPE_LABELS, isExportFileType, loadSettings } from "@/lib/settings";

export const metadata: Metadata = { title: "Export" };

type Params = { [key: string]: string | string[] | undefined };

function one(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}
function all(value: string | string[] | undefined): string[] {
  return typeof value === "string" ? [value] : (value ?? []);
}

const ticksOf = (node: SectionNode): TickNode => ({ id: node.id, number: node.number, title: node.title, children: node.children.map(ticksOf) });

/**
 * Export: tick sections, choose Word or PDF, press Export, and the file
 * comes back as a download. Official text only, unless the box for
 * discussion is ticked for this one export; that box is never ticked for
 * anyone beforehand. Exporting changes nothing in the app.
 *
 * Anyone who can read the manual may export what they can read (an
 * Advisor too). The form is a plain form sent to `/export/file`. What is
 * ticked when the page opens comes from the address: `?section=<id>` (the
 * link on a section's page: that section and everything under it),
 * `?all=1` (Select all), or the ticks the person had when an export was
 * refused, with the reason as a code.
 */
export default async function ExportPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const params = await searchParams;
  const { tree, settings } = await asUser(user.id, async (tx) => ({ tree: await loadTree(tx), settings: await loadSettings(tx) }));
  const sections = flattenTree(tree);
  const inUse = new Map(sections.map((node) => [node.id, node]));

  // Only values that are real are kept.
  const from = one(params.section).toLowerCase();
  const start = isUuid(from) ? findNode(tree, from) : null;
  const ticked =
    one(params.all) === "1"
      ? sections.map((node) => node.id)
      : start
        ? flattenTree([start]).map((node) => node.id)
        : all(params[EXPORT_FIELDS.section])
            .map((id) => id.toLowerCase())
            .filter((id) => inUse.has(id));
  const asked = one(params[EXPORT_FIELDS.format]);
  const fileType = isExportFileType(asked) ? asked : settings.exportFileType;
  const problem = problemSentence(params, (id) => {
    const node = inUse.get(id);
    return node ? `${node.number} ${node.title}` : null;
  });

  return (
    <>
      <div className="page-head">
        <h1>Export</h1>
        <p className="meta">Makes a Word file or a PDF from the manual. Exporting changes nothing in the manual.</p>
      </div>

      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}

      {sections.length === 0 ? (
        <p className="muted">The manual has no sections yet, so there is nothing to export.</p>
      ) : (
        // (A plain form: the answer is the file itself. The key starts the boxes again when the address changes what is ticked.)
        <form key={JSON.stringify([ticked, fileType])} className="export-form" method="post" action="/export/file" aria-label="Export">
          <section className="block" aria-labelledby="export-what-heading">
            <div className="block-head">
              <h2 id="export-what-heading">What to export</h2>
            </div>
            <p className="row export-all">
              <Link className="tap-link" href="/export?all=1">
                Select all
              </Link>
              <Link className="tap-link" href="/export">
                Clear
              </Link>
            </p>
            <SectionTicks name={EXPORT_FIELDS.section} tree={tree.map(ticksOf)} ticked={ticked} />
          </section>

          <section className="block" aria-labelledby="export-goes-in-heading">
            <div className="block-head">
              <h2 id="export-goes-in-heading">What goes in</h2>
            </div>
            <p>Official text only, with who approved it and when.</p>
            <label className="check">
              <input type="checkbox" name={EXPORT_FIELDS.discussion} value={DISCUSSION_TICKED} />
              <span>Also include discussion and endorsements (for internal use)</span>
            </label>
          </section>

          <section className="block" aria-labelledby="export-type-heading">
            <div className="block-head">
              <h2 id="export-type-heading">File type</h2>
            </div>
            <div role="radiogroup" aria-labelledby="export-type-heading">
              {EXPORT_FILE_TYPES.map((type) => (
                <label className="check" key={type}>
                  <input type="radio" name={EXPORT_FIELDS.format} value={type} defaultChecked={type === fileType} />
                  <span>{EXPORT_FILE_TYPE_LABELS[type]}</span>
                </label>
              ))}
            </div>
          </section>

          <div className="row export-go">
            <button type="submit" className="btn btn-primary">
              Export
            </button>
          </div>
          <p className="muted small">The file is downloaded to this device. A long selection can take a minute.</p>
        </form>
      )}

      {can(user, "handbook") && (
        <p className="export-more">
          <Link className="tap-link" href="/export/handbook">
            Employee handbook
          </Link>
        </p>
      )}
    </>
  );
}

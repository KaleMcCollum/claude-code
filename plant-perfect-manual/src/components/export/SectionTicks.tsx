"use client";

import Link from "next/link";
import type { ChangeEvent, MouseEvent } from "react";

/** One section to tick, with the sections under it. */
export type TickNode = { id: string; number: string; title: string; children: TickNode[] };

type Props = {
  /** The name each box sends its section's id under. */
  name: string;
  tree: TickNode[];
  /** The ids ticked when the page is drawn. */
  ticked: string[];
  /** The page with every section ticked, and with none (where Select all and Clear lead without the script). */
  selectAllHref: string;
  clearHref: string;
};

/**
 * The manual's sections as tick boxes, indented as in the manual. Ticking
 * a section ticks everything under it, and unticking it unticks them; each
 * box under it can then be changed on its own. The boxes are plain boxes
 * of the form around them, which holds what is ticked: nothing is kept
 * here, and the form works the same if this script never ran.
 *
 * Select all and Clear change the boxes where they stand, so whatever else
 * the person chose in the form (the file type) stays as it is. Each is
 * also a link to the page with everything or nothing ticked, for when the
 * script has not run.
 */
export function SectionTicks({ name, tree, ticked, selectAllHref, clearHref }: Props) {
  const startTicked = new Set(ticked);
  const withThoseUnder = (event: ChangeEvent<HTMLInputElement>) => {
    const item = event.target.closest("li");
    if (!item) return;
    for (const box of item.querySelectorAll<HTMLInputElement>('ul input[type="checkbox"]')) box.checked = event.target.checked;
  };
  const setAll = (checked: boolean) => (event: MouseEvent<HTMLAnchorElement>) => {
    const boxes = event.currentTarget.closest("p")?.nextElementSibling?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    if (!boxes || boxes.length === 0) return;
    event.preventDefault();
    for (const box of boxes) box.checked = checked;
  };
  const list = (nodes: TickNode[]) => (
    <ul>
      {nodes.map((node) => (
        <li key={node.id}>
          <label className="check">
            <input type="checkbox" name={name} value={node.id} defaultChecked={startTicked.has(node.id)} onChange={withThoseUnder} />
            <span>
              <span className="num">{node.number}</span> {node.title}
            </span>
          </label>
          {node.children.length > 0 && list(node.children)}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <p className="row export-all">
        <Link className="tap-link" href={selectAllHref} onClick={setAll(true)}>
          Select all
        </Link>
        <Link className="tap-link" href={clearHref} onClick={setAll(false)}>
          Clear
        </Link>
      </p>
      <div className="export-ticks">
        {list(tree)}
      </div>
    </>
  );
}

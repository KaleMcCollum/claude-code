"use client";

import type { ChangeEvent } from "react";

/** One section to tick, with the sections under it. */
export type TickNode = { id: string; number: string; title: string; children: TickNode[] };

type Props = {
  /** The name each box sends its section's id under. */
  name: string;
  tree: TickNode[];
  /** The ids ticked when the page is drawn. */
  ticked: string[];
};

/**
 * The manual's sections as tick boxes, indented as in the manual. Ticking
 * a section ticks everything under it, and unticking it unticks them; each
 * box under it can then be changed on its own. The boxes are plain boxes
 * of the form around them, which holds what is ticked: nothing is kept
 * here, and the form works the same if this script never ran.
 */
export function SectionTicks({ name, tree, ticked }: Props) {
  const startTicked = new Set(ticked);
  const withThoseUnder = (event: ChangeEvent<HTMLInputElement>) => {
    const item = event.target.closest("li");
    if (!item) return;
    for (const box of item.querySelectorAll<HTMLInputElement>('ul input[type="checkbox"]')) box.checked = event.target.checked;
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
  return <div className="export-ticks">{list(tree)}</div>;
}

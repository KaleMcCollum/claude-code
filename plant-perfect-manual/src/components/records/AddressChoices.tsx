import Link from "next/link";
import { TIED_DOT } from "./words";

/** One row of choices: what is being chosen ("Order by"), and the choices, one of which is the current one. */
export type ChoiceGroup = {
  name: string;
  choices: { text: string; href: string; current: boolean }[];
};

/**
 * Choices that live in the page's address (how a list is ordered, which
 * part of it is shown), drawn as the Discussion's are: plain words in a
 * row, the current one in bold and not a link, the others links. Never
 * tabs, never buttons. Choosing one keeps the reader where they are on the
 * page; only the list below changes.
 */
export function AddressChoices({ label, groups }: { label: string; groups: ChoiceGroup[] }) {
  return (
    <nav className="record-choices" aria-label={label}>
      {groups.map((group) => (
        <p key={group.name}>
          <span className="record-choices-name">{group.name}:</span>{" "}
          {group.choices.map((choice, index) => (
            // (A dot is tied to the choice before it, so that no line on a phone starts with one.
            // A line may break after the dot.)
            <span key={choice.text}>
              <span className="record-choice">
                {choice.current ? (
                  <span className="current" aria-current="true">
                    {choice.text}
                  </span>
                ) : (
                  <Link href={choice.href} scroll={false}>
                    {choice.text}
                  </Link>
                )}
                {index < group.choices.length - 1 && TIED_DOT}
              </span>{" "}
            </span>
          ))}
        </p>
      ))}
    </nav>
  );
}

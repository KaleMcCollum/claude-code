"use client";

import { useEffect, useState } from "react";

type Props = {
  /** The sentence that says why no file was made. */
  children: string;
  /** The parts of the page's address that carried the reason; they are taken out once it is shown. */
  forget: readonly string[];
};

/**
 * The reason a file was not made, shown on the page the person was sent
 * back to. The next press of a button on that page may answer with a file
 * as a download, which leaves the page as it is: so the sentence goes
 * away as soon as a form on the page is sent, or it would still say "no
 * file was made" above a form that has just worked. The reason is also
 * taken out of the address (nothing else is), so loading the page again
 * does not bring it back. Without this script the sentence simply stays.
 */
export function ProblemNotice({ children, forget }: Props) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const address = new URL(window.location.href);
    for (const name of forget) address.searchParams.delete(name);
    window.history.replaceState(null, "", `${address.pathname}${address.search}`);
    const hide = () => setShown(false);
    document.addEventListener("submit", hide);
    return () => document.removeEventListener("submit", hide);
  }, [forget]);
  if (!shown) return null;
  return (
    <p className="notice error" role="alert">
      {children}
    </p>
  );
}

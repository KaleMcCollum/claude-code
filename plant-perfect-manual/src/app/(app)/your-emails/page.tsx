import type { Metadata } from "next";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { loadNoticeChoices } from "@/lib/notices/choices";
import { YourEmailsForm } from "./YourEmailsForm";

export const metadata: Metadata = { title: "Your emails" };

/**
 * Each person's own choices about the emails the manual sends them. For
 * everyone who is signed in (an Advisor cannot open Settings). A person
 * sees only the kinds of email that can reach them.
 */
export default async function YourEmailsPage() {
  const user = await requireUser();
  const choices = await asUser(user.id, (tx) => loadNoticeChoices(tx, user));
  return (
    <>
      <div className="page-head">
        <h1>Your emails</h1>
      </div>
      <p>The manual can email {user.email} when:</p>
      <YourEmailsForm choices={choices} />
      <p className="muted">Sign-in emails are always sent.</p>
    </>
  );
}

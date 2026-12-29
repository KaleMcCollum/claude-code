import { type EmailLine, emailHtml } from "../email-layout";
import type { Email } from "../mailer";
import type { ComingUp, ComingUpRow } from "../today";
import { formatDate, formatDateKeyLong, formatDateKeyShort } from "../time";
import { NOTICE_LABELS, type NoticeKind, YOUR_EMAILS_PATH } from "./kinds";

/**
 * The words of the emails about the manual. Each holds one-line names and
 * dates only: never official text, a note's words, a description or an
 * amount, because every email passes through the email service. What the
 * AI made is said to be the AI's, never a person's.
 */

/** Who an email goes to. */
export type Reader = { name: string; email: string };

/** The line at the foot of each of these emails: why it came, and where to switch it off. */
export function noticeFooter(kind: NoticeKind, baseUrl: string): string {
  return `You get this email because "${NOTICE_LABELS[kind]}" is switched on. To change that, open Your emails in the manual: ${baseUrl}${YOUR_EMAILS_PATH}`;
}

function build(to: Reader, kind: NoticeKind, baseUrl: string, subject: string, lines: EmailLine[], button: string, path: string): Email {
  const url = `${baseUrl}${path}`;
  const footer = noticeFooter(kind, baseUrl);
  const all: EmailLine[] = [`Hi ${to.name},`, ...lines];
  const text = `${all.map((line) => (typeof line === "string" ? line : `\n${line.heading}`)).join("\n\n")}\n\n${button}: ${url}\n\n${footer}\n`;
  return { to: to.email, subject, text, html: emailHtml(all, button, url, footer) };
}

export function proposalWaitingEmail(to: Reader, baseUrl: string, input: { proposalId: string; title: string; proposedBy: string; byAi: boolean }): Email {
  return build(
    to,
    "proposal_waiting",
    baseUrl,
    `Waiting for your approval: ${input.title}`,
    [`${input.byAi ? "The AI" : input.proposedBy} proposed this and it is waiting for your approval:`, input.title],
    "Open the proposal",
    `/proposals/${input.proposalId}`,
  );
}

export function decidedAloneEmail(to: Reader, baseUrl: string, input: { proposalId: string; title: string; decidedBy: string; decidedAt: Date }): Email {
  return build(
    to,
    "decided_alone",
    baseUrl,
    `Approved by ${input.decidedBy} alone: ${input.title}`,
    [`${input.decidedBy} approved this alone on ${formatDate(input.decidedAt)}:`, input.title, "Open it to read it. You can press I approve too."],
    "Open the decision",
    `/proposals/${input.proposalId}`,
  );
}

export function todoAssignedEmail(
  to: Reader,
  baseUrl: string,
  input: { todoId: string; title: string; givenBy: string; byAi: boolean; dueDate: string | null; today: string },
): Email {
  return build(
    to,
    "todo_assigned",
    baseUrl,
    `To-do for you: ${input.title}`,
    [
      input.byAi ? "The AI added a to-do for you:" : `${input.givenBy} gave you a to-do:`,
      input.title,
      ...(input.dueDate ? [`Due ${formatDateKeyShort(input.dueDate, input.today)}`] : []),
    ],
    "Open the to-do",
    `/todo/${input.todoId}`,
  );
}

/** One row of "Coming up" in the words of Today: "Order by Dec 12: Spring annuals (Prairie Sign Works). Overdue, was due Nov 3". */
export function comingUpLine(row: ComingUpRow): string {
  const when = row.kind === "milestone" ? `${row.kindWords}, ${row.dateWords}` : `${row.kindWords} ${row.dateWords}`;
  return `${when}: ${row.title}${row.vendor ? ` (${row.vendor})` : ""}${row.milestoneWords ? ` ${row.milestoneWords}` : ""}${row.lateWords ? `. ${row.lateWords}` : ""}`;
}

export const DIGEST_TODOS_HEADING = "Your to-dos due today or overdue";
export const DIGEST_MORE = "There are more than fit here. Open Today to see them all.";

/** `todos` are the person's own lines (name and due words); null when there is nothing at all to list. */
export function digestEmail(
  to: Reader,
  baseUrl: string,
  input: { today: string; todos: { title: string; dueWords: string | null }[]; moreTodos: boolean; comingUp: ComingUp },
): Email | null {
  if (input.todos.length === 0 && input.comingUp.rows.length === 0) return null;
  const lines: EmailLine[] = [];
  if (input.todos.length > 0) {
    lines.push({ heading: DIGEST_TODOS_HEADING });
    for (const todo of input.todos) lines.push(todo.dueWords ? `${todo.title}. ${todo.dueWords}` : todo.title);
  }
  if (input.comingUp.rows.length > 0) {
    lines.push({ heading: `Coming up in the next ${input.comingUp.days} days` });
    for (const row of input.comingUp.rows) lines.push(comingUpLine(row));
  }
  if (input.moreTodos || input.comingUp.more) lines.push(DIGEST_MORE);
  return build(to, "digest", baseUrl, `Coming up: ${formatDateKeyLong(input.today)}`, lines, "Open Today", "/");
}

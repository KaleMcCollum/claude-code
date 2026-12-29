import type { Permission } from "../permissions";

/**
 * The kinds of email the app sends about the manual, and the words for
 * each. This file touches no database, so the Your emails form in the
 * browser imports from it.
 */

export const NOTICE_KINDS = ["proposal_waiting", "decided_alone", "todo_assigned", "digest"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export function isNoticeKind(value: unknown): value is NoticeKind {
  return typeof value === "string" && (NOTICE_KINDS as readonly string[]).includes(value);
}

/** The words of each choice on the Your emails page; an email's footer names its choice by them. */
export const NOTICE_LABELS: Record<NoticeKind, string> = {
  proposal_waiting: "A proposal is waiting for your approval",
  decided_alone: "Something was approved by one Owner alone",
  todo_assigned: "Someone gives you a to-do",
  digest: "Each morning: your to-dos that are due, and what is coming up",
};

/** What a person must be allowed to do for a kind of email to ever reach them. */
export const NOTICE_NEEDS: Record<NoticeKind, Permission> = {
  proposal_waiting: "approve",
  decided_alone: "approve",
  todo_assigned: "manage_records",
  digest: "read",
};

/** The kinds that can reach someone with these permissions, in the page's order. */
export function noticeKindsFor(permissions: readonly string[]): NoticeKind[] {
  return NOTICE_KINDS.filter((kind) => permissions.includes(NOTICE_NEEDS[kind]));
}

/**
 * The choice before the person has made one: on. The morning email starts
 * off for someone who cannot manage records (an Advisor has no to-dos).
 */
export function noticeStartsOn(kind: NoticeKind, permissions: readonly string[]): boolean {
  return kind === "digest" ? permissions.includes("manage_records") : true;
}

export const YOUR_EMAILS_PATH = "/your-emails";

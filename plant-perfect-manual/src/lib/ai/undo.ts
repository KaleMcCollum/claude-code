import { and, eq, isNull } from "drizzle-orm";
import { type Tx, asUser } from "@/db/client";
import { aiActions, approvals, endorsements, milestones, proposals, todos } from "@/db/schema";
import { logActivity } from "../activity";
import { type AiFiling, undoFilingIn } from "../notes";
import { type Actor, AppError, assertCan } from "../permissions";
import { declineProposalIn, withdrawProposalIn } from "../proposals";
import { personName } from "../records";
import { isUuid } from "../sections";
import { formatDate } from "../time";
import { removeTodoIn } from "../todos";

/**
 * Undo for what the AI did (Phase 5). Owners only, one tap, no question.
 *
 * Undo runs in the Owner's own name through the same rule functions their
 * own presses go through, in one transaction with the mark on the action
 * and one line in the activity log: all of it or none of it. It only ever
 * takes back what is still as the AI left it. Where a person has changed
 * the thing since, it is kept, and the answer says so in a sentence. Either
 * way the action is then marked undone, for good: there is no redo, and a
 * note whose sorting was undone is not sent to the AI again.
 */

const ACTION_GONE = "That AI action could not be found. Reload the page.";

export type UndoResult = {
  /** False when the action had been undone already: nothing was done this time. */
  done: boolean;
  /** What happened, in a sentence, as it is kept on the action and shown. */
  words: string;
};

export async function undoAiAction(actor: Actor, actionId: string): Promise<UndoResult> {
  assertCan(actor, "approve");
  if (!isUuid(actionId)) throw new AppError(ACTION_GONE);
  return asUser(actor.id, async (tx) => {
    const [action] = await tx.select().from(aiActions).where(eq(aiActions.id, actionId)).for("update");
    if (!action) throw new AppError(ACTION_GONE);
    if (action.undoneAt) return { done: false, words: action.undoResult ?? "Undone." };

    let words: string;
    if (action.kind === "sort") {
      words = action.noteId ? await undoSort(tx, actor, action.noteId, action.detail) : "Undone.";
    } else if (action.kind === "todo") {
      words = action.todoId ? await undoTodo(tx, actor, action.todoId) : "Undone.";
    } else {
      words = action.proposalId ? await undoProposal(tx, actor, action.proposalId) : "Undone.";
    }

    const now = new Date();
    await tx.update(aiActions).set({ undoneAt: now, undoneBy: actor.id, undoResult: words }).where(eq(aiActions.id, actionId));
    await logActivity(tx, actor.id, {
      action: "ai.undone",
      entityType: action.kind === "sort" ? "note" : action.kind,
      entityId: action.kind === "sort" ? action.noteId : action.kind === "todo" ? action.todoId : action.proposalId,
      summary: `Pressed Undo on what the AI did (${lowerFirst(action.summary)}). ${words}`,
      data: { aiActionId: action.id, noteId: action.noteId },
    });
    return { done: true, words };
  });
}

function lowerFirst(text: string): string {
  return text.slice(0, 1).toLowerCase() + text.slice(1);
}

function readFiling(detail: unknown): AiFiling {
  const raw = (detail ?? {}) as { linkIds?: unknown; tagSet?: unknown };
  const linkIds = Array.isArray(raw.linkIds) ? raw.linkIds.filter((id): id is string => typeof id === "string" && isUuid(id)) : [];
  const tagSet = raw.tagSet === "garden_center" || raw.tagSet === "coffee_shop" || raw.tagSet === "both" ? raw.tagSet : null;
  return { linkIds, tagSet };
}

async function undoSort(tx: Tx, actor: Actor, noteId: string, detail: unknown): Promise<string> {
  const undone = await undoFilingIn(tx, actor, noteId, readFiling(detail));
  const left: string[] = [];
  if (undone.tagLeft) left.push("The business tag was changed since, so it was left.");
  if (undone.leftSorted) left.push("The note was sorted by a person since, so it stays sorted.");
  if (left.length === 0) return "Undone.";
  const tookBack = undone.tookOut > 0 || undone.tagCleared || undone.markedUnsorted;
  return `${tookBack ? "Undone in part." : "Nothing was taken back."} ${left.join(" ")}`;
}

async function undoTodo(tx: Tx, actor: Actor, todoId: string): Promise<string> {
  const [todo] = await tx.select().from(todos).where(eq(todos.id, todoId)).for("update");
  if (!todo || todo.removedAt) return "The to-do had been removed already.";
  // Changed, ticked or given to someone since the AI made it: it is a person's now.
  if (todo.updatedAt.getTime() !== todo.createdAt.getTime()) {
    const who = (await personName(tx, todo.updatedBy)) ?? "Someone";
    return `${who} changed this to-do on ${formatDate(todo.updatedAt)}, so it was kept. Remove it from its own page if it is not wanted.`;
  }
  // Something a person hung on it since: a milestone of the timeline that takes its date from this to-do.
  const [tied] = await tx
    .select({ id: milestones.id })
    .from(milestones)
    .where(and(eq(milestones.tiedTodoId, todoId), isNull(milestones.removedAt)))
    .limit(1);
  if (tied) return "A milestone is tied to this to-do, so it was kept. Remove it from its own page if it is not wanted.";
  await removeTodoIn(tx, actor, todoId, { quiet: true });
  return "Undone. The to-do was removed.";
}

async function undoProposal(tx: Tx, actor: Actor, proposalId: string): Promise<string> {
  const [proposal] = await tx.select().from(proposals).where(eq(proposals.id, proposalId)).for("update");
  if (!proposal) return "Undone.";
  if (proposal.status === "approved") {
    return `This was approved on ${formatDate(proposal.decidedAt ?? proposal.updatedAt)}, so it is a decision now. To change it, propose a change.`;
  }
  if (proposal.status !== "open") return `The proposal had been ${proposal.status} already.`;
  const [approved] = await tx.select({ userId: approvals.userId }).from(approvals).where(eq(approvals.proposalId, proposalId)).limit(1);
  const [endorsed] = approved
    ? []
    : await tx.select({ userId: endorsements.userId }).from(endorsements).where(eq(endorsements.proposalId, proposalId)).limit(1);
  const kept = "so it was not undone. Open the proposal to decline or withdraw it.";
  if (approved) return `${(await personName(tx, approved.userId)) ?? "Someone"} has already approved this, ${kept}`;
  if (endorsed) return `${(await personName(tx, endorsed.userId)) ?? "Someone"} has already endorsed this, ${kept}`;
  if (proposal.revision !== 1) {
    return `${(await personName(tx, proposal.updatedBy)) ?? "Someone"} has already edited this, ${kept}`;
  }
  if (proposal.proposedBy === actor.id) {
    await withdrawProposalIn(tx, actor, proposalId, { quiet: true });
    return "Undone. The proposal was withdrawn.";
  }
  await declineProposalIn(tx, actor, proposalId, "", { quiet: true });
  return "Undone. The proposal was declined.";
}

/** Whether this person is shown Undo on an AI action. (The rule itself is checked again by `undoAiAction` and by the database.) */
export function canUndoAi(actor: Actor, action: { undoneAt: Date | null }): boolean {
  return action.undoneAt === null && actor.permissions.includes("approve");
}

/**
 * What a role may do. Roles live in the database (roles.permissions) so new
 * roles can be added later; these are the permission names they are built from.
 */
export const PERMISSIONS = [
  "read",
  "comment",
  "endorse",
  "write_notes",
  "propose",
  "edit_official",
  "approve",
  "structure",
  "manage_users",
  "settings",
  /** Add, change, remove and restore operations records, and upload files (Phase 4). */
  "manage_records",
  /** List, make, change, remove, restore and export a saved handbook (Phase 6). */
  "handbook",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** The signed-in person a request is acting for. */
export type Actor = {
  id: string;
  name: string;
  email: string;
  roleKey: string;
  roleName: string;
  permissions: string[];
};

/**
 * The AI acting for a signed-in person (Phase 5). The AI has no rights of
 * its own and is not a user: every AI job is started by a person, and what
 * the AI produces is written in that person's name, under every rule that
 * binds them. This only says "the AI made this": the rules then mark the
 * row as the AI's and word the activity line as the AI's. It is built in
 * the rules layer (`src/lib/ai`), never from anything a browser sent.
 */
export type AiActor = Actor & { readonly ai: true };

export function aiActorFor(actor: Actor): AiActor {
  return { ...actor, ai: true };
}

export function isAiActor(actor: Actor): actor is AiActor {
  return (actor as { ai?: unknown }).ai === true;
}

/** An error whose message is safe and useful to show to the user as-is. */
export class AppError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppError";
  }
}

export function can(actor: Pick<Actor, "permissions">, permission: Permission): boolean {
  return actor.permissions.includes(permission);
}

export function assertCan(actor: Pick<Actor, "permissions">, permission: Permission): void {
  if (!can(actor, permission)) {
    throw new AppError("You don't have permission to do that.");
  }
}

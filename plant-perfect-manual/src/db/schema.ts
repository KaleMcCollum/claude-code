import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/**
 * Roles are stored as rows so more can be added later without code changes.
 * `permissions` is the list of things a role may do; see src/lib/permissions.ts.
 */
export const roles = pgTable("roles", {
  key: text("key").primaryKey(),
  name: text("name").notNull(),
  permissions: text("permissions")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** Always stored trimmed and lowercased. */
    email: text("email").notNull(),
    roleKey: text("role_key")
      .notNull()
      .references(() => roles.key),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by").references((): AnyPgColumn => users.id),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references((): AnyPgColumn => users.id),
    lastActiveAt: ts("last_active_at"),
    /** Soft delete. A removed user cannot sign in but stays for history. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references((): AnyPgColumn => users.id),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

/** One-time sign-in links. Only a hash of the link's secret is stored. */
export const loginTokens = pgTable(
  "login_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: text("token_hash").notNull(),
    /** "login" (15 minutes) or "invite" (7 days). */
    kind: text("kind").notNull(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("login_tokens_hash_unique").on(t.tokenHash),
    index("login_tokens_user_idx").on(t.userId, t.createdAt),
  ],
);

/** Signed-in devices. Only a hash of the cookie value is stored. */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: text("token_hash").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    userAgent: text("user_agent"),
  },
  (t) => [
    uniqueIndex("sessions_hash_unique").on(t.tokenHash),
    index("sessions_user_idx").on(t.userId),
  ],
);

/**
 * The five lists of operations records that have a page of their own and no
 * entry in the sidebar (Phase 4). One manual section can be the "home" of
 * each (`sections.recordsHome`).
 */
export const recordsKind = pgEnum("records_kind", ["orders", "quotes", "payments", "vendors", "timeline"]);

/**
 * The manual's tree. Numbers (1, 1.1, 1.1.1) are never stored: they are
 * worked out from `position` among the non-archived siblings, so reordering
 * renumbers everything automatically.
 */
export const sections = pgTable(
  "sections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    parentId: uuid("parent_id").references((): AnyPgColumn => sections.id),
    title: text("title").notNull(),
    position: integer("position").notNull(),
    archivedAt: ts("archived_at"),
    archivedBy: uuid("archived_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id),
    /** Last change to the section's name or content (not to its order). */
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /**
     * Set on the one section whose page shows that list of records (7.1
     * Vendor Contacts shows the vendors, and so on). Written by first-time
     * setup only: the app's own database role cannot set or change it, and
     * nothing in the app ever finds a section by its name. At most one
     * section per kind.
     */
    recordsHome: recordsKind("records_home"),
  },
  (t) => [
    index("sections_parent_idx").on(t.parentId, t.position),
    uniqueIndex("sections_records_home_unique")
      .on(t.recordsHome)
      .where(sql`${t.recordsHome} is not null`),
  ],
);

/**
 * Every saved state of a section's Official block. Rows are never changed or
 * deleted; a new edit adds a new row with the next version number.
 *
 * Every version comes from exactly one approved proposal (`proposalId`):
 * the proposal holds who proposed it, who approved it and who endorsed it.
 * A direct "Edit official" save is a proposal approved on the spot.
 */
export const officialVersions = pgTable(
  "official_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sectionId: uuid("section_id")
      .notNull()
      .references(() => sections.id),
    version: integer("version").notNull(),
    /** Rich text document (editor JSON). */
    content: jsonb("content").notNull(),
    /** Plain-text copy of `content`, for search. */
    contentText: text("content_text").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    /** The Owner whose approval made it official. */
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    proposalId: uuid("proposal_id")
      .notNull()
      .references((): AnyPgColumn => proposals.id),
    /** Set when this version brings back the text of an earlier one. */
    restoredFromVersionId: uuid("restored_from_version_id").references(
      (): AnyPgColumn => officialVersions.id,
    ),
  },
  (t) => [
    uniqueIndex("official_versions_section_version_unique").on(t.sectionId, t.version),
    uniqueIndex("official_versions_proposal_unique").on(t.proposalId),
  ],
);

/**
 * An Owner's approval of a proposal: who and when. Never changed or deleted.
 * Proposing counts as approving, so the proposer's approval is recorded when
 * the proposal is made.
 */
export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references((): AnyPgColumn => proposals.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /**
     * The proposal revision the person had in front of them. The database
     * refuses the row unless it is the proposal's current revision.
     */
    revision: integer("revision").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("approvals_proposal_user_unique").on(t.proposalId, t.userId)],
);

/**
 * "Endorsed by Karen": an Advisor's (or Owner's) support for a proposal.
 * It never changes the proposal's status. Never changed or deleted.
 */
export const endorsements = pgTable(
  "endorsements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references((): AnyPgColumn => proposals.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** The proposal revision the person had in front of them (see approvals). */
    revision: integer("revision").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("endorsements_proposal_user_unique").on(t.proposalId, t.userId)],
);

/** Append-only record of every change: who, when, what. */
export const activityLog = pgTable(
  "activity_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: ts("at").notNull().defaultNow(),
    userId: uuid("user_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    summary: text("summary").notNull(),
    data: jsonb("data"),
  },
  (t) => [index("activity_log_at_idx").on(t.at)],
);

/**
 * The garden center and the coffee shop are partly separate businesses.
 * Records that can differ between them carry this tag (it is optional).
 */
export const businessTag = pgEnum("business_tag", ["garden_center", "coffee_shop", "both"]);

/**
 * One row per calendar day (US Central time) that has notes. It is created
 * with the first note of the day.
 */
export const dailyLogs = pgTable("daily_logs", {
  /** "2026-11-10" */
  logDate: date("log_date", { mode: "string" }).primaryKey(),
  createdAt: ts("created_at").notNull().defaultNow(),
  createdBy: uuid("created_by").references(() => users.id),
});

/**
 * A note in the Daily Log. `body` is exactly what the person typed. A note is
 * never deleted, and when its author edits it the earlier wording is kept in
 * note_revisions.
 */
export const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    logDate: date("log_date", { mode: "string" })
      .notNull()
      .references(() => dailyLogs.logDate),
    /** Rich text document (editor JSON), stored verbatim. */
    body: jsonb("body").notNull(),
    /** Plain-text copy of `body`, for search. */
    bodyText: text("body_text").notNull(),
    businessTag: businessTag("business_tag"),
    /** Set when the note is marked Sorted; null means Unsorted. */
    sortedAt: ts("sorted_at"),
    sortedBy: uuid("sorted_by").references(() => users.id),
    /** True while the Sorted mark was put there by the AI (Phase 5). A person's sort clears it. */
    sortedByAi: boolean("sorted_by_ai").notNull().default(false),
    /** True once the author has taken a wording suggestion of the AI as their own edit. It never goes back. */
    wordingByAi: boolean("wording_by_ai").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    /** Set when the author changes the wording. */
    editedAt: ts("edited_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /** Soft delete: a removed note is hidden but kept, and can be restored. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [index("notes_log_date_idx").on(t.logDate, t.createdAt)],
);

/** The wording a note had before an edit. Add-only. */
export const noteRevisions = pgTable(
  "note_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noteId: uuid("note_id")
      .notNull()
      .references(() => notes.id),
    body: jsonb("body").notNull(),
    bodyText: text("body_text").notNull(),
    /** When, and by whom, this wording was replaced. */
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
  },
  (t) => [index("note_revisions_note_idx").on(t.noteId, t.createdAt)],
);

/**
 * Which manual sections a note is filed under. The note then shows, word for
 * word, in each of those sections' Discussion.
 *
 * Each row is one act of filing: who filed it, when, and whether it was the
 * AI. Taking a note out of a section sets removed_at on that row; filing it
 * there again adds a new row, so the history of who filed what is kept. A
 * note can have only one live (not removed) row per section.
 */
export const noteSections = pgTable(
  "note_sections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noteId: uuid("note_id")
      .notNull()
      .references(() => notes.id),
    sectionId: uuid("section_id")
      .notNull()
      .references(() => sections.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id),
    /** True when the AI filed it (Phase 5). People see an "AI" marker. */
    byAi: boolean("by_ai").notNull().default(false),
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [
    uniqueIndex("note_sections_live_unique")
      .on(t.noteId, t.sectionId)
      .where(sql`${t.removedAt} is null`),
    index("note_sections_section_idx").on(t.sectionId),
  ],
);

/**
 * A comment on a note or on a proposal (Owners and Advisors). Exactly one of
 * `noteId` / `proposalId` is set. Stored verbatim, add-only.
 */
export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noteId: uuid("note_id").references(() => notes.id),
    proposalId: uuid("proposal_id").references((): AnyPgColumn => proposals.id),
    body: jsonb("body").notNull(),
    bodyText: text("body_text").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    index("comments_note_idx").on(t.noteId, t.createdAt),
    index("comments_proposal_idx").on(t.proposalId, t.createdAt),
  ],
);

/** App-wide settings Owners can change, one row per setting. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by").references(() => users.id),
});

/** What a proposal is about (the owner's three kinds, spec section 10). */
export const proposalType = pgEnum("proposal_type", ["decision", "structure", "official_text"]);

export const proposalStatus = pgEnum("proposal_status", ["open", "approved", "declined", "withdrawn"]);

/**
 * A proposed change that needs (or has) approval. It is the single record of
 * every official change:
 *  - `decision` and `official_text` carry the complete new Official text for
 *    one section (`proposedOfficial`); approving saves it as a new version.
 *  - `structure` carries one change to the section tree (`structureChange`).
 *  - a direct "Edit official" save or a restore is also a proposal
 *    (`direct`), approved on the spot by the Owner who did it.
 *
 * Once a proposal is approved, declined or withdrawn it never changes again.
 */
export const proposals = pgTable(
  "proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: proposalType("type").notNull(),
    title: text("title").notNull(),
    /** Optional explanation, rich text, stored verbatim. */
    description: jsonb("description"),
    descriptionText: text("description_text").notNull().default(""),
    /**
     * The section this is about. For "add a section" it is the parent (empty
     * for a new top-level section).
     */
    sectionId: uuid("section_id").references(() => sections.id),
    businessTag: businessTag("business_tag"),
    /** The whole Official text as it will read if approved (text proposals). */
    proposedOfficial: jsonb("proposed_official"),
    proposedOfficialText: text("proposed_official_text"),
    /** The official version the proposed text was written against, if any. */
    baseVersionId: uuid("base_version_id").references((): AnyPgColumn => officialVersions.id),
    /**
     * Structure proposals: {action:"add", title} | {action:"rename", title,
     * fromTitle} | {action:"move", parentId} | {action:"archive"}.
     */
    structureChange: jsonb("structure_change"),
    /** For an approved "add a section": the section that was created. */
    createdSectionId: uuid("created_section_id").references(() => sections.id),
    /**
     * Structure proposals, once approved: the sentence that said what the
     * change would do at the moment it was approved, with the sections'
     * names and numbers as they were just before the change. Empty for
     * everything else. The database lets it be set only in the approving step.
     */
    decidedTitle: text("decided_title"),
    /** True for "Edit official" saves and restores. */
    direct: boolean("direct").notNull().default(false),
    /** Who proposed it. For a proposal the AI made: the person it ran for. */
    proposedBy: uuid("proposed_by").references(() => users.id),
    /**
     * True when the AI made the proposal (Phase 5). It then starts with
     * nobody's approval, its proposer's included. Set when it is added and
     * never changed.
     */
    byAi: boolean("by_ai").notNull().default(false),
    /** True once its proposer took a wording suggestion of the AI into it. It never goes back. */
    wordingByAi: boolean("wording_by_ai").notNull().default(false),
    /**
     * The proposer's own words for the proposed text, as they stood before
     * the AI's wording first replaced them. Written in the step that sets
     * `wordingByAi`, never afterwards; null when none was sent with it.
     */
    wordingOriginal: jsonb("wording_original"),
    /** Goes up by one each time the proposer edits it. */
    revision: integer("revision").notNull().default(1),
    status: proposalStatus("status").notNull().default("open"),
    /** When and by whom it was approved, declined or withdrawn. */
    decidedAt: ts("decided_at"),
    decidedBy: uuid("decided_by").references(() => users.id),
    declineReason: text("decline_reason"),
    /**
     * Set by the database at the moment of approval, never by the app: true
     * when fewer than two people who could approve at that moment had
     * approved it (a one-person decision).
     */
    decidedAlone: boolean("decided_alone").notNull().default(false),
    /**
     * Set by the database when the proposal is decided: the number of the
     * database transaction that decided it. An official version can only be
     * saved in that same transaction, so "approved" always means "applied".
     */
    decidedTxid: bigint("decided_txid", { mode: "number" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
  },
  (t) => [
    index("proposals_status_idx").on(t.status, t.createdAt),
    index("proposals_section_idx").on(t.sectionId),
  ],
);

/** The notes a proposal came from. Add-only. */
export const proposalNotes = pgTable(
  "proposal_notes",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => proposals.id),
    noteId: uuid("note_id")
      .notNull()
      .references(() => notes.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    uniqueIndex("proposal_notes_unique").on(t.proposalId, t.noteId),
    index("proposal_notes_note_idx").on(t.noteId),
  ],
);

/**
 * Switches only someone with full database access can set (the app's limited
 * role cannot read or write this table). `allow_set_time` lets the automated
 * tests and test seeds save records with a time in the past; the app itself
 * never sets it, so in normal use every record is stamped with the real time.
 */
export const systemFlags = pgTable("system_flags", {
  key: text("key").primaryKey(),
  value: jsonb("value"),
  updatedAt: ts("updated_at").defaultNow(),
});

/*
 * ------------------------------------------------------------------------
 * Operations records (Phase 4).
 *
 * Every table below follows the same pattern: who added it and when, who
 * last changed it and when, and a soft removal that can be undone
 * (`removedAt` / `removedBy`, both or neither). Long text is a rich text
 * document (`notes`) plus its plain-text copy for search (`notesText`).
 * Dates a person types (a due date, the day a vendor was last contacted)
 * are calendar days, "2026-11-10". One-line names are stored single-spaced
 * with nothing at the ends; an empty optional one is stored as nothing
 * (null), never as "".
 *
 * The checks, the row level security rules and the triggers that stamp who
 * and when are written by hand in the "_security" database steps.
 * ------------------------------------------------------------------------
 */

/**
 * A vendor or other contact. `name` is the person, `company` the firm; at
 * least one of the two is filled in. Quotes, order deadlines and payments
 * point at this record and never copy from it.
 */
export const vendors = pgTable("vendors", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name"),
  company: text("company"),
  /** As typed (trimmed at the ends only). */
  phone: text("phone"),
  /** As typed (trimmed at the ends only). */
  email: text("email"),
  /** "What they handle", one line. */
  handles: text("handles"),
  businessTag: businessTag("business_tag"),
  /** A day a person typed in. Nothing sets it by itself. */
  lastContacted: date("last_contacted", { mode: "string" }),
  /** Rich text document (editor JSON), stored verbatim; empty is null. */
  notes: jsonb("notes"),
  /** Plain-text copy of `notes`, for search. */
  notesText: text("notes_text").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by").references(() => users.id),
  /** Soft delete: a removed vendor is hidden but kept, and can be restored. */
  removedAt: ts("removed_at"),
  removedBy: uuid("removed_by").references(() => users.id),
});

export const orderStatus = pgEnum("order_status", ["not_started", "submitted", "confirmed"]);

/**
 * A date by which something has to be ordered from a vendor (inventory).
 * No prices. `statusAt` / `statusBy` say who set the current status and
 * when; the database writes them, never the app.
 */
export const orderDeadlines = pgTable(
  "order_deadlines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    vendorId: uuid("vendor_id")
      .notNull()
      .references(() => vendors.id),
    /** "What is being ordered", one line. */
    what: text("what").notNull(),
    /** The day the order has to be placed by. */
    dueDate: date("due_date", { mode: "string" }).notNull(),
    status: orderStatus("status").notNull().default("not_started"),
    statusAt: ts("status_at"),
    statusBy: uuid("status_by").references(() => users.id),
    businessTag: businessTag("business_tag"),
    /** Rich text document (editor JSON), stored verbatim; empty is null. */
    notes: jsonb("notes"),
    /** Plain-text copy of `notes`, for search. */
    notesText: text("notes_text").notNull().default(""),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /** Soft delete: hidden but kept, and can be restored. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [
    index("order_deadlines_due_idx").on(t.dueDate),
    index("order_deadlines_vendor_idx").on(t.vendorId),
  ],
);

export const quoteStatus = pgEnum("quote_status", ["requested", "received", "approved", "declined"]);

/**
 * A quote from a vendor for a project. Several quotes can be for the same
 * project (the same project text, capitals ignored): the app shows them
 * side by side. The amount is whole cents, never below zero, and may be
 * left empty (a quote that was asked for and has not come in yet).
 * "Approved" is a plain status word here, not an approval of official
 * text. `statusAt` / `statusBy` say who set the current status and when;
 * the database writes them, never the app. The business tag is required:
 * quotes of the two businesses have to be separable.
 */
export const quotes = pgTable(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** What the quote is for, one line. */
    project: text("project").notNull(),
    vendorId: uuid("vendor_id")
      .notNull()
      .references(() => vendors.id),
    /** US dollars as whole cents; empty while no amount is known. */
    amountCents: bigint("amount_cents", { mode: "bigint" }),
    /** The day the quote came in. */
    receivedOn: date("received_on", { mode: "string" }),
    /** The last day the vendor holds the price. */
    validUntil: date("valid_until", { mode: "string" }),
    /** When the work or delivery is planned. */
    workDate: date("work_date", { mode: "string" }),
    status: quoteStatus("status").notNull().default("requested"),
    statusAt: ts("status_at"),
    statusBy: uuid("status_by").references(() => users.id),
    businessTag: businessTag("business_tag").notNull(),
    /** One manual section the quote belongs with, if any. */
    sectionId: uuid("section_id").references(() => sections.id),
    /** Rich text document (editor JSON), stored verbatim; empty is null. */
    notes: jsonb("notes"),
    /** Plain-text copy of `notes`, for search. */
    notesText: text("notes_text").notNull().default(""),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /** Soft delete: hidden but kept, and can be restored. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [
    index("quotes_created_idx").on(t.createdAt),
    index("quotes_vendor_idx").on(t.vendorId),
    index("quotes_section_idx").on(t.sectionId),
  ],
);

export const paymentMethod = pgEnum("payment_method", ["check", "card", "cash", "bank_transfer", "other"]);

/**
 * A payment that was made. It is paid to either a vendor (a link, never a
 * copy of the vendor's name) or a name typed in (a permit office):
 * exactly one of `vendorId` and `paidTo`. The amount is whole cents, above
 * zero. It can name the quote it pays. The business tag is required:
 * payments of the two businesses have to be separable.
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The day the payment was made. */
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    vendorId: uuid("vendor_id").references(() => vendors.id),
    /** Who was paid, typed in, one line: only when it was not a vendor. */
    paidTo: text("paid_to"),
    /** US dollars as whole cents. */
    amountCents: bigint("amount_cents", { mode: "bigint" }).notNull(),
    method: paymentMethod("method").notNull(),
    /** What it was for, one line. */
    purpose: text("purpose"),
    businessTag: businessTag("business_tag").notNull(),
    /** The quote this payment pays, if any. */
    quoteId: uuid("quote_id").references(() => quotes.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /** Soft delete: hidden but kept, and can be restored. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [
    index("payments_paid_on_idx").on(t.paidOn),
    index("payments_vendor_idx").on(t.vendorId),
    index("payments_quote_idx").on(t.quoteId),
  ],
);

export const todoStatus = pgEnum("todo_status", ["open", "in_progress", "done"]);

/** In this order: the database sorts High before Normal before Low. */
export const todoPriority = pgEnum("todo_priority", ["high", "normal", "low"]);

/**
 * A to-do. It can be given to a person (`assignedTo`), have a due date, be
 * linked to one manual section, and keep the Daily Log note it was made
 * from (`sourceNoteId`, set when it is added and never changed).
 * `statusAt` / `statusBy` say who set the current status and when; the
 * database writes them, never the app. A to-do marked Done is not removed.
 */
export const todos = pgTable(
  "todos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** What has to be done, one line. */
    title: text("title").notNull(),
    /** Rich text document (editor JSON), stored verbatim; empty is null. */
    description: jsonb("description"),
    /** Plain-text copy of `description`, for search. */
    descriptionText: text("description_text").notNull().default(""),
    /** The person it is given to; empty is "Unassigned". */
    assignedTo: uuid("assigned_to").references(() => users.id),
    /** A day a person typed in; a to-do may have none. */
    dueDate: date("due_date", { mode: "string" }),
    status: todoStatus("status").notNull().default("open"),
    statusAt: ts("status_at"),
    statusBy: uuid("status_by").references(() => users.id),
    priority: todoPriority("priority").notNull().default("normal"),
    businessTag: businessTag("business_tag"),
    /** One manual section the to-do belongs with, if any. */
    sectionId: uuid("section_id").references(() => sections.id),
    /** The Daily Log note it was made from, if any. */
    sourceNoteId: uuid("source_note_id").references(() => notes.id),
    /** True when the AI made it (Phase 5). Always false until then. */
    byAi: boolean("by_ai").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /** Soft delete: hidden but kept, and can be restored. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [
    index("todos_due_idx").on(t.dueDate),
    index("todos_section_idx").on(t.sectionId),
    index("todos_source_note_idx").on(t.sourceNoteId),
  ],
);

export const milestoneStatus = pgEnum("milestone_status", ["not_started", "in_progress", "done"]);

/**
 * A milestone on the opening timeline. It can be tied to ONE record: a
 * to-do, an order deadline or a quote (at most one of the three `tied...`
 * columns is set). While it is tied it has no date and no status of its
 * own (`targetDate`, `status`, `statusAt` and `statusBy` are all empty):
 * the timeline shows the record's. While it is not tied, it has both a
 * date and a status. The database checks all of this.
 */
export const milestones = pgTable(
  "milestones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** What the milestone is, one line. */
    name: text("name").notNull(),
    /** Its own date; empty while it is tied to a record. */
    targetDate: date("target_date", { mode: "string" }),
    /** Its own status; empty while it is tied to a record. */
    status: milestoneStatus("status"),
    statusAt: ts("status_at"),
    statusBy: uuid("status_by").references(() => users.id),
    /** The person it is given to; empty is "Unassigned". */
    assignedTo: uuid("assigned_to").references(() => users.id),
    tiedTodoId: uuid("tied_todo_id").references(() => todos.id),
    tiedOrderId: uuid("tied_order_id").references(() => orderDeadlines.id),
    tiedQuoteId: uuid("tied_quote_id").references(() => quotes.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /** Soft delete: hidden but kept, and can be restored. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [
    index("milestones_target_idx").on(t.targetDate),
    index("milestones_tied_todo_idx").on(t.tiedTodoId),
    index("milestones_tied_order_idx").on(t.tiedOrderId),
    index("milestones_tied_quote_idx").on(t.tiedQuoteId),
  ],
);

/**
 * The kinds of file the documents library keeps. PDFs and the three kinds
 * of picture a browser draws (JPEG, PNG, WebP) are shown in the app; the
 * other five are kept and handed back as a download. Which kind a file is
 * comes from its first bytes when it is recorded (see src/lib/file-kinds.ts),
 * never from what a browser says about it.
 */
export const docKind = pgEnum("doc_kind", ["pdf", "jpeg", "png", "webp", "heic", "word", "excel", "csv", "text"]);

/**
 * A file in the documents library. The bytes themselves live in the file
 * store (src/lib/files.ts) under `storageKey`, a random name that never
 * changes; they are written once and kept byte for byte. `kind`,
 * `sizeBytes` and `storageKey` are set when the document is added and are
 * not among the columns the app may change. `createdBy` / `createdAt` are
 * who uploaded it and when. The name is one line and can be changed.
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** What the file is called, one line. It starts as the file's own name. */
    name: text("name").notNull(),
    kind: docKind("kind").notNull(),
    /** How many bytes the stored file has. */
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    /** Where the bytes are in the file store: 32 random characters. */
    storageKey: text("storage_key").notNull(),
    businessTag: businessTag("business_tag"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /** Soft delete: hidden everywhere it was attached, kept, and can be restored. */
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [uniqueIndex("documents_storage_key_unique").on(t.storageKey), index("documents_created_idx").on(t.createdAt)],
);

/**
 * Where a document is used: one row links it to exactly one of a manual
 * section, a Daily Log note, a quote, a payment or a proposal. The same
 * receipt on a payment and in a section is one document with two rows.
 *
 * Each row is one act of linking: who, and when. Taking a file off sets
 * `removedAt` / `removedBy` on that row, once; linking it there again adds
 * a new row (as `noteSections` does). A document has at most one live (not
 * taken off) row per subject.
 */
export const documentLinks = pgTable(
  "document_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id),
    sectionId: uuid("section_id").references(() => sections.id),
    noteId: uuid("note_id").references(() => notes.id),
    quoteId: uuid("quote_id").references(() => quotes.id),
    paymentId: uuid("payment_id").references(() => payments.id),
    proposalId: uuid("proposal_id").references(() => proposals.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    removedAt: ts("removed_at"),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => [
    index("document_links_document_idx").on(t.documentId),
    uniqueIndex("document_links_live_section_unique")
      .on(t.documentId, t.sectionId)
      .where(sql`${t.removedAt} is null`),
    uniqueIndex("document_links_live_note_unique")
      .on(t.documentId, t.noteId)
      .where(sql`${t.removedAt} is null`),
    uniqueIndex("document_links_live_quote_unique")
      .on(t.documentId, t.quoteId)
      .where(sql`${t.removedAt} is null`),
    uniqueIndex("document_links_live_payment_unique")
      .on(t.documentId, t.paymentId)
      .where(sql`${t.removedAt} is null`),
    uniqueIndex("document_links_live_proposal_unique")
      .on(t.documentId, t.proposalId)
      .where(sql`${t.removedAt} is null`),
    index("document_links_section_idx").on(t.sectionId),
    index("document_links_note_idx").on(t.noteId),
    index("document_links_quote_idx").on(t.quoteId),
    index("document_links_payment_idx").on(t.paymentId),
    index("document_links_proposal_idx").on(t.proposalId),
  ],
);

// ---------------------------------------------------------------------------
// Phase 5: what the AI did
// ---------------------------------------------------------------------------

/** What an AI action was: filing a note, making a to-do, making a proposal. */
export const aiActionKind = pgEnum("ai_action_kind", ["sort", "todo", "proposal"]);

/**
 * One row for each thing the AI did: what, when, from which note, for whom,
 * and what is needed to take it back. The key, what was sent to the AI and
 * what it answered are never stored. A row is added once; afterwards it can
 * only be marked undone, once. Nothing is deleted.
 */
export const aiActions = pgTable(
  "ai_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: aiActionKind("kind").notNull(),
    /** The note it came from (empty only for a draft made from a section's discussion). */
    noteId: uuid("note_id").references(() => notes.id),
    /** For a draft: the section whose discussion was used. */
    sectionId: uuid("section_id").references(() => sections.id),
    /** Kind "todo": the to-do that was made. */
    todoId: uuid("todo_id").references(() => todos.id),
    /** Kind "proposal": the proposal that was made. */
    proposalId: uuid("proposal_id").references(() => proposals.id),
    /** Kind "sort": `{ linkIds, tagSet }`, exactly what was added, which is what Undo may take back. Others: `{}`. */
    detail: jsonb("detail").notNull(),
    /** One plain sentence, as shown. */
    summary: text("summary").notNull(),
    /** The model that answered, or "fake". */
    model: text("model").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    /** The person the job ran for. */
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    undoneAt: ts("undone_at"),
    undoneBy: uuid("undone_by").references(() => users.id),
    /** One plain sentence saying what Undo did. */
    undoResult: text("undo_result"),
  },
  (t) => [
    index("ai_actions_note_idx").on(t.noteId),
    index("ai_actions_todo_idx").on(t.todoId),
    index("ai_actions_proposal_idx").on(t.proposalId),
    // A note is sorted by the AI once: two runs at the same moment cannot both apply.
    uniqueIndex("ai_actions_one_sort_per_note")
      .on(t.noteId)
      .where(sql`${t.kind} = 'sort'`),
  ],
);

// ---------------------------------------------------------------------------
// Phase 6: the Employee Handbook builder
// ---------------------------------------------------------------------------

/**
 * A saved handbook: which sections go in, in which order, under which
 * title. It holds no words of the manual: an export reads the official text
 * as it is at that moment. The sections are one list on the row on purpose:
 * a new order is one change of one row (the app's database role cannot
 * delete rows of a link table).
 */
export const handbookConfigs = pgTable("handbook_configs", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** One line, on the title page. */
  title: text("title").notNull(),
  /** The optional line under the title, one line. */
  subtitle: text("subtitle"),
  /** The chosen sections, in the handbook's own order. */
  sectionIds: uuid("section_ids").array().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by").references(() => users.id),
  /** Soft delete: a removed handbook is hidden but kept, and can be restored. */
  removedAt: ts("removed_at"),
  removedBy: uuid("removed_by").references(() => users.id),
});

// ---------------------------------------------------------------------------
// Phase 6: emails about what needs you, and the daily backup
// ---------------------------------------------------------------------------

/** The kinds of email the app sends about the manual (sign-in emails are not among them). */
export const noticeKind = pgEnum("notice_kind", ["proposal_waiting", "decided_alone", "todo_assigned", "digest"]);

/**
 * A person's own choice for one kind of email: on or off. There is a row
 * only once the person has chosen; no row means the usual choice for that
 * kind (see `src/lib/notices/choices.ts`).
 */
export const notificationChoices = pgTable(
  "notification_choices",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: noticeKind("kind").notNull(),
    isOn: boolean("is_on").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind] })],
);

/**
 * What was emailed, so that nothing is emailed twice: one row per person,
 * kind and thing (`key`: a proposal's id, a to-do's id with the change
 * that gave it, or the day of a morning email). It holds ids only: no
 * address, no words. Written by the sender, which acts for no signed-in
 * person; the app's limited role cannot read or write it.
 */
export const noticesSent = pgTable(
  "notices_sent",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: noticeKind("kind").notNull(),
    key: text("key").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    /** When a sender last took it to send. One that failed is taken again later. */
    claimedAt: ts("claimed_at").notNull().defaultNow(),
    /** How many times sending was tried (at most three). */
    attempts: integer("attempts").notNull().default(1),
    /** When the email service took it; null until then. */
    sentAt: ts("sent_at"),
  },
  (t) => [uniqueIndex("notices_sent_once").on(t.userId, t.kind, t.key)],
);

export const backupStatus = pgEnum("backup_status", ["running", "ok", "failed"]);

/**
 * One row per try at the daily backup: when, whether it worked, and how
 * much it held. `problem` is one of a few fixed sentences, never an
 * error's own text, a path or anything from the records. At most one run
 * per day is running or has worked (a unique index), so the daily call is
 * safe to make twice. Written with full access only; Owners read it in
 * Settings.
 */
export const backupRuns = pgTable(
  "backup_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The US Central day the backup is for. */
    day: date("day", { mode: "string" }).notNull(),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    status: backupStatus("status").notNull().default("running"),
    archiveName: text("archive_name"),
    bytes: bigint("bytes", { mode: "number" }),
    rowCount: integer("row_count"),
    fileCount: integer("file_count"),
    /** Uploaded files whose bytes could not be found, and so are not in the archive. */
    missingFiles: integer("missing_files"),
    problem: text("problem"),
  },
  (t) => [
    uniqueIndex("backup_runs_one_a_day")
      .on(t.day)
      .where(sql`${t.status} in ('running', 'ok')`),
    index("backup_runs_started_idx").on(t.startedAt),
  ],
);

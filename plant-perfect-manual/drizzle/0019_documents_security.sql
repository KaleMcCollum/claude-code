-- Database rules for operations records (Phase 4), fourth part: the
-- documents library and where each document is used. Everything here
-- follows step 0013, which holds the pieces every kind of record shares
-- (the permission, `one_line`, and the function that stamps who and when,
-- `records_who_and_when`).
--
-- The bytes of a file are not in the database: they are in the file store,
-- under a random name. A row in "documents" says what that file is called,
-- what kind of file it is, how big it is and where its bytes are.
--
-- What the database keeps for documents and their links, whatever the app
-- code does:
--  * anyone who can read may read them; only someone who may manage
--    records (Owners) can add a document, change it, link it or take it
--    off; nothing can be deleted;
--  * a document is added in your own name, at the real time, and not
--    already removed; who uploaded it and when never change, and neither
--    do its kind, its size and where its bytes are;
--  * "last changed by / at" are stamped here, whatever is sent;
--  * a document is removed in your own name, at the real time; when it is
--    restored, who removed it is cleared with it;
--  * a document has a name, on one line; its size is more than nothing and
--    at most 25 MB; the name of its bytes in the file store is 32 random
--    characters, and no two documents share it;
--  * a link ties one document to exactly one thing: a manual section, a
--    Daily Log note, a quote, a payment or a proposal, each a real one;
--  * a link is made in your own name, at the real time; it can only be
--    taken off, once, in your own name, and never changed in any other
--    way (linking again adds a new row); a document has at most one live
--    link to the same thing;
--  * a file cannot be taken off a proposal that has been decided.
--
-- This step changes no existing row, writes nothing into the activity log
-- and does not touch the proposals.
--
-- (This file is plain ASCII on purpose.)

-- -------------------------------------------------------------- documents

ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who uploaded it and when, its kind, its size and the name of
-- its bytes in the file store are not in the list of columns that can
-- change, so they never do.
GRANT SELECT, INSERT ON "documents" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("name", "business_tag", "updated_at", "updated_by", "removed_at", "removed_by")
  ON "documents" TO ppf_app;--> statement-breakpoint
CREATE POLICY documents_read ON "documents" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY documents_insert ON "documents" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL
  );--> statement-breakpoint
-- (An update policy with only USING applies it to the changed row as well.)
CREATE POLICY documents_update ON "documents" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'));--> statement-breakpoint

-- The name is required, and a line.
ALTER TABLE "documents" ADD CONSTRAINT documents_name_is_one_line
  CHECK ("name" <> '' AND public.one_line("name"));--> statement-breakpoint
-- A file has at least one byte and at most 25 MB (25 x 1024 x 1024 bytes).
ALTER TABLE "documents" ADD CONSTRAINT documents_size_in_range
  CHECK ("size_bytes" > 0 AND "size_bytes" <= 26214400);--> statement-breakpoint
-- The name of the bytes in the file store: 32 characters, each 0 to 9 or a
-- to f, made at random by the app. Never a path, never part of a file's
-- own name.
ALTER TABLE "documents" ADD CONSTRAINT documents_storage_key_is_random_name
  CHECK ("storage_key" ~ '^[0-9a-f]{32}$');--> statement-breakpoint
-- Removed means both when and who; not removed means neither.
ALTER TABLE "documents" ADD CONSTRAINT documents_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

CREATE TRIGGER documents_recent_time BEFORE INSERT ON "documents"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER documents_recent_removed_time BEFORE UPDATE ON "documents"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER documents_who_and_when BEFORE INSERT OR UPDATE ON "documents"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('A document', 'a document');--> statement-breakpoint

-- --------------------------------------------------------- document links

ALTER TABLE "document_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- Each row is one act of linking a document to something. Taking it off
-- again only sets removed_at / removed_by (the only columns that can be
-- updated); linking it again adds a new row. So who linked what, and when,
-- can never be rewritten. No DELETE.
GRANT SELECT, INSERT ON "document_links" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("removed_at", "removed_by") ON "document_links" TO ppf_app;--> statement-breakpoint
CREATE POLICY document_links_read ON "document_links" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
-- A new link is always live, and in your own name.
CREATE POLICY document_links_insert ON "document_links" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL AND removed_by IS NULL
  );--> statement-breakpoint
CREATE POLICY document_links_update ON "document_links" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'));--> statement-breakpoint

-- A link is to exactly one thing: a section, a note, a quote, a payment or
-- a proposal.
ALTER TABLE "document_links" ADD CONSTRAINT document_links_exactly_one_subject
  CHECK (num_nonnulls("section_id", "note_id", "quote_id", "payment_id", "proposal_id") = 1);--> statement-breakpoint
-- Taken off means both when and who; live means neither.
ALTER TABLE "document_links" ADD CONSTRAINT document_links_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

-- For the app's limited role: a link can only be taken off, once, in your
-- own name. It cannot be put back (linking again adds a new row) and the
-- time is stamped here, whatever is sent. Setup scripts and database
-- steps, which have full database access, are not bound.
CREATE FUNCTION public.document_links_take_off_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  acting_user uuid := public.app_user_id();
BEGIN
  IF current_user <> 'ppf_app' THEN
    RETURN NEW;
  END IF;
  IF OLD.removed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A link that was taken off cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF NEW.removed_at IS NULL OR NEW.removed_by IS DISTINCT FROM acting_user THEN
    RAISE EXCEPTION 'A file can only be taken off, in your own name' USING ERRCODE = '42501';
  END IF;
  NEW.removed_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- A file cannot be taken off a proposal that has been decided: the papers
-- a decision was made with stay with it. The proposal is locked while its
-- status is read, so a file cannot slip off in the very moment the
-- proposal is being approved, declined or withdrawn: whichever of the two
-- comes second sees what the first one did. This binds everyone, as "a
-- decided proposal never changes again" does. (It reads and locks the
-- proposal; it never changes it.) Its own error code lets the app say what
-- happened in plain words.
CREATE FUNCTION public.document_links_decided_proposal_keeps_files() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  current_status public.proposal_status;
BEGIN
  SELECT p.status INTO current_status
  FROM public.proposals p WHERE p.id = OLD.proposal_id
  FOR UPDATE;
  IF FOUND AND current_status <> 'open' THEN
    RAISE EXCEPTION 'A file cannot be taken off a proposal that has been decided'
      USING ERRCODE = 'PPF05';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER document_links_recent_time BEFORE INSERT ON "document_links"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER document_links_take_off_only BEFORE UPDATE ON "document_links"
  FOR EACH ROW EXECUTE FUNCTION public.document_links_take_off_only();--> statement-breakpoint
CREATE TRIGGER document_links_decided_proposal_keeps_files BEFORE UPDATE ON "document_links"
  FOR EACH ROW WHEN (OLD.proposal_id IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.document_links_decided_proposal_keeps_files();

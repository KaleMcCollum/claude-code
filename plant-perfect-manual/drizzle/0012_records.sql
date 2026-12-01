CREATE TYPE "public"."order_status" AS ENUM('not_started', 'submitted', 'confirmed');--> statement-breakpoint
CREATE TYPE "public"."records_kind" AS ENUM('orders', 'quotes', 'payments', 'vendors', 'timeline');--> statement-breakpoint
CREATE TABLE "order_deadlines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" uuid NOT NULL,
	"what" text NOT NULL,
	"due_date" date NOT NULL,
	"status" "order_status" DEFAULT 'not_started' NOT NULL,
	"status_at" timestamp with time zone,
	"status_by" uuid,
	"business_tag" "business_tag",
	"notes" jsonb,
	"notes_text" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"removed_at" timestamp with time zone,
	"removed_by" uuid
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text,
	"company" text,
	"phone" text,
	"email" text,
	"handles" text,
	"business_tag" "business_tag",
	"last_contacted" date,
	"notes" jsonb,
	"notes_text" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"removed_at" timestamp with time zone,
	"removed_by" uuid
);
--> statement-breakpoint
ALTER TABLE "sections" ADD COLUMN "records_home" "records_kind";--> statement-breakpoint
ALTER TABLE "order_deadlines" ADD CONSTRAINT "order_deadlines_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_deadlines" ADD CONSTRAINT "order_deadlines_status_by_users_id_fk" FOREIGN KEY ("status_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_deadlines" ADD CONSTRAINT "order_deadlines_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_deadlines" ADD CONSTRAINT "order_deadlines_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_deadlines" ADD CONSTRAINT "order_deadlines_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_deadlines_due_idx" ON "order_deadlines" USING btree ("due_date");--> statement-breakpoint
CREATE INDEX "order_deadlines_vendor_idx" ON "order_deadlines" USING btree ("vendor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sections_records_home_unique" ON "sections" USING btree ("records_home") WHERE "sections"."records_home" is not null;
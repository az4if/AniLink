CREATE TABLE IF NOT EXISTS "jikan_cache" (
	"mal_id" integer PRIMARY KEY NOT NULL,
	"raw_data" jsonb NOT NULL,
	"complete" boolean DEFAULT false NOT NULL,
	"page_count" integer DEFAULT 0 NOT NULL,
	"episode_count" integer DEFAULT 0 NOT NULL,
	"stale" boolean DEFAULT false NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "anime" ADD COLUMN "data_hash" text;--> statement-breakpoint
ALTER TABLE "anime" ADD COLUMN "changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "anime_changed_idx" ON "anime" USING btree ("changed_at","anidb_id");
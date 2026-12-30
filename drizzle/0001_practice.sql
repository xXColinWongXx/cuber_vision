DO $$
BEGIN
CREATE TABLE "practice_clock" (
	"owner" text PRIMARY KEY NOT NULL,
	"revision" bigint NOT NULL,
	"minute" integer NOT NULL,
	"requests" integer NOT NULL
);

CREATE TABLE "practice_receipt" (
	"owner" text NOT NULL,
	"token" uuid NOT NULL,
	"conflict" boolean NOT NULL,
	CONSTRAINT "practice_receipt_owner_token_pk" PRIMARY KEY("owner","token")
);

CREATE TABLE "practice_session" (
	"owner" text NOT NULL,
	"id" text NOT NULL,
	"token" uuid NOT NULL,
	"revision" bigint NOT NULL,
	"deleted" boolean NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "practice_session_owner_id_pk" PRIMARY KEY("owner","id"),
	CONSTRAINT "session_identity" CHECK ("practice_session"."data"->>'id' = "practice_session"."id" AND "practice_session"."revision" > 0)
);

CREATE TABLE "practice_solve" (
	"owner" text NOT NULL,
	"id" text NOT NULL,
	"token" uuid NOT NULL,
	"revision" bigint NOT NULL,
	"deleted" boolean NOT NULL,
	"parent" text NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "practice_solve_owner_id_pk" PRIMARY KEY("owner","id"),
	CONSTRAINT "solve_identity" CHECK ("practice_solve"."data"->>'id' = "practice_solve"."id" AND "practice_solve"."data"->>'sessionId' = "practice_solve"."parent" AND "practice_solve"."revision" > 0),
	CONSTRAINT "solve_result" CHECK ("practice_solve"."data"->>'penalty' IN ('none','+2','DNF') AND
    (jsonb_typeof("practice_solve"."data"->'rawMs') = 'null' OR ("practice_solve"."data"->>'rawMs')::bigint >= 0))
);

ALTER TABLE "practice_clock" ADD CONSTRAINT "practice_clock_owner_auth_user_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "practice_receipt" ADD CONSTRAINT "practice_receipt_owner_auth_user_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "practice_session" ADD CONSTRAINT "practice_session_owner_auth_user_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "practice_solve" ADD CONSTRAINT "practice_solve_owner_auth_user_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "practice_solve" ADD CONSTRAINT "practice_solve_owner_parent_practice_session_owner_id_fk" FOREIGN KEY ("owner","parent") REFERENCES "public"."practice_session"("owner","id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "practice_session_changes" ON "practice_session" USING btree ("owner","revision");
CREATE INDEX "practice_solve_changes" ON "practice_solve" USING btree ("owner","revision");
CREATE INDEX "practice_children" ON "practice_solve" USING btree ("owner","parent","deleted");
END $$;

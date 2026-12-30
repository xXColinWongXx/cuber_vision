import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { user } from "../auth/schema";
import type { Result } from "../../features/solves/practice";
import type { Header } from "../../features/solves/repository";

const owner = () => text().notNull().references(() => user.id, { onDelete: "cascade" });
const revision = () => bigint({ mode: "number" }).notNull();
const entity = () => ({
  owner: owner(), id: text().notNull(), token: uuid().notNull(), revision: revision(), deleted: boolean().notNull(),
});

export const clocks = pgTable("practice_clock", {
  owner: owner().primaryKey(), revision: revision(), minute: integer().notNull(), requests: integer().notNull(),
});

export const sessions = pgTable("practice_session", {
  ...entity(), data: jsonb().$type<Omit<Header, "count">>().notNull(),
}, t => [
  primaryKey({ columns: [t.owner, t.id] }),
  index("practice_session_changes").on(t.owner, t.revision),
  check("session_identity", sql`${t.data}->>'id' = ${t.id} AND ${t.revision} > 0`),
]);

export const solves = pgTable("practice_solve", {
  ...entity(), parent: text().notNull(), data: jsonb().$type<Result>().notNull(),
}, t => [
  primaryKey({ columns: [t.owner, t.id] }),
  foreignKey({ columns: [t.owner, t.parent], foreignColumns: [sessions.owner, sessions.id] }).onDelete("cascade"),
  index("practice_solve_changes").on(t.owner, t.revision),
  index("practice_children").on(t.owner, t.parent, t.deleted),
  check("solve_identity", sql`${t.data}->>'id' = ${t.id} AND ${t.data}->>'sessionId' = ${t.parent} AND ${t.revision} > 0`),
  check("solve_result", sql`${t.data}->>'penalty' IN ('none','+2','DNF') AND
    (jsonb_typeof(${t.data}->'rawMs') = 'null' OR (${t.data}->>'rawMs')::bigint >= 0)`),
]);

export const receipts = pgTable("practice_receipt", {
  owner: owner(), token: uuid().notNull(), conflict: boolean().notNull(),
}, t => [primaryKey({ columns: [t.owner, t.token] })]);

import type { Header } from "./repository";
import type { Result } from "./practice";

export const batchSize = 200;
export const byteLimit = 1024 * 1024;
export type Mutation =
  | { kind: "session" | "rename"; data: Header }
  | { kind: "solve" | "edit"; data: Result }
  | { kind: "drop" | "remove" | "restore"; data: { id: string } };
export type Operation = Mutation & { token: string; base: string | null };
export type Batch = { owner: string; cursor: number; operations: Operation[] };
type Change<T> = { revision: number; token: string; deleted: boolean; data: T };
export type Page = {
  acknowledged: string[];
  cursor: number; more: boolean; conflict: boolean;
  sessions: Change<Omit<Header, "count">>[];
  solves: Change<Result>[];
};

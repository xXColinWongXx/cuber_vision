import type { Result, Scramble, Session } from "./practice";
import type { Method } from "../timer/engine";

export type Preferences = { method: Method; inspection: boolean; diagram: boolean };
export type Workspace = {
  activeId: string;
  current: Scramble | null;
  previous: Scramble | null;
  preferences: Preferences;
};
export type Header = Omit<Session, "solves">;
export type Library = Workspace & { sessions: Session[] };
export type Change = {
  workspace: Workspace;
  session?: Header;
  previousName?: string;
  previousPenalty?: Result["penalty"];
  created?: boolean;
  deletionToken?: string;
  removeSession?: string;
  confirmedSolves?: string[];
  insert?: Result;
  edit?: Result;
  remove?: string;
};
export interface PracticeRepository {
  cloud?: import("./sync").CloudRepository;
  open(): Promise<Library | null>;
  history(session: Header): Promise<Result[]>;
  commit(change: Change): Promise<void>;
  replace(library: Library): Promise<void>;
  close(): void;
}

export function header({ id, name, puzzle, createdAt, updatedAt, count }: Session): Header {
  return { id, name, puzzle, createdAt, updatedAt, count };
}

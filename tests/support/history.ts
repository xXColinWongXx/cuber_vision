import type { Library } from "../../src/features/solves/repository";

export function fixture(count: number): Library {
  const date = "2026-01-02T03:04:05.000Z";
  return {
    activeId: "practice",
    preferences: { method: "keyboard", inspection: false, diagram: false },
    current: { puzzle: "333", text: "F D" }, previous: { puzzle: "333", text: "R U" },
    sessions: [{ id: "practice", name: ' =SUM(1,2)"', puzzle: "333", createdAt: date, updatedAt: date, count,
      solves: Array.from({ length: count }, (_, position) => ({
        id: "solve-" + position, sessionId: "practice", puzzle: "333", position, scramble: "R U", generator: "cubing@0.66.1",
        rawMs: 10000 + position, penalty: position ? "none" : "+2", valid: true, method: "keyboard", detection: null,
        createdAt: date, completedAt: date, updatedAt: date, inspectionMs: 15001, inspectionPenalty: "+2", source: "completed",
      })) }],
  };
}

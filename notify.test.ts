import { expect, test } from "bun:test";
import {
	contextNote,
	contextStep,
	costFromEntries,
	describeContext,
	describeCost,
	initialState,
	planLines,
} from "./notify.ts";

test("plan lines: every window with its reset; never account spend", () => {
	const lines = planLines("anthropic", {
		windows: [
			{ label: "5h", name: "5-hour session", percent: 21.4, resetsAt: new Date("2026-12-16T17:00:00Z") },
			{ label: "7d", name: "weekly, all models", percent: 3 },
		],
		extra: { enabled: true, spent: "$10000.00" },
	});
	expect(lines).toEqual([
		"anthropic 5-hour session: 21% used, resets 2026-12-16T17:00:00.000Z",
		"anthropic weekly, all models: 3% used",
	]);
});

test("session cost: own and subagent usage", () => {
	const entries = [
		{ type: "message", message: { role: "user" } },
		{ type: "message", message: { role: "assistant", usage: { cost: { total: 0.5 } } } },
		{ type: "usage", kind: "cache_warm", usage: { cost: { total: 0.25 } } },
		{ type: "usage", kind: "subagent", usage: { cost: { total: 2 } } },
		{ type: "message", message: { role: "assistant", usage: { cost: { total: Number.NaN } } } },
	];
	const cost = costFromEntries(entries);
	expect(cost).toEqual({ own: 0.75, subagents: 2 });
	expect(describeCost(cost)).toBe(
		"this pi session has cost $2.75 so far ($0.75 own, $2.00 by subagents it started)",
	);
	expect(describeCost({ own: 0.4, subagents: 0 })).toBe("this pi session has cost $0.40 so far");
});

test("context notes from 200K, every 100K, again after compaction", () => {
	const s = initialState();
	expect([0, 199_999, 200_000, 299_999, 300_000, 1_050_000].map(contextStep)).toEqual([
		0, 0, 200_000, 200_000, 300_000, 1_000_000,
	]);
	expect(contextNote(s, 150_000, 1_000_000)).toBeUndefined();
	expect(contextNote(s, 212_000, 1_000_000)).toBe("context 212K tokens (21% of 1000K); passed 200K");
	expect(contextNote(s, 250_000, 1_000_000)).toBeUndefined();
	expect(contextNote(s, 301_000)).toBe("context 301K tokens; passed 300K");
	expect(contextNote(s, 40_000)).toBeUndefined(); // Compaction.
	expect(contextNote(s, 205_000)).toContain("passed 200K");
	expect(describeContext(80_000, 200_000)).toBe("context 80K tokens (40% of 200K)");
});

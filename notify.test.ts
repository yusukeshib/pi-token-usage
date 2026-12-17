import { expect, test } from "bun:test";
import {
	contextNote,
	contextStep,
	costFromEntries,
	costNote,
	costStep,
	describeContext,
	describeCost,
	initialState,
	percentStep,
	planNotes,
} from "./notify.ts";
import type { PlanUsage } from "./usage.ts";

const reset1 = new Date("2026-12-16T17:00:00Z");
const reset2 = new Date("2026-12-16T22:00:00Z");
const plan = (percent: number, resetsAt = reset1): PlanUsage => ({
	windows: [{ label: "5h", name: "5-hour session", percent, resetsAt }],
	extra: { enabled: true, spent: "$10000.00" },
});

test("percent steps: every 10% below 80%, every 5% from 80%", () => {
	expect([0, 9.9, 10, 79.9, 80, 84.9, 85, 99, 100, 120].map(percentStep)).toEqual([
		0, 0, 10, 70, 80, 80, 85, 95, 100, 100,
	]);
});

test("cost steps follow 1-2-5", () => {
	expect([0, 0.99, 1, 1.9, 2, 4.99, 5, 10, 19, 20, 50, 120].map(costStep)).toEqual([
		0, 0, 1, 1, 2, 2, 5, 10, 10, 20, 50, 100,
	]);
});

test("plan notes: baseline, steps, warnings, reset; never account spend", () => {
	const s = initialState();
	expect(planNotes(s, "anthropic", plan(12))).toEqual([]);
	expect(planNotes(s, "anthropic", plan(19))).toEqual([]);
	expect(planNotes(s, "anthropic", plan(21))).toEqual([
		"anthropic 5-hour session: 21% used, resets 2026-12-16T17:00:00.000Z",
	]);
	expect(planNotes(s, "anthropic", plan(83))).toHaveLength(1);
	expect(planNotes(s, "anthropic", plan(84))).toEqual([]);
	expect(planNotes(s, "anthropic", plan(86))).toHaveLength(1);
	const [note] = planNotes(s, "anthropic", plan(1, reset2));
	expect(note).toContain("the window reset");
	expect(note).not.toContain("10000");
	// Another provider has its own baseline; one already high is reported at once.
	expect(planNotes(s, "openai-codex", plan(91))).toHaveLength(1);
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

test("cost notes once per step", () => {
	const s = initialState();
	expect(costNote(s, { own: 0.9, subagents: 0 })).toBeUndefined();
	expect(costNote(s, { own: 0.5, subagents: 0.6 })).toContain("passed $1");
	expect(costNote(s, { own: 1.5, subagents: 0 })).toBeUndefined();
	expect(costNote(s, { own: 1, subagents: 4 })).toContain("passed $5");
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

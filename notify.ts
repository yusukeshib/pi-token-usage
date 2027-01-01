/**
 * When to tell the agent about its usage, and the session cost the
 * `token_usage` tool reports. Pure functions, so the extension only feeds
 * observations in and delivers the returned notes.
 *
 * Only the context length triggers a note: when the context passes 200K
 * tokens, or the configured `compactAt`, and every full 100K after that. After
 * compaction the level drops, so later steps are noted again. The note also carries the plan usage of the
 * current provider and the session cost; neither triggers a note itself.
 */
import type { PlanUsage } from "./usage.ts";

/** `anthropic 5-hour session: 21% used, resets 2026-12-16T17:00:00.000Z` per window. */
export function planLines(provider: string, usage: PlanUsage): string[] {
	return usage.windows.map((w) => {
		const resets = w.resetsAt ? `, resets ${w.resetsAt.toISOString()}` : "";
		return `${provider} ${w.name}: ${Math.round(w.percent)}% used${resets}`;
	});
}

export type NotifyState = {
	contextStep: number;
};

export function initialState(): NotifyState {
	return { contextStep: 0 };
}

export const CONTEXT_FIRST_STEP = 200_000;
export const CONTEXT_STEP = 100_000;

/** 0 below `first`, then `first` and every full 100K above it: 200K, 300K, ... or 150K, 200K, 300K, ... */
export function contextStep(tokens: number, first = CONTEXT_FIRST_STEP): number {
	if (!(tokens >= first)) return 0;
	return Math.max(first, Math.floor(tokens / CONTEXT_STEP) * CONTEXT_STEP);
}

const k = (tokens: number) => `${Math.round(tokens / 1000)}K`;

/** `context 212K tokens (21% of 1000K)`. */
export function describeContext(tokens: number, contextWindow?: number): string {
	const share = contextWindow ? ` (${Math.round((tokens / contextWindow) * 100)}% of ${k(contextWindow)})` : "";
	return `context ${k(tokens)} tokens${share}`;
}

/**
 * A note when the context entered a higher step; a lower level (compaction) only lowers the baseline.
 * With `compactAt` configured the note says what to do, so the agent needs no rule about it.
 */
export function contextNote(
	state: NotifyState,
	tokens: number,
	contextWindow?: number,
	compactAt?: number,
): string | undefined {
	const step = contextStep(tokens, compactAt);
	const prev = state.contextStep;
	state.contextStep = step;
	if (step <= prev) return undefined;
	const passed = `${describeContext(tokens, contextWindow)}; passed ${k(step)}`;
	if (compactAt === undefined) return passed;
	return `${passed}; this work is set to compact at ${k(compactAt)}: compact at the next natural boundary, whatever higher limit other instructions name`;
}

/** Cost of a pi session: its own model calls and the subagents it started. */
export type SessionCost = { own: number; subagents: number };

const finite = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0);

/**
 * Sums session entries: assistant messages and usage entries count as the
 * session's own, except usage entries of kind `subagent`, which babysit (and
 * similar extensions) append for agents the session started.
 */
export function costFromEntries(entries: readonly unknown[]): SessionCost {
	const total: SessionCost = { own: 0, subagents: 0 };
	for (const raw of entries) {
		const entry = raw as {
			type?: string;
			kind?: string;
			usage?: { cost?: { total?: unknown } };
			message?: { role?: string; usage?: { cost?: { total?: unknown } } };
		};
		if (entry.type === "message" && entry.message?.role === "assistant") {
			total.own += finite(entry.message.usage?.cost?.total);
		} else if (entry.type === "usage") {
			const cost = finite(entry.usage?.cost?.total);
			if (entry.kind === "subagent") total.subagents += cost;
			else total.own += cost;
		}
	}
	return total;
}

/** `this pi session has cost $3.20 so far ($1.10 own, $2.10 by subagents it started)`. */
export function describeCost(cost: SessionCost): string {
	const sum = cost.own + cost.subagents;
	const split = cost.subagents > 0
		? ` ($${cost.own.toFixed(2)} own, $${cost.subagents.toFixed(2)} by subagents it started)`
		: "";
	return `this pi session has cost $${sum.toFixed(2)} so far${split}`;
}

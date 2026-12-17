/**
 * When to tell the agent about its usage. Pure state transitions, so the
 * extension only feeds observations in and delivers the returned notes.
 *
 * - Plan windows: a note when a window enters a new step (every 10% below
 *   80%, every 5% from 80%) or resets. The first observation of a window only
 *   sets the baseline unless it is already at 80% or more.
 * - Session cost: a note when the cost of this pi session crosses a step of
 *   $1, $2, $5, $10, $20, $50, ...
 *
 * - Context length: a note when the context passes 200K tokens and every
 *   100K after that. After compaction the level drops, so later steps are
 *   noted again.
 *
 * Account-wide numbers (pay-per-use spend, extra usage on/off) are never
 * notified: the agent cannot act on them.
 */
import type { PlanUsage } from "./usage.ts";

export const WARN_PERCENT = 80;

/** The step a percentage is in: 0, 10, ..., 70, then 80, 85, 90, 95, 100. */
export function percentStep(percent: number): number {
	const p = Math.max(0, Math.min(100, percent));
	if (p < WARN_PERCENT) return Math.floor(p / 10) * 10;
	return Math.min(100, WARN_PERCENT + Math.floor((p - WARN_PERCENT) / 5) * 5);
}

/** The highest cost step at or below `cost`: 1, 2, 5, 10, 20, 50, ...; 0 below $1. */
export function costStep(cost: number): number {
	if (!(cost >= 1)) return 0;
	const base = 10 ** Math.floor(Math.log10(cost));
	for (const m of [5, 2, 1]) if (cost >= m * base) return m * base;
	return base;
}

type WindowState = { step: number; resetsAt?: number };

export type NotifyState = {
	windows: Map<string, WindowState>;
	costStep: number;
	contextStep: number;
};

export function initialState(): NotifyState {
	return { windows: new Map(), costStep: 0, contextStep: 0 };
}

export const CONTEXT_FIRST_STEP = 200_000;
export const CONTEXT_STEP = 100_000;

/** 0 below 200K tokens, then 200K, 300K, 400K, ... */
export function contextStep(tokens: number): number {
	if (!(tokens >= CONTEXT_FIRST_STEP)) return 0;
	return Math.floor(tokens / CONTEXT_STEP) * CONTEXT_STEP;
}

const k = (tokens: number) => `${Math.round(tokens / 1000)}K`;

/** `context 212K tokens (21% of 1000K)`. */
export function describeContext(tokens: number, contextWindow?: number): string {
	const share = contextWindow ? ` (${Math.round((tokens / contextWindow) * 100)}% of ${k(contextWindow)})` : "";
	return `context ${k(tokens)} tokens${share}`;
}

/** A note when the context entered a higher step; a lower level (compaction) only lowers the baseline. */
export function contextNote(state: NotifyState, tokens: number, contextWindow?: number): string | undefined {
	const step = contextStep(tokens);
	const prev = state.contextStep;
	state.contextStep = step;
	if (step <= prev) return undefined;
	return `${describeContext(tokens, contextWindow)}; passed ${k(step)}`;
}

/** Notes for the windows of a fresh plan usage reading, `provider`-scoped. */
export function planNotes(state: NotifyState, provider: string, usage: PlanUsage): string[] {
	const notes: string[] = [];
	for (const w of usage.windows) {
		const key = `${provider}:${w.label}`;
		const step = percentStep(w.percent);
		const resetsAt = w.resetsAt?.getTime();
		const prev = state.windows.get(key);
		state.windows.set(key, { step, resetsAt });
		const resets = w.resetsAt ? `, resets ${w.resetsAt.toISOString()}` : "";
		const line = `${provider} ${w.name}: ${Math.round(w.percent)}% used${resets}`;
		if (!prev) {
			if (step >= WARN_PERCENT) notes.push(line);
		} else if (step > prev.step) {
			notes.push(line);
		} else if (step < prev.step && resetsAt !== prev.resetsAt) {
			notes.push(`${line} (the window reset)`);
		}
	}
	return notes;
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

/** A note when the session cost, subagents included, crossed a new step. */
export function costNote(state: NotifyState, cost: SessionCost): string | undefined {
	const step = costStep(cost.own + cost.subagents);
	if (step <= state.costStep) return undefined;
	state.costStep = step;
	return `${describeCost(cost)}; passed $${step}`;
}

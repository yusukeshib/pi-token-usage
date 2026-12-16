/**
 * Provider-neutral plan usage and its two renderings: the one-line footer
 * status and the plain-text answer of the `token_usage` tool.
 */

/** One rate-limit window of a subscription plan. */
export type Window = {
	/** Short label in the footer, e.g. `5h`, `7d`, `7d Opus`. */
	label: string;
	/** Longer name in the tool answer, e.g. `5-hour session`. */
	name: string;
	/** Percent of the window used, 0-100. */
	percent: number;
	resetsAt?: Date;
	/** The provider flags this window as near or at its limit. */
	warn?: boolean;
	/** Shown in the footer only once in use (model- or feature-scoped limits). */
	optional?: boolean;
};

export type PlanUsage = {
	/** Plan name when the provider reports one, e.g. `pro`. */
	plan?: string;
	windows: Window[];
	/** Pay-per-use billing beyond the plan limits; undefined when the provider does not say. */
	extra?: { enabled: boolean; spent?: string };
	/** Further lines for the tool answer, e.g. a credit balance. */
	notes?: string[];
};

/** A non-2xx response; `retryAfterMs` comes from a `Retry-After` header. */
export class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly retryAfterMs?: number,
	) {
		super(`HTTP ${status}`);
		this.name = "HttpError";
	}

	static from(res: Response, now: number = Date.now()): HttpError {
		return new HttpError(res.status, parseRetryAfter(res.headers.get("retry-after"), now));
	}
}

/** `Retry-After` as delay seconds or an HTTP date, in milliseconds from `now`. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
	if (!value) return undefined;
	const seconds = Number(value);
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const date = Date.parse(value);
	return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export type Lookup =
	| { kind: "unsupported" | "no_auth" | "api_key" }
	/** `error` is set when the latest request failed and `usage` is the last good one. */
	| { kind: "usage"; usage: PlanUsage; fetchedAt: number; error?: string }
	| { kind: "error"; error: string };

/** ` (14:59)` for today, ` (Sat 17:59)` otherwise; empty without a time. */
export function formatReset(date: Date | undefined, now: Date = new Date()): string {
	if (!date || Number.isNaN(date.getTime())) return "";
	const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
	const sameDay = date.toDateString() === now.toDateString();
	return ` (${sameDay ? "" : `${date.toLocaleDateString([], { weekday: "short" })} `}${time})`;
}

/** `5h` for 18000 seconds, `7d` for 604800; whole days, else whole hours, else minutes. */
export function windowLabel(seconds: number): string {
	if (seconds > 0 && seconds % 86_400 === 0) return `${seconds / 86_400}d`;
	if (seconds > 0 && seconds % 3_600 === 0) return `${seconds / 3_600}h`;
	return `${Math.round(seconds / 60)}m`;
}

/** `5-hour`, `7-day`, `30-minute`. */
export function windowName(seconds: number): string {
	if (seconds > 0 && seconds % 86_400 === 0) return `${seconds / 86_400}-day`;
	if (seconds > 0 && seconds % 3_600 === 0) return `${seconds / 3_600}-hour`;
	return `${Math.round(seconds / 60)}-minute`;
}

export function formatMoney(amount: { amount_minor?: number; currency?: string; exponent?: number }): string {
	const value = (amount.amount_minor ?? 0) / 10 ** (amount.exponent ?? 2);
	try {
		return value.toLocaleString("en-US", { style: "currency", currency: amount.currency ?? "USD" });
	} catch {
		return `${value.toFixed(2)} ${amount.currency ?? ""}`.trim();
	}
}

/** The footer text, e.g. `[5h] 12% (14:59) · [7d] 3% (Sat 17:59)`. */
export function formatStatus(usage: PlanUsage, now: Date = new Date()): string {
	if (usage.windows.length > 0) {
		const shown = usage.windows.filter((w) => !w.optional || w.percent > 0 || w.warn);
		const parts = shown.map(
			(w) => `${w.warn ? "⚠" : ""}[${w.label}] ${Math.round(w.percent)}%${formatReset(w.resetsAt, now)}`,
		);
		if (usage.extra?.enabled) parts.push("extra on");
		return parts.join(" · ");
	}
	if (usage.extra?.enabled) return `pay-per-use${usage.extra.spent ? ` ${usage.extra.spent}` : ""}`;
	return "no plan limits";
}

/** The tool answer: plain lines an agent can read without the raw JSON. */
export function describe(provider: string, result: Lookup): string {
	switch (result.kind) {
		case "unsupported":
			return `${provider}: plan usage is not supported for this provider (supported: anthropic, openai-codex).`;
		case "no_auth":
			return `${provider}: not signed in.`;
		case "api_key":
			return `${provider}: API key, billed pay-per-use; no plan limits.`;
		case "error":
			return `${provider}: usage lookup failed (${result.error}).`;
	}
	const { usage } = result;
	const plan = usage.plan ? `, plan ${usage.plan}` : "";
	const stale = result.error ? `, stale: the latest lookup failed (${result.error})` : "";
	const lines = [`${provider}${plan} (as of ${new Date(result.fetchedAt).toISOString()}${stale}):`];
	if (usage.windows.length === 0) lines.push("No plan limits.");
	for (const w of usage.windows) {
		const resets = w.resetsAt ? w.resetsAt.toISOString() : "unknown";
		lines.push(`- ${w.name}: ${w.percent}% used, resets ${resets}${w.warn ? ", near or at its limit" : ""}`);
	}
	if (usage.extra?.enabled) {
		lines.push(`Extra usage (pay-per-use) is enabled${usage.extra.spent ? `; used ${usage.extra.spent}` : ""}.`);
	} else if (usage.extra) {
		lines.push("Extra usage is disabled: requests stop at a limit until it resets.");
	}
	lines.push(...(usage.notes ?? []));
	return lines.join("\n");
}

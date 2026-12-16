/**
 * Claude subscription usage: the endpoint Claude Code's `/usage` reads
 * (`/api/oauth/usage`, undocumented), for `anthropic` and `anthropic-*`
 * providers signed in with OAuth.
 */
import { formatMoney, type PlanUsage, type Window } from "./usage.ts";

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

export type AnthropicLimit = {
	kind?: string;
	percent?: number;
	severity?: string;
	resets_at?: string | null;
	is_active?: boolean;
	scope?: { model?: { display_name?: string | null } | null } | null;
};

export type AnthropicUsage = {
	limits?: AnthropicLimit[] | null;
	extra_usage?: { is_enabled?: boolean } | null;
	spend?: {
		enabled?: boolean;
		used?: { amount_minor?: number; currency?: string; exponent?: number } | null;
	} | null;
};

export function isAnthropic(provider: string): boolean {
	return provider === "anthropic" || provider.startsWith("anthropic-");
}

/** OAuth access tokens of a Claude subscription; anything else is an API key. */
export function isAnthropicOAuthToken(token: string): boolean {
	return token.startsWith("sk-ant-oat");
}

function toWindow(limit: AnthropicLimit): Window {
	const model = limit.scope?.model?.display_name ?? "model";
	const [label, name] =
		limit.kind === "session"
			? ["5h", "5-hour session"]
			: limit.kind === "weekly_all"
				? ["7d", "weekly, all models"]
				: limit.kind === "weekly_scoped"
					? [`7d ${model}`, `weekly, ${model}`]
					: [limit.kind ?? "?", limit.kind ?? "unknown limit"];
	const resetsAt = limit.resets_at ? new Date(limit.resets_at) : undefined;
	return {
		label,
		name,
		percent: limit.percent ?? 0,
		resetsAt: resetsAt && !Number.isNaN(resetsAt.getTime()) ? resetsAt : undefined,
		warn: !!limit.severity && limit.severity !== "normal",
		// Scoped weekly limits only matter once they are in use.
		optional: limit.kind === "weekly_scoped" && !limit.is_active,
	};
}

export function normalizeAnthropic(raw: AnthropicUsage): PlanUsage {
	const used = raw.spend?.used;
	const windows = (raw.limits ?? []).map(toWindow);
	// Without plan limits, an enabled spend also means pay-per-use billing.
	const enabled = !!(raw.extra_usage?.is_enabled || (windows.length === 0 && raw.spend?.enabled));
	return {
		windows,
		extra: { enabled, spent: enabled && used ? formatMoney(used) : undefined },
	};
}

export async function fetchAnthropic(token: string): Promise<unknown> {
	const res = await fetch(USAGE_URL, {
		headers: {
			Authorization: `Bearer ${token}`,
			"anthropic-beta": "oauth-2025-04-20",
			"Content-Type": "application/json",
		},
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return res.json();
}

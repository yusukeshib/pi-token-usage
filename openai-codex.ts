/**
 * ChatGPT plan usage for Codex: the endpoint the Codex CLI's `/status` reads
 * (`/backend-api/wham/usage`, undocumented), for `openai-codex` and
 * `openai-codex-*` providers signed in with a ChatGPT account.
 */
import { type PlanUsage, type Window, windowLabel, windowName } from "./usage.ts";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const JWT_CLAIM = "https://api.openai.com/auth";
/** Percent from which a window is flagged as near its limit. */
const WARN_PERCENT = 90;

export type CodexWindow = {
	used_percent?: number;
	limit_window_seconds?: number;
	reset_after_seconds?: number;
	reset_at?: number;
};

export type CodexRateLimit = {
	allowed?: boolean;
	limit_reached?: boolean;
	primary_window?: CodexWindow | null;
	secondary_window?: CodexWindow | null;
};

export type CodexUsage = {
	plan_type?: string;
	rate_limit?: CodexRateLimit | null;
	credits?: { has_credits?: boolean; unlimited?: boolean; balance?: string | null } | null;
	additional_rate_limits?: { limit_name?: string; metered_feature?: string; rate_limit?: CodexRateLimit | null }[] | null;
};

export function isOpenAICodex(provider: string): boolean {
	return provider === "openai-codex" || provider.startsWith("openai-codex-");
}

/** The ChatGPT account id in a Codex OAuth access token, or undefined for anything else. */
export function codexAccountId(token: string): string | undefined {
	const parts = token.split(".");
	if (parts.length !== 3) return undefined;
	try {
		const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
		const id = payload?.[JWT_CLAIM]?.chatgpt_account_id;
		return typeof id === "string" && id ? id : undefined;
	} catch {
		return undefined;
	}
}

function toWindows(limit: CodexRateLimit | null | undefined, scope?: string): Window[] {
	const windows: Window[] = [];
	for (const w of [limit?.primary_window, limit?.secondary_window]) {
		if (!w) continue;
		const seconds = w.limit_window_seconds ?? 0;
		const percent = w.used_percent ?? 0;
		windows.push({
			label: scope ? `${windowLabel(seconds)} ${scope}` : windowLabel(seconds),
			name: scope ? `${windowName(seconds)} window, ${scope}` : `${windowName(seconds)} window`,
			percent,
			resetsAt: w.reset_at ? new Date(w.reset_at * 1000) : undefined,
			warn: percent >= WARN_PERCENT || (!!limit?.limit_reached && percent >= 100),
			optional: !!scope,
		});
	}
	return windows;
}

export function normalizeOpenAICodex(raw: CodexUsage): PlanUsage {
	const windows = toWindows(raw.rate_limit);
	for (const extra of raw.additional_rate_limits ?? []) {
		windows.push(...toWindows(extra.rate_limit, extra.limit_name ?? extra.metered_feature ?? "other"));
	}
	const notes: string[] = [];
	const credits = raw.credits;
	if (credits?.unlimited) notes.push("Credits: unlimited.");
	else if (credits?.has_credits) notes.push(`Credits balance: ${credits.balance ?? "unknown"}.`);
	return { plan: raw.plan_type, windows, notes };
}

export async function fetchOpenAICodex(token: string, accountId: string): Promise<unknown> {
	const res = await fetch(USAGE_URL, {
		headers: {
			Authorization: `Bearer ${token}`,
			"chatgpt-account-id": accountId,
			originator: "pi",
			Accept: "application/json",
		},
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return res.json();
}

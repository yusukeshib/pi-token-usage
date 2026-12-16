import { expect, test } from "bun:test";
import { isAnthropic, isAnthropicOAuthToken, normalizeAnthropic } from "./anthropic.ts";
import { codexAccountId, isOpenAICodex, normalizeOpenAICodex } from "./openai-codex.ts";
import { afterFailure, afterSuccess, CLAIM_MS, claim, INTERVAL_MS, isDue, MAX_BACKOFF_MS } from "./schedule.ts";
import { describe, formatReset, formatStatus, parseRetryAfter, windowLabel, windowName } from "./usage.ts";

const now = new Date(2026, 11, 16, 9, 0); // Wed 16 Dec 2026, 09:00 local time.
const today = new Date(2026, 11, 16, 14, 59);
const later = new Date(2026, 11, 19, 17, 59);
const reset = (d: Date) => formatReset(d, now);

test("provider detection", () => {
	expect(isAnthropic("anthropic")).toBe(true);
	expect(isAnthropic("anthropic-personal")).toBe(true);
	expect(isAnthropic("anthropicx")).toBe(false);
	expect(isOpenAICodex("openai-codex")).toBe(true);
	expect(isOpenAICodex("openai-codex-work")).toBe(true);
	expect(isOpenAICodex("openai")).toBe(false);
	expect(isAnthropicOAuthToken("sk-ant-oat01-x")).toBe(true);
	expect(isAnthropicOAuthToken("sk-ant-api03-x")).toBe(false);
});

test("formatReset shows the weekday only on another day", () => {
	expect(reset(today)).toMatch(/^ \(14:59\)$/);
	expect(reset(later)).toMatch(/^ \(\S+ 17:59\)$/);
	expect(formatReset(undefined, now)).toBe("");
});

test("window labels", () => {
	expect(windowLabel(18_000)).toBe("5h");
	expect(windowLabel(604_800)).toBe("7d");
	expect(windowLabel(900)).toBe("15m");
	expect(windowName(18_000)).toBe("5-hour");
	expect(windowName(604_800)).toBe("7-day");
});

test("Anthropic plan limits", () => {
	const usage = normalizeAnthropic({
		limits: [
			{ kind: "session", percent: 12.4, severity: "normal", resets_at: today.toISOString() },
			{ kind: "weekly_all", percent: 3, severity: "warning", resets_at: later.toISOString() },
			{ kind: "weekly_scoped", percent: 0, scope: { model: { display_name: "Opus" } } },
		],
		extra_usage: { is_enabled: false },
	});
	expect(formatStatus(usage, now)).toBe(`[5h] 12%${reset(today)} · ⚠[7d] 3%${reset(later)}`);
	const text = describe("anthropic", { kind: "usage", usage, fetchedAt: 0 });
	expect(text).toContain("- weekly, Opus: 0% used, resets unknown");
	expect(text).toContain("Extra usage is disabled");
});

test("Anthropic scoped limit in use and extra usage", () => {
	const usage = normalizeAnthropic({
		limits: [{ kind: "weekly_scoped", percent: 40, scope: { model: { display_name: "Opus" } } }],
		extra_usage: { is_enabled: true },
	});
	expect(formatStatus(usage, now)).toBe("[7d Opus] 40% · extra on");
});

test("Anthropic pay-per-use without plan limits", () => {
	const usage = normalizeAnthropic({
		limits: [],
		spend: { enabled: true, used: { amount_minor: 1234, currency: "USD", exponent: 2 } },
	});
	expect(formatStatus(usage, now)).toBe("pay-per-use $12.34");
});

test("Codex account id from the token", () => {
	const payload = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } }),
	).toString("base64url");
	expect(codexAccountId(`h.${payload}.s`)).toBe("acct-1");
	expect(codexAccountId("sk-proj-abc")).toBeUndefined();
	expect(codexAccountId("a.b.c")).toBeUndefined();
});

test("ChatGPT plan windows", () => {
	const usage = normalizeOpenAICodex({
		plan_type: "pro",
		rate_limit: {
			allowed: true,
			limit_reached: false,
			primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: today.getTime() / 1000 },
			secondary_window: { used_percent: 95, limit_window_seconds: 604_800, reset_at: later.getTime() / 1000 },
		},
		additional_rate_limits: [
			{
				limit_name: "Spark",
				rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 18_000 } },
			},
		],
		credits: { has_credits: true, unlimited: false, balance: "42" },
	});
	expect(formatStatus(usage, now)).toBe(`[5h] 12%${reset(today)} · ⚠[7d] 95%${reset(later)}`);
	const text = describe("openai-codex", { kind: "usage", usage, fetchedAt: 0 });
	expect(text).toContain("openai-codex, plan pro");
	expect(text).toContain("- 5-hour window, Spark: 0% used");
	expect(text).toContain("Credits balance: 42.");
	expect(text).not.toContain("Extra usage");
});

test("requests at most every 10 minutes", () => {
	const t = 1_000_000;
	expect(INTERVAL_MS).toBe(600_000);
	expect(isDue(undefined, t)).toBe(true);
	const ok = afterSuccess({ a: 1 }, t);
	expect(isDue(ok, t + INTERVAL_MS - 1)).toBe(false);
	expect(isDue(ok, t + INTERVAL_MS)).toBe(true);
});

test("a claim keeps other sessions from asking", () => {
	const t = 1_000_000;
	const claimed = claim(afterSuccess({ a: 1 }, t - INTERVAL_MS), t);
	expect(isDue(claimed, t + 1)).toBe(false);
	expect(isDue(claimed, t + CLAIM_MS)).toBe(true);
	expect(claimed.raw).toEqual({ a: 1 });
});

test("failures back off and keep the last good response", () => {
	const t = 1_000_000;
	let s = afterSuccess({ a: 1 }, t);
	const waits: number[] = [];
	for (let i = 0; i < 5; i++) {
		s = afterFailure(s, "HTTP 429", t);
		waits.push((s.nextFetchAt - t) / 60_000);
	}
	expect(waits).toEqual([10, 20, 40, 60, 60]);
	expect(s.raw).toEqual({ a: 1 });
	expect(s.fetchedAt).toBe(t);
	expect(afterFailure(undefined, "HTTP 429", t, 2 * MAX_BACKOFF_MS).nextFetchAt).toBe(t + 2 * MAX_BACKOFF_MS);
	expect(afterSuccess({}, t).failures).toBe(0);
});

test("Retry-After", () => {
	const now = Date.parse("2026-12-16T12:00:00Z");
	expect(parseRetryAfter("120", now)).toBe(120_000);
	expect(parseRetryAfter("Wed, 16 Dec 2026 12:05:00 GMT", now)).toBe(300_000);
	expect(parseRetryAfter(null, now)).toBeUndefined();
	expect(parseRetryAfter("soon", now)).toBeUndefined();
});

test("stale usage is marked in the tool answer", () => {
	const usage = normalizeAnthropic({ limits: [{ kind: "session", percent: 5 }] });
	const text = describe("anthropic", { kind: "usage", usage, fetchedAt: 0, error: "HTTP 429" });
	expect(text).toContain("stale: the latest lookup failed (HTTP 429)");
});

test("describe without usage", () => {
	expect(describe("google", { kind: "unsupported" })).toContain("not supported");
	expect(describe("anthropic", { kind: "api_key" })).toContain("pay-per-use");
	expect(describe("openai-codex", { kind: "error", error: "HTTP 401" })).toContain("HTTP 401");
});

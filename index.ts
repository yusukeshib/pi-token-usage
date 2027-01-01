/**
 * Footer status and `token_usage` tool with the subscription plan usage of
 * the active provider: Claude plans for `anthropic` / `anthropic-*`, ChatGPT
 * plans for `openai-codex` / `openai-codex-*`.
 *
 * It asks the provider's usage endpoint at most once every 10 minutes per host (backing
 * off on failures and honoring `Retry-After`) and shows each
 * rate-limit window, its use, and when it resets, for example
 * `[5h] 12% (14:59) · [7d] 3% (Sat 17:59)`. An API key shows
 * `API key (pay-per-use)`. The status goes through `ctx.ui.setStatus`.
 *
 * Responses and the request schedule are cached per provider under
 * `~/.pi/agent/cache/pi-token-usage/` (usage only, never the token), so all pi
 * sessions on one host share one request per interval.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fetchAnthropic, isAnthropic, isAnthropicOAuthToken, normalizeAnthropic } from "./anthropic.ts";
import { codexAccountId, fetchOpenAICodex, isOpenAICodex, normalizeOpenAICodex } from "./openai-codex.ts";
import { compactAt } from "./settings.ts";
import { afterFailure, afterSuccess, type Cached, claim, isDue } from "./schedule.ts";
import {
	contextNote,
	contextStep,
	costFromEntries,
	describeContext,
	describeCost,
	initialState,
	planLines,
	type SessionCost,
} from "./notify.ts";
import { describe, formatStatus, HttpError, type Lookup, type PlanUsage } from "./usage.ts";

const STATUS_KEY = "pi-token-usage";
const NOTE_TYPE = "pi-token-usage";
/** How often the footer re-reads the shared cache; requests follow `schedule.ts`. */
const REFRESH_MS = 15_000;
const CACHE_DIR = join(homedir(), ".pi", "agent", "cache", "pi-token-usage");

function sessionCost(ctx: ExtensionContext): SessionCost {
	return costFromEntries(ctx.sessionManager.getEntries());
}

type Source = { fetch: () => Promise<unknown>; normalize: (raw: unknown) => PlanUsage };

async function readCache(file: string): Promise<Cached | undefined> {
	try {
		return JSON.parse(await readFile(file, "utf8")) as Cached;
	} catch {
		return undefined;
	}
}

async function writeCache(file: string, data: Cached): Promise<void> {
	await mkdir(CACHE_DIR, { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
	await rename(tmp, file);
}

function errorText(err: unknown): string {
	if (err instanceof HttpError) return err.message;
	return err instanceof Error ? err.name : "error";
}

/** How to read the usage of `provider` with `token`, or why it cannot be read. */
function source(provider: string, token: string): Source | Lookup {
	if (isAnthropic(provider)) {
		if (!isAnthropicOAuthToken(token)) return { kind: "api_key" };
		return { fetch: () => fetchAnthropic(token), normalize: (raw) => normalizeAnthropic(raw as never) };
	}
	if (isOpenAICodex(provider)) {
		const accountId = codexAccountId(token);
		if (!accountId) return { kind: "error", error: "no ChatGPT account id in the token" };
		return { fetch: () => fetchOpenAICodex(token, accountId), normalize: (raw) => normalizeOpenAICodex(raw as never) };
	}
	if (provider === "openai") return { kind: "api_key" };
	return { kind: "unsupported" };
}

/** The usage of `provider`, from the shared cache when it is fresh. */
async function lookup(ctx: ExtensionContext, provider: string | undefined): Promise<Lookup> {
	if (!provider) return { kind: "unsupported" };
	if (!isAnthropic(provider) && !isOpenAICodex(provider) && provider !== "openai") return { kind: "unsupported" };
	const auth = await ctx.modelRegistry.getProviderAuth(provider);
	const token = auth?.auth.apiKey;
	if (!token) return { kind: "no_auth" };
	const src = source(provider, token);
	if ("kind" in src) return src;

	const file = join(CACHE_DIR, `${provider}.json`);
	let data = await readCache(file);
	if (isDue(data, Date.now())) {
		const prev = data;
		await writeCache(file, claim(prev, Date.now())).catch(() => {});
		try {
			data = afterSuccess(await src.fetch(), Date.now());
		} catch (err) {
			const retryAfter = err instanceof HttpError ? err.retryAfterMs : undefined;
			data = afterFailure(prev, errorText(err), Date.now(), retryAfter);
		}
		await writeCache(file, data).catch(() => {});
	}
	if (data?.raw === undefined || data.fetchedAt === undefined) {
		return { kind: "error", error: data?.error ?? "error" };
	}
	try {
		return { kind: "usage", usage: src.normalize(data.raw), fetchedAt: data.fetchedAt, error: data.error };
	} catch {
		return { kind: "error", error: "unexpected response" };
	}
}

export default function tokenUsageExtension(pi: ExtensionAPI) {
	let timer: ReturnType<typeof setInterval> | undefined;
	let running = false;
	let notify = initialState();
	/** The configured context length at which the agent is told to compact. */
	let limit: number | undefined;
	/** The latest good plan usage of the current provider, for the context note. */
	let plan: { provider: string; usage: PlanUsage } | undefined;
	/**
	 * Notes waiting for the agent. They go out as steering when a tool call
	 * starts (a model call follows anyway, so no extra turn), else with the
	 * next run. Steering at the end of a run would start a turn of its own.
	 */
	let pending: string[] = [];

	const noteText = (notes: string[]) => `[usage: ${notes.join("; ")}]`;

	const deliver = (notes: string[]) => {
		pending.push(...notes);
	};

	pi.registerTool({
		name: "token_usage",
		label: "Token usage",
		description:
			"Subscription plan usage of a provider (Claude for anthropic*, ChatGPT for openai-codex*): each rate-limit window's percent used and reset time, and pay-per-use or credit status, plus the cost of this pi session so far. Defaults to the current model's provider.",
		parameters: Type.Object({
			provider: Type.Optional(
				Type.String({ description: "Provider id, e.g. anthropic, anthropic-personal or openai-codex" }),
			),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const provider = params.provider ?? ctx.model?.provider ?? "none";
			const plan = describe(provider, await lookup(ctx, provider));
			const context = ctx.getContextUsage();
			const contextLine =
				context?.tokens != null ? `\nThe current ${describeContext(context.tokens, context.contextWindow)}.` : "";
			const text = `${plan}\n${describeCost(sessionCost(ctx))}.${contextLine}`;
			return { content: [{ type: "text", text }], details: {} };
		},
	});

	const stop = () => {
		clearInterval(timer);
		timer = undefined;
	};

	const update = async (ctx: ExtensionContext) => {
		if (running) return;
		running = true;
		try {
			const provider = ctx.model?.provider;
			const result = await lookup(ctx, provider);
			if (ctx.model?.provider !== provider) return; // Model changed meanwhile.
			if (result.kind === "usage" && !result.error && provider) plan = { provider, usage: result.usage };
			else if (result.kind !== "usage") plan = undefined;
			if (!ctx.hasUI) return;
			switch (result.kind) {
				case "unsupported":
				case "no_auth":
					ctx.ui.setStatus(STATUS_KEY, undefined);
					break;
				case "api_key":
					ctx.ui.setStatus(STATUS_KEY, "API key (pay-per-use)");
					break;
				case "usage": {
					const text = formatStatus(result.usage);
					ctx.ui.setStatus(STATUS_KEY, result.error ? `${text} (stale: ${result.error})` : text);
					break;
				}
				case "error":
					ctx.ui.setStatus(STATUS_KEY, `usage: ${result.error}`);
					break;
			}
		} catch {
			// Never let a status poll break the session.
		} finally {
			running = false;
		}
	};

	pi.on("session_start", (_event, ctx) => {
		stop();
		notify = initialState();
		plan = undefined;
		limit = compactAt(ctx.cwd, pi.getSettings());
		// A resumed session starts from its current context length without a note.
		try {
			const tokens = ctx.getContextUsage()?.tokens;
			if (tokens != null) notify.contextStep = contextStep(tokens, limit);
		} catch {}
		pending = [];
		void update(ctx);
		timer = setInterval(() => void update(ctx), REFRESH_MS);
		timer.unref();
	});

	pi.on("model_select", (_event, ctx) => {
		void update(ctx);
	});

	pi.on("message_end", (event, ctx) => {
		if ((event.message as { role?: string }).role !== "assistant") return;
		try {
			const context = ctx.getContextUsage();
			if (context?.tokens == null) return;
			const note = contextNote(notify, context.tokens, context.contextWindow, limit);
			if (note) deliver([note, ...(plan ? planLines(plan.provider, plan.usage) : []), describeCost(sessionCost(ctx))]);
		} catch {
			// Never let accounting break the session.
		}
	});

	// A waiting note describes the context before the compaction.
	pi.on("session_compact", () => {
		pending = [];
	});

	// Notes that came while the agent was idle go with the next run.
	pi.on("before_agent_start", () => {
		if (pending.length === 0) return;
		const content = noteText(pending);
		pending = [];
		return { message: { customType: NOTE_TYPE, content, display: false } };
	});

	pi.on("tool_execution_start", () => {
		if (pending.length === 0) return;
		const content = noteText(pending);
		pending = [];
		pi.sendMessage({ customType: NOTE_TYPE, content, display: false }, { deliverAs: "steer" });
	});

	pi.on("session_shutdown", stop);
}

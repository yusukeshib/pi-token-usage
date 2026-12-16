/**
 * Footer status and `token_usage` tool with the subscription plan usage of
 * the active provider: Claude plans for `anthropic` / `anthropic-*`, ChatGPT
 * plans for `openai-codex` / `openai-codex-*`.
 *
 * Every 15 seconds it polls the provider's usage endpoint and shows each
 * rate-limit window, its use, and when it resets, for example
 * `[5h] 12% (14:59) · [7d] 3% (Sat 17:59)`. An API key shows
 * `API key (pay-per-use)`. The status goes through `ctx.ui.setStatus`.
 *
 * Responses are cached per provider under `~/.pi/agent/cache/pi-token-usage/`
 * (usage only, never the token), so several pi sessions on one host share one
 * request per interval.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fetchAnthropic, isAnthropic, isAnthropicOAuthToken, normalizeAnthropic } from "./anthropic.ts";
import { codexAccountId, fetchOpenAICodex, isOpenAICodex, normalizeOpenAICodex } from "./openai-codex.ts";
import { describe, formatStatus, type Lookup, type PlanUsage } from "./usage.ts";

const STATUS_KEY = "pi-token-usage";
const INTERVAL_MS = 15_000;
const CACHE_DIR = join(homedir(), ".pi", "agent", "cache", "pi-token-usage");

/** The raw response is cached so that the normalization can change between versions. */
type Cached = { fetchedAt: number; raw?: unknown; error?: string };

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
	if (!(err instanceof Error)) return "error";
	return err.message.startsWith("HTTP ") ? err.message : err.name;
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
	if (!data || Date.now() - data.fetchedAt >= INTERVAL_MS - 1_000) {
		const fetchedAt = Date.now();
		try {
			data = { fetchedAt, raw: await src.fetch() };
		} catch (err) {
			data = { fetchedAt, error: errorText(err) };
		}
		await writeCache(file, data).catch(() => {});
	}
	if (data.raw === undefined) return { kind: "error", error: data.error ?? "error" };
	try {
		return { kind: "usage", usage: src.normalize(data.raw), fetchedAt: data.fetchedAt };
	} catch {
		return { kind: "error", error: "unexpected response" };
	}
}

export default function tokenUsageExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: "token_usage",
		label: "Token usage",
		description:
			"Subscription plan usage of a provider (Claude for anthropic*, ChatGPT for openai-codex*): each rate-limit window's percent used and reset time, and pay-per-use or credit status. Defaults to the current model's provider.",
		parameters: Type.Object({
			provider: Type.Optional(
				Type.String({ description: "Provider id, e.g. anthropic, anthropic-personal or openai-codex" }),
			),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const provider = params.provider ?? ctx.model?.provider ?? "none";
			const text = describe(provider, await lookup(ctx, provider));
			return { content: [{ type: "text", text }], details: {} };
		},
	});

	let timer: ReturnType<typeof setInterval> | undefined;
	let running = false;
	// The last successful text per provider, kept when a later poll fails.
	const lastGood = new Map<string, string>();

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
					lastGood.set(provider as string, text);
					ctx.ui.setStatus(STATUS_KEY, text);
					break;
				}
				case "error": {
					const prev = lastGood.get(provider as string);
					ctx.ui.setStatus(STATUS_KEY, prev ? `${prev} (stale: ${result.error})` : `usage: ${result.error}`);
					break;
				}
			}
		} catch {
			// Never let a status poll break the session.
		} finally {
			running = false;
		}
	};

	pi.on("session_start", (_event, ctx) => {
		stop();
		if (!ctx.hasUI) return;
		void update(ctx);
		timer = setInterval(() => void update(ctx), INTERVAL_MS);
		timer.unref();
	});

	pi.on("model_select", (_event, ctx) => {
		if (ctx.hasUI) void update(ctx);
	});

	pi.on("session_shutdown", stop);
}

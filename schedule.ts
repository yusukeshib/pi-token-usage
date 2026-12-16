/**
 * When to ask a usage endpoint again. The state lives in the shared cache
 * file, so every pi session on a host follows one schedule.
 */

/** Normal time between requests for one provider on one host. */
export const INTERVAL_MS = 10 * 60_000;
/** Longest wait after repeated failures. */
export const MAX_BACKOFF_MS = 60 * 60_000;

export type Cached = {
	/** Last successful response (raw, so normalization can change between versions). */
	raw?: unknown;
	/** When `raw` was fetched. */
	fetchedAt?: number;
	/** Error of the latest request, when it failed. */
	error?: string;
	/** Consecutive failed requests. */
	failures?: number;
	/** No request before this time. */
	nextFetchAt: number;
};

/** How long a session that starts a request keeps the others from starting one. */
export const CLAIM_MS = 30_000;

/**
 * The state written just before a request at `now`, so that other sessions
 * reading the cache meanwhile see it as not due and do not ask as well.
 */
export function claim(prev: Cached | undefined, now: number): Cached {
	return { ...prev, nextFetchAt: now + CLAIM_MS };
}

/** The state after a successful request at `now`. */
export function afterSuccess(raw: unknown, now: number): Cached {
	return { raw, fetchedAt: now, failures: 0, nextFetchAt: now + INTERVAL_MS };
}

/**
 * The state after a failed request at `now`: the last good response stays,
 * and the wait doubles per consecutive failure (10, 20, 40, 60 minutes),
 * at least as long as a `Retry-After` asks.
 */
export function afterFailure(prev: Cached | undefined, error: string, now: number, retryAfterMs?: number): Cached {
	const failures = (prev?.failures ?? 0) + 1;
	const backoff = Math.min(INTERVAL_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
	const wait = Math.max(backoff, retryAfterMs ?? 0);
	return { raw: prev?.raw, fetchedAt: prev?.fetchedAt, error, failures, nextFetchAt: now + wait };
}

export function isDue(cached: Cached | undefined, now: number): boolean {
	return !cached || typeof cached.nextFetchAt !== "number" || now >= cached.nextFetchAt;
}

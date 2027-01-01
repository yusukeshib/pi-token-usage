/**
 * The `tokenUsage.compactAt` setting: the context length, in tokens, at which
 * the agent is told to compact.
 *
 * Pi reads project settings only from `<cwd>/.pi/settings.json`. Agents of one
 * piece of work often start in different directories below a common one (git
 * worktrees, scratch directories), so this looks in every parent directory as
 * well, as pi does for AGENTS.md. Only this number is read from there.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SETTINGS_KEY = "tokenUsage";

function valueIn(settings: unknown): number | undefined {
	const section = (settings as Record<string, unknown> | null | undefined)?.[SETTINGS_KEY];
	const value = (section as Record<string, unknown> | null | undefined)?.compactAt;
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** From the nearest `.pi/settings.json` at or above `cwd` that has it, else from `userSettings`. */
export function compactAt(cwd: string, userSettings?: unknown): number | undefined {
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		try {
			const value = valueIn(JSON.parse(readFileSync(join(dir, ".pi", "settings.json"), "utf8")));
			if (value !== undefined) return value;
		} catch {
			// No settings there, or not readable as JSON.
		}
		if (dirname(dir) === dir) return valueIn(userSettings);
	}
}

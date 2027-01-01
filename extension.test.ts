import { expect, test } from "bun:test";
import tokenUsageExtension from "./index.ts";

test("a note still waiting when the session compacts is dropped", () => {
	const on: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
	tokenUsageExtension({
		registerTool() {},
		on: (name: string, handler: never) => {
			on[name] = handler;
		},
		getSettings: () => ({ tokenUsage: { compactAt: 150_000 } }),
	} as never);
	let tokens = 1_000;
	const ctx = {
		cwd: "/",
		hasUI: false,
		getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
		sessionManager: { getEntries: () => [] },
	};
	on.session_start({}, ctx);
	const reply = { message: { role: "assistant" } };
	tokens = 152_000;
	on.message_end(reply, ctx);
	expect(JSON.stringify(on.before_agent_start({}, ctx))).toContain("set to compact at 150K");

	tokens = 210_000;
	on.message_end(reply, ctx);
	on.session_compact({}, ctx);
	expect(on.before_agent_start({}, ctx)).toBeUndefined();
	on.session_shutdown({}, ctx);
});

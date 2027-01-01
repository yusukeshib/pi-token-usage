import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactAt } from "./settings.ts";

test("compactAt: nearest directory with a valid value, else the user settings", () => {
	const root = mkdtempSync(join(tmpdir(), "pi-token-usage-"));
	const put = (dir: string, text: string) => {
		mkdirSync(join(root, dir, ".pi"), { recursive: true });
		writeFileSync(join(root, dir, ".pi", "settings.json"), text);
	};
	try {
		put("work", JSON.stringify({ tokenUsage: { compactAt: 150_000 } }));
		put("work/other", JSON.stringify({ theme: "dark" }));
		put("work/broken", "{");
		put("work/wrong", JSON.stringify({ tokenUsage: { compactAt: "90K" } }));
		put("work/own", JSON.stringify({ tokenUsage: { compactAt: 90_000 } }));
		mkdirSync(join(root, "work/trees/a"), { recursive: true });
		mkdirSync(join(root, "elsewhere"));
		const user = { tokenUsage: { compactAt: 250_000 } };
		for (const dir of ["work", "work/trees/a", "work/other", "work/broken", "work/wrong"]) {
			expect(compactAt(join(root, dir), user)).toBe(150_000);
		}
		expect(compactAt(join(root, "work/own"), user)).toBe(90_000);
		expect(compactAt(join(root, "elsewhere"), user)).toBe(250_000);
		expect(compactAt(join(root, "elsewhere"), {})).toBeUndefined();
	} finally {
		rmSync(root, { recursive: true });
	}
});

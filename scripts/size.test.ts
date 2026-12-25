import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const directory = mkdtempSync(join(tmpdir(), "podnotes-size-"));
const script = resolve("scripts/size.mjs");
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function check(name: string, contents: string | Buffer) {
	const path = join(directory, name);
	writeFileSync(path, contents);
	return spawnSync(process.execPath, [script, path], {
		encoding: "utf8",
		env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
	});
}

describe("bundle size report", () => {
	it("reports a bundle over the old budgets without failing", () => {
		const result = check("large.js", randomBytes(400_000));

		expect(result.status).toBe(0);
		expect(result.stdout).toMatch(/large\.js raw: 400000 bytes\n/);
		expect(result.stdout).toMatch(/large\.js gzip \(level 9\): \d+ bytes\n/);
	});

	it("fails on absent or empty artifacts instead of reporting a small build", () => {
		const empty = check("empty.js", "");
		expect(empty.status).toBe(1);
		expect(empty.stderr).toContain("is empty");
		const missing = spawnSync(process.execPath, [script, join(directory, "absent.js")], {
			encoding: "utf8",
		});
		expect(missing.status).toBe(1);
		expect(missing.stderr).toContain("Bundle size report failed");
	});
});

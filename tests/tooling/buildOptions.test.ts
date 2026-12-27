// @vitest-environment jsdom
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { compileFunction } from "node:vm";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");

describe("the production build", { timeout: 20_000 }, () => {
	let dir: string;

	beforeEach(() => {
		const scratch = path.join(root, ".obsidian-e2e-artifacts");
		mkdirSync(scratch, { recursive: true });
		dir = mkdtempSync(path.join(scratch, "build-options-"));
		vi.stubEnv("NODE_ENV", "production");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	});

	function buildComponent(source: string, extra = "") {
		writeFileSync(path.join(dir, "Component.svelte"), source);
		const entry = path.join(dir, "entry.js");
		writeFileSync(
			entry,
			`export { default as Component } from "./Component.svelte";\n${extra}`,
		);
		return build({
			configFile: path.join(root, "vite.config.ts"),
			configLoader: "bundle",
			mode: "production",
			logLevel: "silent",
			plugins: [
				{
					name: "assert-production",
					configResolved(config) {
						expect(config.isProduction).toBe(true);
					},
				},
			],
			build: { write: false, lib: { entry } },
		});
	}

	it("preserves getter reads and compact injected CSS", async () => {
		const result = await buildComponent(
			'<div class="fixture">Example</div><style>.fixture { --empty: ; width: calc(100% - 2px); }</style>',
			"export function readGetter(object) { object.current; }",
		);
		if (!Array.isArray(result)) throw new Error("Expected library build outputs");
		const output = result.flatMap((chunk) => chunk.output);
		expect(output.map((chunk) => chunk.fileName)).toEqual(["main.js"]);
		const chunk = output[0];
		if (chunk?.type !== "chunk") throw new Error("Expected a JavaScript chunk");
		expect(chunk.code).toMatch(/\.fixture\.pn-[a-z0-9]+\{--empty: ;width:calc\(100% - 2px\)\}/);
		const exports: { readGetter?: (object: { current: number }) => void } = {};
		// A compiled component sets up Svelte's DOM operations as main.js loads, so it is loaded
		// as Obsidian loads it: as a CommonJS module, where there is a DOM.
		compileFunction(chunk.code, ["exports", "module"])(exports, { exports });
		let reads = 0;
		exports.readGetter?.({
			get current() {
				return ++reads;
			},
		});
		expect(reads).toBe(1);
	});

	it("rejects legacy prop declarations", async () => {
		await expect(
			buildComponent("<script>export let value;</script><p>{value}</p>"),
		).rejects.toThrow(/Cannot use.*export let.*runes mode/);
	});
});

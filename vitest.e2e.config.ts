import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/e2e/**/*.test.ts"],
		environment: "node",
		// No limit. Left out, Vitest would apply its own 5 s and 10 s.
		testTimeout: 0,
		hookTimeout: 0,
		fileParallelism: false,
		maxWorkers: 1,
	},
});

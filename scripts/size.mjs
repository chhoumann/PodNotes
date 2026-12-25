import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const path = process.argv[2] ?? "main.js";
try {
	if (process.argv.length > 3) throw new Error("Usage: pnpm run size [bundle-path]");
	if (lstatSync(path).isSymbolicLink())
		throw new Error(`${path} is a development symlink. Run pnpm run build first.`);
	const bundle = readFileSync(path);
	if (!bundle.length) throw new Error(`${path} is empty. Run pnpm run build first.`);
	const measurements = [
		{ name: "raw", bytes: bundle.length },
		{ name: "gzip (level 9)", bytes: gzipSync(bundle, { level: 9 }).length },
	];
	for (const { name, bytes } of measurements) console.log(`${path} ${name}: ${bytes} bytes`);
	if (process.env.GITHUB_STEP_SUMMARY) {
		const rows = measurements.map(({ name, bytes }) => `| ${name} | ${bytes} |`);
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`## Plugin bundle bytes\n\nGzip uses level 9.\n\n| Format | Bytes |\n| --- | ---: |\n${rows.join("\n")}\n\n`,
		);
	}
} catch (error) {
	console.error(`Bundle size report failed: ${error instanceof Error ? error.message : error}`);
	process.exitCode = 1;
}

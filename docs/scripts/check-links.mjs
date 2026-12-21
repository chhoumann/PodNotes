// Fails the build when a page in dist links to a page or #fragment that does
// not exist on this site. Runs after every `pnpm run build`.
//
//   node scripts/check-links.mjs [dist]
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dist = process.argv[2] ?? "dist";
const idsByPage = new Map();
const ids = (page) => {
	if (!idsByPage.has(page)) {
		const html = readFileSync(join(dist, page, "index.html"), "utf8");
		idsByPage.set(
			page,
			new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1])),
		);
	}
	return idsByPage.get(page);
};

const broken = [];
let checked = 0;
for (const file of globSync("**/index.html", { cwd: dist })) {
	const from = `/${file.replace(/index\.html$/, "")}`;
	const html = readFileSync(join(dist, file), "utf8");
	for (const [, href] of html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
		const url = new URL(href.replaceAll("&amp;", "&"), `https://site${from}`);
		if (url.origin !== "https://site") continue;
		checked++;
		const path = decodeURIComponent(url.pathname);
		if (!path.endsWith("/")) {
			if (!existsSync(join(dist, path))) broken.push(`${from} -> ${href}`);
			continue;
		}
		if (!existsSync(join(dist, path, "index.html"))) {
			broken.push(`${from} -> ${href}`);
			continue;
		}
		const fragment = decodeURIComponent(url.hash.slice(1));
		if (fragment && !ids(path).has(fragment)) broken.push(`${from} -> ${href}`);
	}
}
if (broken.length > 0) {
	console.error(`Broken internal links:\n${broken.join("\n")}`);
	process.exit(1);
}
console.log(`All ${checked} internal links resolve.`);

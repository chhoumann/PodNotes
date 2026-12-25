import { describe, expect, it } from "vitest";
import { maxAgeMs } from "./httpCache";

const NOW = Date.parse("Fri, 25 Dec 2026 01:00:00 GMT");

describe("maxAgeMs", () => {
	it.each<[headers: Record<string, string>, ms: number]>([
		[{ "Cache-Control": "public, max-age=180" }, 180_000],
		[{ "cache-control": "max-age=120, stale-while-revalidate=3600", age: "29" }, 91_000],
		[{ "cache-control": "max-age=60", age: "90" }, 0],
		[{ "cache-control": "s-maxage=600" }, 0],
		[{ "cache-control": "no-store", expires: "Fri, 25 Dec 2026 02:00:00 GMT" }, 0],
		[{ "cache-control": "no-cache, max-age=60" }, 0],
		[{ expires: "Fri, 25 Dec 2026 01:02:00 GMT" }, 120_000],
		[
			{ date: "Fri, 25 Dec 2026 05:00:00 GMT", expires: "Fri, 25 Dec 2026 05:01:00 GMT" },
			60_000,
		],
		[{ expires: "Fri, 25 Dec 2026 01:02:00 GMT", age: "30" }, 90_000],
		[{ expires: "0" }, 0],
		[{}, 0],
	])("%j lets a response be used for %i ms", (headers, ms) => {
		expect(maxAgeMs(headers, NOW)).toBe(ms);
	});
});

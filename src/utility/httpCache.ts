/** The value of header `name`, whatever case the server wrote it in. */
export function readHeader(
	headers: Readonly<Record<string, string>> | undefined,
	name: string,
): string | undefined {
	const wanted = name.toLowerCase();
	return Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === wanted)?.[1];
}

/**
 * How long a private cache may use a response without asking again (RFC 9111), from its
 * `Cache-Control` or `Expires`. 0 when the server gave no lifetime, so the next use asks.
 */
export function maxAgeMs(headers: Readonly<Record<string, string>>, now: number): number {
	const cacheControl = readHeader(headers, "cache-control") ?? "";
	if (/(?:^|[\s,])no-(?:cache|store)\b/i.test(cacheControl)) return 0;
	const maxAge = /(?:^|[\s,])max-age="?(\d+)/i.exec(cacheControl)?.[1];
	const ageMs = (Number.parseInt(readHeader(headers, "age") ?? "", 10) || 0) * 1000;
	if (maxAge !== undefined) return lifetime(Number(maxAge) * 1000 - ageMs);
	// Measured by the server's own clock when it gave one, since the two can disagree.
	const sent = Date.parse(readHeader(headers, "date") ?? "");
	const expires = Date.parse(readHeader(headers, "expires") ?? "");
	return lifetime(expires - (Number.isNaN(sent) ? now : sent) - ageMs);
}

function lifetime(ms: number): number {
	return Number.isSafeInteger(ms) && ms > 0 ? ms : 0;
}

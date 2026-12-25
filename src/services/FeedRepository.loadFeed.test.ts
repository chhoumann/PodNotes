// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { NetworkError, requestText } from "src/utility/networkRequest";
import { loadFeed } from "./FeedRepository";

vi.mock("src/utility/networkRequest", async (importOriginal) => ({
	...(await importOriginal<typeof import("src/utility/networkRequest")>()),
	requestText: vi.fn(),
}));

const URL = "https://feeds.test/feed.xml";
const requestMock = vi.mocked(requestText);
const served = (headers: Record<string, string> = {}) => ({
	status: 200,
	headers,
	text: `<rss><channel><title>Loaded</title><item><title>One</title><enclosure url="https://media.test/1.mp3"/></item></channel></rss>`,
});
const sentHeaders = () => requestMock.mock.calls.map(([, options]) => options?.headers);

beforeEach(() => requestMock.mockReset());

test("loads and parses a feed with no time limit, and reads its caching headers", async () => {
	requestMock.mockResolvedValue(
		served({ "Cache-Control": "public, max-age=3600", ETag: '"v1"', Age: "600" }),
	);

	await expect(loadFeed(URL)).resolves.toMatchObject({
		feed: { title: "Loaded" },
		episodes: [{ streamUrl: "https://media.test/1.mp3" }],
		maxAgeMs: 3_000_000,
		etag: '"v1"',
	});

	expect(requestMock.mock.calls[0][1]).not.toHaveProperty("timeoutMs");
});

test("asks whether a known feed changed, and takes 304 for no", async () => {
	requestMock.mockResolvedValue({ status: 304, headers: {}, text: "" });

	await expect(
		loadFeed(URL, { validators: { etag: '"v1"', lastModified: "yesterday" } }),
	).resolves.toMatchObject({ notModified: true, maxAgeMs: 0 });

	expect(sentHeaders()).toEqual([{ "If-None-Match": '"v1"', "If-Modified-Since": "yesterday" }]);
});

test("a server that refuses a conditional request is asked for the feed plainly", async () => {
	requestMock
		.mockRejectedValueOnce(new NetworkError("unexpected-status", 412))
		.mockResolvedValueOnce(served());

	await expect(loadFeed(URL, { validators: { etag: '"v1"' } })).resolves.toMatchObject({
		feed: { title: "Loaded" },
	});

	expect(sentHeaders()).toEqual([{ "If-None-Match": '"v1"' }, {}]);
});

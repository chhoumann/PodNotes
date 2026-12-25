// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type DataAdapter, requestUrl } from "obsidian";
import {
	isPartialPath,
	moveIntoPlace,
	partialPathFor,
	probeAndFetchFirstChunk,
	sweepStalePartials,
	writeStreamedFile,
	type RangeProbe,
} from "./streaming";

vi.mock("obsidian", async (importOriginal) => {
	const actual = await importOriginal<typeof import("obsidian")>();
	return { ...actual, requestUrl: vi.fn() };
});

const requestUrlMock = vi.mocked(requestUrl);

/** The vault adapter a test describes. */
let adapter: DataAdapter;
const useAdapter = (fake: object) => {
	adapter = fake as DataAdapter;
};

function res(status: number, body: number[], headers: Record<string, string> = {}) {
	return {
		status,
		headers,
		arrayBuffer: new Uint8Array(body).buffer,
	} as unknown as Awaited<ReturnType<typeof requestUrl>>;
}

function setupAdapter() {
	const writes = new Map<string, number[]>();
	const writeBinary = vi.fn(async (path: string, data: ArrayBuffer) => {
		writes.set(path, [...new Uint8Array(data)]);
	});
	const appendBinary = vi.fn(async (path: string, data: ArrayBuffer) => {
		writes.set(path, [...(writes.get(path) ?? []), ...new Uint8Array(data)]);
	});
	useAdapter({ writeBinary, appendBinary });
	return { writes, writeBinary, appendBinary };
}

function probe(overrides: Partial<RangeProbe> = {}): RangeProbe {
	return {
		firstChunk: new Uint8Array([1, 2]).buffer,
		contentType: "audio/mpeg",
		supportsRange: true,
		totalSize: 6,
		...overrides,
	};
}

beforeEach(() => {
	requestUrlMock.mockReset();
});

describe("probeAndFetchFirstChunk", () => {
	it("parses a 206 Content-Range into supportsRange + totalSize and uses chunkSize in the Range header", async () => {
		requestUrlMock.mockResolvedValue(
			res(206, [1, 2, 3, 4], {
				"content-type": "audio/mpeg",
				"content-range": "bytes 0-3/10",
			}),
		);

		const p = await probeAndFetchFirstChunk("https://example.com/ep.mp3", 4);

		expect(p.supportsRange).toBe(true);
		expect(p.totalSize).toBe(10);
		expect(p.contentType).toBe("audio/mpeg");
		expect(new Uint8Array(p.firstChunk)).toHaveLength(4);
		expect(requestUrlMock.mock.calls[0][0]).toMatchObject({
			headers: { Range: "bytes=0-3" },
		});
	});

	it("leaves totalSize null for a 206 with an unknown total (/*), ignoring the partial Content-Length (#218)", async () => {
		requestUrlMock.mockResolvedValue(
			res(206, [1, 2, 3, 4], {
				"content-type": "audio/mpeg",
				"content-range": "bytes 0-3/*",
				"content-length": "4",
			}),
		);

		const p = await probeAndFetchFirstChunk("https://example.com/ep.mp3", 4);

		expect(p.supportsRange).toBe(true);
		// Must NOT adopt the 4-byte partial Content-Length as the total, or the
		// writer would stop after one chunk and truncate the file.
		expect(p.totalSize).toBeNull();
	});

	it("treats a 200 (ignored Range) as the whole body with supportsRange=false", async () => {
		requestUrlMock.mockResolvedValue(
			res(200, [1, 2, 3, 4, 5], {
				"content-type": "audio/mpeg",
				"content-length": "5",
			}),
		);

		const p = await probeAndFetchFirstChunk("https://example.com/ep.mp3", 4);

		expect(p.supportsRange).toBe(false);
		expect(p.totalSize).toBe(5);
	});

	it("throws on a non-2xx status", async () => {
		requestUrlMock.mockResolvedValue(res(404, []));
		await expect(probeAndFetchFirstChunk("https://example.com/ep.mp3", 4)).rejects.toThrow(
			/HTTP 404/,
		);
	});
});

describe("writeStreamedFile", () => {
	it("appends sequential range chunks to disk with a small chunk size", async () => {
		const a = setupAdapter();
		requestUrlMock
			.mockResolvedValueOnce(res(206, [3, 4], { "content-range": "bytes 2-3/6" }))
			.mockResolvedValueOnce(res(206, [5, 6], { "content-range": "bytes 4-5/6" }));

		const total = await writeStreamedFile(
			adapter,
			"https://example.com/ep.mp3",
			"out.mp3",
			probe({ totalSize: 6 }),
			undefined,
			2,
		);

		expect(total).toBe(6);
		expect(a.writeBinary).toHaveBeenCalledTimes(1);
		expect(a.appendBinary).toHaveBeenCalledTimes(2);
		expect(a.writes.get("out.mp3")).toEqual([1, 2, 3, 4, 5, 6]);
		expect(requestUrlMock.mock.calls[0][0]).toMatchObject({
			headers: { Range: "bytes=2-3" },
		});
		expect(requestUrlMock.mock.calls[1][0]).toMatchObject({
			headers: { Range: "bytes=4-5" },
		});
	});

	it("writes only the first chunk and makes no further requests when Range was ignored (200)", async () => {
		const a = setupAdapter();

		const total = await writeStreamedFile(
			adapter,
			"https://example.com/ep.mp3",
			"out.mp3",
			probe({
				firstChunk: new Uint8Array([1, 2, 3]).buffer,
				supportsRange: false,
				totalSize: 3,
			}),
			undefined,
			2,
		);

		expect(total).toBe(3);
		expect(a.writeBinary).toHaveBeenCalledTimes(1);
		expect(a.appendBinary).not.toHaveBeenCalled();
		expect(requestUrlMock).not.toHaveBeenCalled();
	});

	it("stops on a short chunk when the total size is unknown (EOF heuristic)", async () => {
		const a = setupAdapter();
		requestUrlMock
			.mockResolvedValueOnce(res(206, [3, 4], { "content-range": "bytes 2-3/*" }))
			.mockResolvedValueOnce(res(206, [5], { "content-range": "Bytes 4-4/*" }));

		const total = await writeStreamedFile(
			adapter,
			"https://example.com/ep.mp3",
			"out.mp3",
			probe({ totalSize: null }),
			undefined,
			2,
		);

		expect(total).toBe(5);
		expect(a.writes.get("out.mp3")).toEqual([1, 2, 3, 4, 5]);
	});

	it("throws on a non-206 mid-stream response", async () => {
		setupAdapter();
		requestUrlMock.mockResolvedValueOnce(res(500, []));

		await expect(
			writeStreamedFile(
				adapter,
				"https://example.com/ep.mp3",
				"out.mp3",
				probe({ totalSize: 6 }),
				undefined,
				2,
			),
		).rejects.toThrow(/HTTP 500/);
	});
});

describe("a download of any size", () => {
	const url = "https://example.com/ep.mp3";

	it("takes a 206 whose total is over 2 GiB", async () => {
		requestUrlMock.mockResolvedValue(
			res(206, [1, 2, 3, 4], { "content-range": "bytes 0-3/3221225472" }),
		);

		await expect(probeAndFetchFirstChunk(url, 4)).resolves.toMatchObject({
			totalSize: 3 * 1024 ** 3,
		});
	});

	it("waits over 15 minutes for a slow chunk", async () => {
		vi.useFakeTimers();
		try {
			const a = setupAdapter();
			requestUrlMock.mockReturnValue(
				new Promise((resolve) => {
					setTimeout(() => resolve(res(206, [3, 4])), 60 * 60_000);
				}) as never,
			);

			const written = writeStreamedFile(
				adapter,
				url,
				"out.mp3",
				probe({ totalSize: 4 }),
				undefined,
				2,
			);
			await vi.advanceTimersByTimeAsync(60 * 60_000);

			await expect(written).resolves.toBe(4);
			expect(a.writes.get("out.mp3")).toEqual([1, 2, 3, 4]);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		["sends the same part again", { "content-range": "bytes 0-1/*" }],
		["does not say which part it sent", {}],
	])("stops when a server of unknown total %s", async (_, headers) => {
		const a = setupAdapter();
		requestUrlMock.mockResolvedValue(res(206, [1, 2], headers));

		await expect(
			writeStreamedFile(adapter, url, "out.mp3", probe({ totalSize: null }), undefined, 2),
		).rejects.toThrow("different part of the file");
		expect(a.writes.get("out.mp3")).toEqual([1, 2]);
	});

	it("stops a request that never answers when cancelled", async () => {
		setupAdapter();
		requestUrlMock.mockReturnValue(new Promise(() => {}) as never);
		const controller = new AbortController();

		const written = writeStreamedFile(
			adapter,
			url,
			"out.mp3",
			probe(),
			undefined,
			2,
			controller.signal,
		);
		controller.abort();

		await expect(written).rejects.toThrow("aborted");
	});
});

describe("SSRF guard", () => {
	it.each([
		"http://169.254.169.254/latest/meta-data/",
		"http://127.0.0.1:8080/ep.mp3",
		"file:///Users/victim/.ssh/id_rsa",
	])("probeAndFetchFirstChunk refuses %s without issuing a request", async (url) => {
		await expect(probeAndFetchFirstChunk(url, 4)).rejects.toThrow(/not allowed/);
		expect(requestUrlMock).not.toHaveBeenCalled();
	});

	it("writeStreamedFile refuses a blocked URL before touching the adapter", async () => {
		const a = setupAdapter();
		await expect(
			writeStreamedFile(
				adapter,
				"http://192.168.0.1/ep.mp3",
				"out.mp3",
				probe(),
				undefined,
				2,
			),
		).rejects.toThrow(/Refusing/);
		expect(a.writeBinary).not.toHaveBeenCalled();
		expect(requestUrlMock).not.toHaveBeenCalled();
	});
});

describe("partialPathFor / isPartialPath", () => {
	it("builds a dot-prefixed sibling temp in the same folder", () => {
		const tmp = partialPathFor("Podcasts/Show/Ep 1.mp3");
		// dir + ".<token>.<name>.podnotes-partial" (token first so it survives the cap)
		expect(tmp).toMatch(/^Podcasts\/Show\/\..*\.Ep 1\.mp3\.podnotes-partial$/);
		expect(isPartialPath(tmp)).toBe(true);
	});

	it("handles a vault-root (no folder) path", () => {
		const tmp = partialPathFor("Ep 1.mp3");
		expect(tmp).toMatch(/^\..*\.Ep 1\.mp3\.podnotes-partial$/);
		expect(tmp).not.toContain("/");
		expect(isPartialPath(tmp)).toBe(true);
	});

	it("is unique per call so concurrent downloads to one final path never clash", () => {
		const a = partialPathFor("Podcasts/Ep.mp3");
		const b = partialPathFor("Podcasts/Ep.mp3");
		expect(a).not.toBe(b);
	});

	it("keeps the temp name within the filesystem limit for a maxed-out title (#22)", () => {
		// The final name segment is already capped to ~255; the dot prefix + suffix
		// must not push the temp past ENAMETOOLONG on the new write path.
		const longFinal = `Podcasts/${"X".repeat(400)}.mp3`;
		const tmp = partialPathFor(longFinal);
		const lastSegment = tmp.split("/").pop() ?? "";
		expect(lastSegment.length).toBeLessThanOrEqual(255);
		expect(isPartialPath(tmp)).toBe(true);
		// The unique token (front of the name) must survive the tail truncation.
		expect(partialPathFor(longFinal)).not.toBe(tmp);
	});

	it("rejects non-partial paths", () => {
		expect(isPartialPath("Podcasts/Ep.mp3")).toBe(false);
		expect(isPartialPath("Podcasts/.Ep.mp3")).toBe(false); // dotfile, wrong suffix
		expect(isPartialPath("Podcasts/Ep.mp3.podnotes-partial")).toBe(false); // no dot prefix
	});
});

describe("moveIntoPlace", () => {
	it("moves the temp into place with a single rename (buffers nothing)", async () => {
		const rename = vi.fn(async () => {});
		useAdapter({ writeBinary: vi.fn(), rename });

		await moveIntoPlace(adapter, "dir/.tok.ep.mp3.podnotes-partial", "dir/ep.mp3");

		expect(rename).toHaveBeenCalledWith("dir/.tok.ep.mp3.podnotes-partial", "dir/ep.mp3");
	});
});

describe("sweepStalePartials", () => {
	function setupSweepAdapter(files: string[]) {
		const remove = vi.fn(async () => {});
		const list = vi.fn(async () => ({ files, folders: [] as string[] }));
		useAdapter({ writeBinary: vi.fn(), list, remove });
		return { remove, list };
	}

	it("removes orphaned partials but never an active one or a real file", async () => {
		const s = setupSweepAdapter([
			"Podcasts/.Ep.dead.podnotes-partial", // orphan -> remove
			"Podcasts/.Ep.live.podnotes-partial", // in flight -> keep
			"Podcasts/Ep.mp3", // real file -> keep
		]);

		await sweepStalePartials(
			adapter,
			"Podcasts",
			(p) => p === "Podcasts/.Ep.live.podnotes-partial",
		);

		expect(s.remove).toHaveBeenCalledTimes(1);
		expect(s.remove).toHaveBeenCalledWith("Podcasts/.Ep.dead.podnotes-partial");
	});

	it("never throws when listing fails (best-effort)", async () => {
		const list = vi.fn(async () => {
			throw new Error("list failed");
		});
		useAdapter({ writeBinary: vi.fn(), list, remove: vi.fn() });

		await expect(sweepStalePartials(adapter, "Podcasts", () => false)).resolves.toBeUndefined();
	});
});

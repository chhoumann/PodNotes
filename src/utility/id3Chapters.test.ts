import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchId3Chapters, readId3Chapters } from "./id3Chapters";
import { NetworkError, TimeoutError } from "./networkRequest";

const mockRequest = vi.hoisted(() => vi.fn());

vi.mock("./networkRequest", async (importOriginal) => ({
	...(await importOriginal<typeof import("./networkRequest")>()),
	requestWithTimeout: mockRequest,
}));

type Version = 3 | 4;

const latin1 = (text: string) => [0, ...Buffer.from(`${text}\0`, "latin1")];
const utf16le = (text: string) => [1, 0xff, 0xfe, ...Buffer.from(`${text}\0`, "utf16le")];
const utf16be = (text: string) => [1, 0xfe, 0xff, ...Buffer.from(`${text}\0`, "utf16le").swap16()];
const utf8 = (text: string) => [3, ...Buffer.from(text, "utf8")];

function size(value: number, version: Version): number[] {
	return version === 4
		? [21, 14, 7, 0].map((shift) => (value >> shift) & 0x7f)
		: [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff);
}

function frame(id: string, body: number[], version: Version, formatFlags = 0): number[] {
	return [...Buffer.from(id, "latin1"), ...size(body.length, version), 0, formatFlags, ...body];
}

function chap(id: string, startMs: number, subframes: number[], version: Version = 3): number[] {
	const times = [startMs, startMs + 1000, 0xffffffff, 0xffffffff].flatMap((value) =>
		size(value, 3),
	);
	return frame("CHAP", [...Buffer.from(`${id}\0`, "latin1"), ...times, ...subframes], version);
}

function tag(frames: number[], { version = 3 as Version, flags = 0, padding = 32 } = {}) {
	const body = [...frames, ...Array.from({ length: padding }, () => 0)];
	return Uint8Array.from([
		...Buffer.from("ID3"),
		version,
		0,
		flags,
		...size(body.length, 4),
		...body,
	]);
}

/** The chapters of `tag`, served as the start of a media file. */
const parse = (tag: Uint8Array) => readId3Chapters(async (start, end) => tag.slice(start, end));

describe("readId3Chapters", () => {
	it("reads each CHAP's start and title in start order, past the CTOC and chapter art", async () => {
		const v = 3;
		const chapters = await parse(
			tag([
				...frame("TIT2", latin1("Efer 756"), v),
				...frame("CTOC", [...Buffer.from("TOC\0"), 3, 2, ...Buffer.from("b\0a\0")], v),
				...chap("b", 838_381, [
					...frame("TIT2", latin1("Betty León [Voces de Ciencia]"), v),
					...frame(
						"APIC",
						Array.from({ length: 500 }, () => 0xff),
						v,
					),
				]),
				...chap("a", 152_006, [
					...frame(
						"APIC",
						Array.from({ length: 500 }, () => 0xff),
						v,
					),
					...frame("TIT2", latin1("Coidar a pel en verán"), v),
				]),
			]),
		);

		expect(chapters).toEqual([
			{ startTime: 152.006, title: "Coidar a pel en verán" },
			{ startTime: 838.381, title: "Betty León [Voces de Ciencia]" },
		]);
	});

	it("decodes UTF-16 with either byte order, and v2.4 UTF-8 with synchsafe sizes", async () => {
		expect(
			await parse(
				tag([
					...chap("chp0", 0, frame("TIT2", utf16le("🍕 Pizza"), 3)),
					...chap("chp1", 60_000, frame("TIT2", utf16be("Follow-up"), 3)),
				]),
			),
		).toEqual([
			{ startTime: 0, title: "🍕 Pizza" },
			{ startTime: 60, title: "Follow-up" },
		]);

		const long = "Ünïcode ".repeat(20).trim();
		expect(
			await parse(tag(chap("c", 5_000, frame("TIT2", utf8(long), 4), 4), { version: 4 })),
		).toEqual([{ startTime: 5, title: long }]);
	});

	it("keeps an untitled chapter and leaves transformed frames unread", async () => {
		const v = 3;
		expect(
			await parse(
				tag([
					...chap("a", 0, []),
					...chap("b", 30_000, frame("TIT2", latin1("Compressed"), v, 0x80)),
					...frame("CHAP", [...Buffer.from("c\0"), 0, 0], v, 0x40),
				]),
			),
		).toEqual([
			{ startTime: 0, title: "" },
			{ startTime: 30, title: "" },
		]);
	});

	it("skips an extended header", async () => {
		const extended = [0, 0, 0, 6, 0, 0, 0, 0, 0, 0];
		const chapter = chap("a", 1_000, frame("TIT2", latin1("After"), 3));

		expect(await parse(tag([...extended, ...chapter], { flags: 0x40 }))).toEqual([
			{ startTime: 1, title: "After" },
		]);
	});

	it("reads nothing from an unsynchronised, truncated, or missing tag", async () => {
		const chapter = chap("a", 0, frame("TIT2", latin1("Intro"), 3));

		expect(await parse(tag(chapter, { flags: 0x80 }))).toEqual([]);
		expect(await parse(tag(chapter).subarray(0, 30))).toEqual([]);
		expect(await parse(Uint8Array.from(Buffer.from("RIFF....WAVEfmt ")))).toEqual([]);
	});
});

describe("fetchId3Chapters", () => {
	const url = "https://pod.test/episode.mp3";
	const ranged = (bytes: Uint8Array) => ({
		status: 206,
		headers: {},
		arrayBuffer: bytes.slice().buffer,
	});

	beforeEach(() => {
		mockRequest.mockReset();
	});

	it("reads a small tag with one Range request", async () => {
		const small = tag(chap("a", 0, frame("TIT2", latin1("Intro"), 3)));
		mockRequest.mockResolvedValueOnce(ranged(small));

		await expect(fetchId3Chapters(url)).resolves.toEqual([{ startTime: 0, title: "Intro" }]);
		expect(mockRequest).toHaveBeenCalledExactlyOnceWith(url, {
			headers: { Range: "bytes=0-65535" },
			maxResponseBytes: 65_536,
			acceptedStatuses: [206],
		});
	});

	/** Answers each Range request with `bytes` of it. */
	const serve = (bytes: (start: number, end: number) => Uint8Array) =>
		mockRequest.mockImplementation(async (_url, options) => {
			const [start, last] = options.headers.Range.slice("bytes=".length)
				.split("-")
				.map(Number);
			return ranged(bytes(start, last + 1));
		});
	const requested = () =>
		mockRequest.mock.calls.reduce((sum, [, options]) => sum + options.maxResponseBytes, 0);

	it("passes over the cover art of a tag over 16 MiB, asking for nothing past the tag", async () => {
		const artBytes = 20 * 1024 * 1024;
		const before = Uint8Array.from([
			...Buffer.from("ID3"),
			3,
			0,
			0,
			0,
			0,
			0,
			0,
			...Buffer.from("APIC"),
			...size(artBytes, 3),
			0,
			0,
		]);
		const after = Uint8Array.from(chap("a", 90_000, frame("TIT2", latin1("Late"), 3)));
		const total = before.length + artBytes + after.length;
		before.set(size(total - 10, 4), 6);
		const media = new Uint8Array(total);
		media.set(before);
		media.set(after, before.length + artBytes);
		serve((start, end) => media.subarray(start, end));

		await expect(fetchId3Chapters(url)).resolves.toEqual([{ startTime: 90, title: "Late" }]);
		expect(requested()).toBeLessThan(200_000);
		expect(mockRequest.mock.calls.at(-1)?.[1].headers.Range).toBe(
			`bytes=${before.length + artBytes}-${total - 1}`,
		);
	});

	it("passes over a chapter's own art too", async () => {
		const art = Array.from({ length: 300_000 }, () => 0xff);
		const large = tag([
			...chap("a", 0, [...frame("APIC", art, 3), ...frame("TIT2", latin1("One"), 3)]),
			...chap("b", 5_000, [...frame("TIT2", latin1("Two"), 3), ...frame("APIC", art, 3)]),
			...chap("c", 9_000, frame("TIT2", latin1("Three"), 3)),
		]);
		serve((start, end) => large.subarray(start, end));

		await expect(fetchId3Chapters(url)).resolves.toEqual([
			{ startTime: 0, title: "One" },
			{ startTime: 5, title: "Two" },
			{ startTime: 9, title: "Three" },
		]);
		expect(requested()).toBeLessThan(300_000);
	});

	it("reads a tag of the largest size ID3v2 can state", async () => {
		const largest = 0x0fffffff + 10;
		const chapter = Uint8Array.from(chap("a", 1_000, frame("TIT2", utf8("Far"), 4), 4));
		const artBytes = largest - 20 - chapter.length;
		const head = Uint8Array.from([
			...Buffer.from("ID3"),
			4,
			0,
			0,
			0x7f,
			0x7f,
			0x7f,
			0x7f,
			...Buffer.from("APIC"),
			...size(artBytes, 4),
			0,
			0,
		]);
		serve((start, end) => {
			const bytes = new Uint8Array(end - start);
			if (start === 0) bytes.set(head);
			if (start === largest - chapter.length) bytes.set(chapter);
			return bytes;
		});

		await expect(fetchId3Chapters(url)).resolves.toEqual([{ startTime: 1, title: "Far" }]);
	});

	it("tries again after a network failure, but not after a server that ignores Range", async () => {
		mockRequest.mockRejectedValueOnce(new TimeoutError());
		await expect(fetchId3Chapters(url)).resolves.toBeUndefined();
		mockRequest.mockRejectedValueOnce(new NetworkError("unexpected-status", 503));
		await expect(fetchId3Chapters(url)).resolves.toBeUndefined();

		mockRequest.mockRejectedValueOnce(new NetworkError("unexpected-status", 200));
		await expect(fetchId3Chapters(url)).resolves.toEqual([]);
	});
});

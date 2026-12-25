import type { Chapter } from "src/types/Chapter";
import { NetworkError, requestWithTimeout } from "./networkRequest";
import { normalizeChapters } from "./normalizeChapters";

const HEADER_BYTES = 10;
/** The least one request asks for, so small frames in a row share one. */
const REQUEST_BYTES = 64 * 1024;
const RETRYABLE: ReadonlySet<string> = new Set(["timeout", "transport-failure", "aborted"]);
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);
const TEXT_ENCODINGS = ["iso-8859-1", "utf-16le", "utf-16be", "utf-8"];

/** The bytes `start` to `end` of the media, or fewer when it ends before that. */
type ReadBytes = (start: number, end: number) => Promise<Uint8Array>;

/** The tag does not hold what its sizes say, so none of it is trusted. */
class BrokenTagError extends Error {}

/**
 * The ID3 chapters at the start of the media at `url`, read with Range requests for the
 * frames that matter, so cover art of any size is passed over. Undefined when the network
 * failed, so a later call tries again.
 */
export async function fetchId3Chapters(url: string): Promise<Chapter[] | undefined> {
	try {
		return await readId3Chapters((start, end) => fetchBytes(url, start, end));
	} catch (error) {
		// A server that ignores Range answers with the whole file, and asking again would too.
		const retryable =
			error instanceof NetworkError &&
			(RETRYABLE.has(error.code) || RETRYABLE_STATUSES.has(error.status ?? 0));
		return retryable ? undefined : [];
	}
}

async function fetchBytes(url: string, start: number, end: number): Promise<Uint8Array> {
	const response = await requestWithTimeout(url, {
		headers: { Range: `bytes=${start}-${end - 1}` },
		maxResponseBytes: end - start,
		acceptedStatuses: [206],
	});
	return new Uint8Array(response.arrayBuffer);
}

/** The bytes of an ID3v2.3 or v2.4 tag from its header on, or undefined when `bytes` starts with none. */
function id3TagSize(bytes: Uint8Array): number | undefined {
	if (bytes.length < HEADER_BYTES) return undefined;
	const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
	if (magic !== "ID3" || (bytes[3] !== 3 && bytes[3] !== 4)) return undefined;
	const size = synchsafe(bytes, 6);
	return size === undefined ? undefined : HEADER_BYTES + size;
}

/** The CHAP frames of the ID3v2.3 or v2.4 tag that `read` starts with. */
export async function readId3Chapters(read: ReadBytes): Promise<Chapter[]> {
	let held = await read(0, REQUEST_BYTES);
	let heldFrom = 0;
	const size = id3TagSize(held);
	if (!size) return [];
	const version = held[3];
	const flags = held[5];
	// Podcast tags are not unsynchronised, and undoing it would rewrite every frame.
	if (flags & 0x80) return [];
	// A media file shorter than its tag is cut off.
	if (held.length < Math.min(size, REQUEST_BYTES)) return [];

	const bytesAt = async (start: number, end: number): Promise<Uint8Array> => {
		if (end > size) throw new BrokenTagError();
		if (start < heldFrom || end > heldFrom + held.length) {
			held = await read(start, Math.min(size, Math.max(end, start + REQUEST_BYTES)));
			heldFrom = start;
			if (held.length < end - start) throw new BrokenTagError();
		}
		return held.subarray(start - heldFrom, end - heldFrom);
	};
	/** The frames between `at` and `end`, read one header at a time. */
	async function* framesIn(at: number, end: number) {
		while (at + HEADER_BYTES <= end) {
			const header = await bytesAt(at, at + HEADER_BYTES);
			if (header[0] === 0) return;
			const id = String.fromCharCode(...header.subarray(0, 4));
			const length = version === 4 ? synchsafe(header, 4) : uint32(header, 4);
			// Compressed, encrypted or otherwise transformed frames are left unread.
			const plain = header[9] === 0;
			const body = at + HEADER_BYTES;
			at = body + (length ?? Infinity);
			if (at > end) return;
			if (plain) yield { id, start: body, end: at };
		}
	}

	let start = HEADER_BYTES;
	if (flags & 0x40) {
		const field = await bytesAt(start, start + 4);
		const extended = version === 4 ? synchsafe(field, 0) : uint32(field, 0) + 4;
		if (extended === undefined) return [];
		start += extended;
	}
	const chapters: Chapter[] = [];
	for await (const chap of framesIn(start, size)) {
		if (chap.id !== "CHAP") continue;
		// An element ID ended by a zero, then four times of 4 bytes.
		let idEnd = chap.start;
		while (idEnd < chap.end && (await bytesAt(idEnd, idEnd + 1))[0] !== 0) idEnd++;
		if (idEnd + 17 > chap.end) continue;
		const startTime = uint32(await bytesAt(idEnd + 1, idEnd + 5), 0) / 1000;
		let title = "";
		for await (const sub of framesIn(idEnd + 17, chap.end)) {
			if (sub.id !== "TIT2") continue;
			title = decodeText(await bytesAt(sub.start, sub.end));
			break;
		}
		chapters.push({ startTime, title });
	}
	return normalizeChapters(chapters);
}

function decodeText(body: Uint8Array): string {
	const text = body.subarray(1);
	const bigEndian = body[0] === 1 && text[0] === 0xfe && text[1] === 0xff;
	const label = bigEndian ? "utf-16be" : TEXT_ENCODINGS[body[0]];
	if (!label) return "";
	return new TextDecoder(label).decode(text).split("\0")[0];
}

function uint32(bytes: Uint8Array, at: number): number {
	return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

function synchsafe(bytes: Uint8Array, at: number): number | undefined {
	const parts = bytes.subarray(at, at + 4);
	if (parts.length < 4 || parts.some((part) => part > 0x7f)) return undefined;
	return (parts[0] << 21) | (parts[1] << 14) | (parts[2] << 7) | parts[3];
}

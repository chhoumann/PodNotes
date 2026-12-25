import { requestUrl, type RequestUrlResponse } from "obsidian";
import { isPlainObject } from "src/persistence/codecUtils";
import { assertFetchableUrl } from "./assertFetchableUrl";
import { ownRecord } from "./ownRecord";

/** The longest delay a timer takes. A longer one overflows 32 bits and fires at once. */
export const MAX_NETWORK_TIMEOUT_MS = 2_147_483_647;

const ARRAY_BUFFER_BYTE_LENGTH_DESCRIPTOR = Object.getOwnPropertyDescriptor(
	ArrayBuffer.prototype,
	"byteLength",
);

export type NetworkErrorCode =
	| "invalid-options"
	| "unsafe-target"
	| "request-too-large"
	| "response-too-large"
	| "unexpected-status"
	| "timeout"
	| "aborted"
	| "transport-failure"
	| "invalid-response";

const ERROR_MESSAGES = {
	"invalid-options": "Network request options are invalid.",
	"unsafe-target": "Network request target is not allowed.",
	"request-too-large": "Network request body exceeds the configured limit.",
	"response-too-large": "Network response exceeds the configured limit.",
	"unexpected-status": "Network response status is not accepted.",
	timeout: "Network request timed out.",
	aborted: "Network request was aborted.",
	"transport-failure": "Network request failed.",
	"invalid-response": "Network response is invalid.",
} as const satisfies Record<NetworkErrorCode, string>;
const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set(Object.keys(ERROR_MESSAGES));

function isHttpStatus(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 100 && (value as number) <= 599;
}

export class NetworkError extends Error {
	public readonly status?: number;

	constructor(
		public readonly code: NetworkErrorCode,
		status?: number,
	) {
		const safeStatus =
			code === "unexpected-status" && isHttpStatus(status) ? status : undefined;
		super(
			safeStatus === undefined
				? ERROR_MESSAGES[code]
				: `Network response returned HTTP ${safeStatus}.`,
		);
		this.name = "NetworkError";
		this.status = safeStatus;
	}
}

export class TimeoutError extends NetworkError {
	constructor() {
		super("timeout");
		this.name = "TimeoutError";
	}
}

function copyRedactedNetworkError(error: unknown, fallbackCode: NetworkErrorCode): NetworkError {
	try {
		if (error instanceof NetworkError) {
			const code: unknown = error.code;
			if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) {
				const validatedCode = code as NetworkErrorCode;
				return validatedCode === "timeout"
					? new TimeoutError()
					: new NetworkError(validatedCode, error.status);
			}
		}
	} catch {
		// Hostile getters/proxies are replaced by the stable fallback below.
	}
	return new NetworkError(fallbackCode);
}

export interface NetworkRequestOptions {
	/** Without one, the request ends when the transport or `signal` ends it. */
	readonly timeoutMs?: number;
	/** Unlimited without one, as is `maxResponseBytes`. */
	readonly maxRequestBodyBytes?: number;
	readonly maxResponseBytes?: number;
	readonly acceptedStatuses?: readonly number[];
	readonly signal?: AbortSignal;
	readonly method?: string;
	readonly contentType?: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly body?: string | ArrayBuffer;
	/** Lets the target be on this device or a private network. See `TargetPolicyOptions`. */
	readonly privateHosts?: boolean;
	/** @internal Trusted test seam. Never populate from application or user input. */
	readonly request?: NetworkRequestImplementation;
}

export interface NetworkRequestParameters {
	readonly url: string;
	readonly method?: string;
	readonly contentType?: string;
	readonly headers?: Record<string, string>;
	readonly body?: string | ArrayBuffer;
	readonly throw: false;
}

export type NetworkRequestImplementation = (
	parameters: NetworkRequestParameters,
) => PromiseLike<RequestUrlResponse>;

interface PreparedNetworkRequestOptions {
	readonly timeoutMs?: number;
	readonly maxRequestBodyBytes: number;
	readonly maxResponseBytes: number;
	readonly acceptedStatuses?: ReadonlySet<number>;
	readonly signal?: PreparedAbortSignal;
	readonly method?: string;
	readonly contentType?: string;
	readonly headers?: Record<string, string>;
	readonly body?: string | ArrayBuffer;
	readonly privateHosts: boolean;
	readonly request: NetworkRequestImplementation;
}

interface NetworkRequestOptionsSnapshot {
	readonly timeoutMs: unknown;
	readonly maxRequestBodyBytes: unknown;
	readonly maxResponseBytes: unknown;
	readonly acceptedStatuses: unknown;
	readonly signal: unknown;
	readonly method: unknown;
	readonly contentType: unknown;
	readonly headers: unknown;
	readonly body: unknown;
	readonly privateHosts: unknown;
	readonly request: unknown;
}

interface PreparedAbortSignal {
	readonly target: AbortSignal;
	readonly addEventListener: EventTarget["addEventListener"];
	readonly removeEventListener: EventTarget["removeEventListener"];
}

export interface NetworkBinaryResponse {
	readonly status: number;
	readonly headers: Record<string, string>;
	readonly arrayBuffer: ArrayBuffer;
}

interface NetworkTextResponse {
	readonly status: number;
	readonly arrayBuffer: ArrayBuffer;
	readonly text: string;
}

function invalidOptions(): NetworkError {
	return new NetworkError("invalid-options");
}

function isNonNegativeSafeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function prepareAbortSignal(value: unknown): PreparedAbortSignal | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null) throw invalidOptions();

	try {
		const addEventListener: unknown = Reflect.get(value, "addEventListener");
		const removeEventListener: unknown = Reflect.get(value, "removeEventListener");
		if (typeof addEventListener !== "function" || typeof removeEventListener !== "function") {
			throw invalidOptions();
		}
		return {
			target: value as AbortSignal,
			addEventListener: addEventListener as EventTarget["addEventListener"],
			removeEventListener: removeEventListener as EventTarget["removeEventListener"],
		};
	} catch {
		throw invalidOptions();
	}
}

function readAbortState(signal: PreparedAbortSignal): boolean {
	try {
		const aborted: unknown = Reflect.get(signal.target, "aborted");
		if (typeof aborted !== "boolean") throw invalidOptions();
		return aborted;
	} catch {
		throw invalidOptions();
	}
}

function addAbortListener(signal: PreparedAbortSignal, listener: EventListener): void {
	try {
		Reflect.apply(signal.addEventListener, signal.target, ["abort", listener, { once: true }]);
	} catch {
		throw invalidOptions();
	}
}

function removeAbortListener(signal: PreparedAbortSignal, listener: EventListener): void {
	try {
		Reflect.apply(signal.removeEventListener, signal.target, ["abort", listener]);
	} catch {
		// Cleanup must never prevent the already-chosen result from settling.
	}
}

function arrayBufferByteLength(value: unknown): number | undefined {
	if (
		typeof value !== "object" ||
		value === null ||
		ARRAY_BUFFER_BYTE_LENGTH_DESCRIPTOR?.get === undefined
	) {
		return undefined;
	}
	try {
		const byteLength: unknown = ARRAY_BUFFER_BYTE_LENGTH_DESCRIPTOR.get.call(value);
		return typeof byteLength === "number" && Number.isSafeInteger(byteLength) && byteLength >= 0
			? byteLength
			: undefined;
	} catch {
		// Reject views, SharedArrayBuffer, proxies, and objects spoofing toStringTag.
		return undefined;
	}
}

function copyHeaders(value: unknown): Record<string, string> | undefined {
	if (value === undefined) return undefined;
	if (!isPlainObject(value)) {
		throw invalidOptions();
	}

	try {
		const headers = ownRecord<string>();
		for (const [name, headerValue] of Object.entries(value)) {
			if (typeof headerValue !== "string") throw invalidOptions();
			headers[name] = headerValue;
		}
		return headers;
	} catch {
		throw invalidOptions();
	}
}

/** Each field read once, in order, so a getter cannot answer differently later. */
function readFields<K extends string>(value: object, keys: readonly K[]): Record<K, unknown> {
	const fields = {} as Record<K, unknown>;
	for (const key of keys) fields[key] = Reflect.get(value, key);
	return fields;
}

function snapshotOptions(value: unknown): NetworkRequestOptionsSnapshot {
	if (!isPlainObject(value)) {
		throw invalidOptions();
	}

	try {
		return readFields(value, [
			"timeoutMs",
			"maxRequestBodyBytes",
			"maxResponseBytes",
			"acceptedStatuses",
			"signal",
			"method",
			"contentType",
			"headers",
			"body",
			"privateHosts",
			"request",
		]);
	} catch {
		throw invalidOptions();
	}
}

function copyAcceptedStatuses(value: unknown): ReadonlySet<number> | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) throw invalidOptions();

	try {
		const length: unknown = Reflect.get(value, "length");
		// There are exactly 500 valid HTTP status codes in the accepted domain.
		if (!Number.isSafeInteger(length) || (length as number) < 1 || (length as number) > 500) {
			throw invalidOptions();
		}

		const statuses = new Set<number>();
		for (let index = 0; index < (length as number); index += 1) {
			const status: unknown = Reflect.get(value, String(index));
			if (!isHttpStatus(status)) throw invalidOptions();
			statuses.add(status);
		}
		return statuses;
	} catch {
		throw invalidOptions();
	}
}

function prepareOptions(value: unknown): PreparedNetworkRequestOptions {
	try {
		const snapshot = snapshotOptions(value);
		const timeoutMs = snapshot.timeoutMs ?? undefined;
		const maxRequestBodyBytes = snapshot.maxRequestBodyBytes ?? Number.MAX_SAFE_INTEGER;
		const maxResponseBytes = snapshot.maxResponseBytes ?? Number.MAX_SAFE_INTEGER;

		if (
			(timeoutMs !== undefined &&
				(!isNonNegativeSafeInteger(timeoutMs) ||
					timeoutMs < 1 ||
					timeoutMs > MAX_NETWORK_TIMEOUT_MS)) ||
			!isNonNegativeSafeInteger(maxRequestBodyBytes) ||
			!isNonNegativeSafeInteger(maxResponseBytes)
		) {
			throw invalidOptions();
		}

		if (snapshot.method !== undefined && typeof snapshot.method !== "string") {
			throw invalidOptions();
		}
		if (snapshot.contentType !== undefined && typeof snapshot.contentType !== "string") {
			throw invalidOptions();
		}
		if (snapshot.request !== undefined && typeof snapshot.request !== "function") {
			throw invalidOptions();
		}
		if (snapshot.privateHosts !== undefined && typeof snapshot.privateHosts !== "boolean") {
			throw invalidOptions();
		}

		const acceptedStatuses = copyAcceptedStatuses(snapshot.acceptedStatuses);
		const signal = prepareAbortSignal(snapshot.signal);
		const headers = copyHeaders(snapshot.headers);
		const body = validateRequestBody(snapshot.body, maxRequestBodyBytes);

		return {
			timeoutMs,
			maxRequestBodyBytes,
			maxResponseBytes,
			acceptedStatuses,
			signal,
			method: snapshot.method,
			contentType: snapshot.contentType,
			headers,
			body,
			privateHosts: snapshot.privateHosts === true,
			request: (snapshot.request as NetworkRequestImplementation | undefined) ?? requestUrl,
		};
	} catch (error) {
		throw copyRedactedNetworkError(error, "invalid-options");
	}
}

function boundedUtf8ByteLength(value: string, maximumBytes: number): number | null {
	let bytes = 0;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		let added: number;
		if (code <= 0x7f) added = 1;
		else if (code <= 0x7ff) added = 2;
		else if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				added = 4;
				index += 1;
			} else added = 3;
		} else added = 3;

		if (added > maximumBytes - bytes) return null;
		bytes += added;
	}
	return bytes;
}

function validateRequestBody(
	value: unknown,
	maximumBytes: number,
): string | ArrayBuffer | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "string") {
		if (boundedUtf8ByteLength(value, maximumBytes) === null) {
			throw new NetworkError("request-too-large");
		}
		return value;
	}

	const bufferBytes = arrayBufferByteLength(value);
	if (bufferBytes === undefined) throw invalidOptions();
	if (bufferBytes > maximumBytes) throw new NetworkError("request-too-large");
	return value as ArrayBuffer;
}

function assertTarget(rawUrl: string, privateHosts: boolean): string {
	try {
		const validated = assertFetchableUrl(rawUrl, { privateHosts });
		return validated.href;
	} catch {
		throw new NetworkError("unsafe-target");
	}
}

function runNativeRequest(
	request: NetworkRequestImplementation,
	parameters: NetworkRequestParameters,
	timeoutMs: number | undefined,
	signal: PreparedAbortSignal | undefined,
): Promise<RequestUrlResponse> {
	return new Promise((resolve, reject) => {
		let settled = false;
		let timeoutId: number | undefined;
		let listenerRegistered = false;

		const cleanup = () => {
			if (timeoutId !== undefined) window.clearTimeout(timeoutId);
			if (signal && listenerRegistered) removeAbortListener(signal, onAbort);
		};
		const rejectOnce = (error: NetworkError) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(error);
		};
		const resolveOnce = (response: RequestUrlResponse) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(response);
		};
		const onAbort = () => rejectOnce(new NetworkError("aborted"));

		try {
			if (signal) {
				listenerRegistered = true;
				addAbortListener(signal, onAbort);
				if (readAbortState(signal)) onAbort();
			}
			if (settled) return;
			if (timeoutMs !== undefined) {
				timeoutId = window.setTimeout(() => rejectOnce(new TimeoutError()), timeoutMs);
			}
		} catch {
			rejectOnce(invalidOptions());
			return;
		}

		let pendingRequest: PromiseLike<RequestUrlResponse>;
		try {
			pendingRequest = request(parameters);
		} catch (error) {
			rejectOnce(copyRedactedNetworkError(error, "transport-failure"));
			return;
		}

		// requestUrl buffers natively and exposes no cancellation primitive. Always
		// attach both handlers so a response or rejection arriving after our logical
		// timeout/abort is observed instead of becoming an unhandled rejection.
		void Promise.resolve(pendingRequest).then(resolveOnce, () => {
			rejectOnce(new NetworkError("transport-failure"));
		});
	});
}

interface CommonResponseSnapshot {
	readonly status: number;
	readonly arrayBuffer: ArrayBuffer;
}

interface BinaryResponseFields {
	readonly status: unknown;
	readonly headers: unknown;
	readonly arrayBuffer: unknown;
}

interface TextResponseFields {
	readonly status: unknown;
	readonly arrayBuffer: unknown;
	readonly text: unknown;
}

function snapshotBinaryResponseFields(value: object): BinaryResponseFields {
	try {
		return readFields(value, ["status", "headers", "arrayBuffer"]);
	} catch {
		throw new NetworkError("invalid-response");
	}
}

function snapshotTextResponseFields(value: object): TextResponseFields {
	try {
		return readFields(value, ["status", "arrayBuffer", "text"]);
	} catch {
		throw new NetworkError("invalid-response");
	}
}

function createCommonResponseSnapshot(
	status: unknown,
	arrayBuffer: unknown,
): CommonResponseSnapshot {
	if (!isHttpStatus(status)) throw new NetworkError("invalid-response");
	return { status, arrayBuffer: arrayBuffer as ArrayBuffer };
}

function copyResponseHeaders(value: unknown): Record<string, string> {
	if (!isPlainObject(value)) {
		throw new NetworkError("invalid-response");
	}

	try {
		const headers = ownRecord<string>();
		for (const [name, headerValue] of Object.entries(value)) {
			// Obsidian's desktop requestUrl returns Set-Cookie as an array of strings.
			const combined: unknown =
				Array.isArray(headerValue) && headerValue.every((item) => typeof item === "string")
					? headerValue.join(", ")
					: headerValue;
			if (typeof combined !== "string") {
				throw new NetworkError("invalid-response");
			}
			headers[name] = combined;
		}
		return Object.freeze(headers);
	} catch {
		throw new NetworkError("invalid-response");
	}
}

function validateCommonResponse(
	response: CommonResponseSnapshot,
	maximumBytes: number,
	acceptedStatuses: ReadonlySet<number> | undefined,
): void {
	const responseBytes = arrayBufferByteLength(response.arrayBuffer);
	if (responseBytes === undefined) throw new NetworkError("invalid-response");
	if (responseBytes > maximumBytes) throw new NetworkError("response-too-large");

	const accepted = acceptedStatuses
		? acceptedStatuses.has(response.status)
		: response.status >= 200 && response.status < 300;
	if (!accepted) throw new NetworkError("unexpected-status", response.status);
}

function validateBinaryResponse(
	value: unknown,
	maximumBytes: number,
	acceptedStatuses: ReadonlySet<number> | undefined,
): NetworkBinaryResponse {
	try {
		if (typeof value !== "object" || value === null) {
			throw new NetworkError("invalid-response");
		}
		const { status, headers, arrayBuffer } = snapshotBinaryResponseFields(value);
		const response = createCommonResponseSnapshot(status, arrayBuffer);
		const copiedHeaders = copyResponseHeaders(headers);
		validateCommonResponse(response, maximumBytes, acceptedStatuses);
		return Object.freeze({ ...response, headers: copiedHeaders });
	} catch (error) {
		throw copyRedactedNetworkError(error, "invalid-response");
	}
}

function validateTextResponse(
	value: unknown,
	maximumBytes: number,
	acceptedStatuses: ReadonlySet<number> | undefined,
): NetworkTextResponse {
	try {
		if (typeof value !== "object" || value === null) {
			throw new NetworkError("invalid-response");
		}
		const { status, arrayBuffer, text } = snapshotTextResponseFields(value);
		if (typeof text !== "string") throw new NetworkError("invalid-response");
		const response = createCommonResponseSnapshot(status, arrayBuffer);
		validateCommonResponse(response, maximumBytes, acceptedStatuses);
		if (boundedUtf8ByteLength(text, maximumBytes) === null) {
			throw new NetworkError("response-too-large");
		}
		return Object.freeze({ ...response, text });
	} catch (error) {
		throw copyRedactedNetworkError(error, "invalid-response");
	}
}

/**
 * Validated, redacted boundary around Obsidian's CORS-free `requestUrl` transport.
 *
 * `requestUrl` does not expose redirect hops, the final URL, DNS answers, the
 * connected peer, native cancellation, or an incremental response stream. A
 * timeout or abort therefore settles only this logical operation: the native
 * request may finish later and its fully buffered response is observed and
 * discarded. The response byte ceiling is enforced immediately after that
 * native buffering completes, so it bounds consumers but cannot cap native
 * allocation while bytes are in flight.
 */
async function requestProjected<T>(
	url: string,
	options: NetworkRequestOptions,
	project: (
		value: unknown,
		maximumBytes: number,
		acceptedStatuses: ReadonlySet<number> | undefined,
	) => T,
): Promise<T> {
	const prepared = prepareOptions(options);
	const parameters: NetworkRequestParameters = {
		method: prepared.method,
		contentType: prepared.contentType,
		headers: prepared.headers,
		body: prepared.body,
		throw: false,
		// Keep the target gate as the final validation before listener registration.
		url: assertTarget(url, prepared.privateHosts),
	};
	const response = await runNativeRequest(
		prepared.request,
		parameters,
		prepared.timeoutMs,
		prepared.signal,
	);
	return project(response, prepared.maxResponseBytes, prepared.acceptedStatuses);
}

/** Fetch a stable binary response without touching eager text or JSON accessors. */
export async function requestWithTimeout(
	url: string,
	options: NetworkRequestOptions = {},
): Promise<NetworkBinaryResponse> {
	return requestProjected(url, options, validateBinaryResponse);
}

/** Fetch text along with the status and headers, for a caller that handles HTTP caching. */
export async function requestText(
	url: string,
	options: NetworkRequestOptions = {},
): Promise<{ status: number; headers: Record<string, string>; text: string }> {
	return requestProjected(url, options, (value, maximumBytes, acceptedStatuses) => {
		const { status, text } = validateTextResponse(value, maximumBytes, acceptedStatuses);
		try {
			const { headers } = readFields(value as object, ["headers"]);
			return { status, text, headers: copyResponseHeaders(headers) };
		} catch (error) {
			throw copyRedactedNetworkError(error, "invalid-response");
		}
	});
}

/** Fetch and decode JSON from the stable text projection. */
export async function fetchJsonWithTimeout<T>(
	url: string,
	options: NetworkRequestOptions = {},
): Promise<T> {
	const response = await requestProjected(url, options, validateTextResponse);
	try {
		return JSON.parse(response.text) as T;
	} catch {
		throw new NetworkError("invalid-response");
	}
}

/** Fetch text through the same request boundary. */
export async function fetchTextWithTimeout(
	url: string,
	options: NetworkRequestOptions = {},
): Promise<string> {
	return (await requestProjected(url, options, validateTextResponse)).text;
}

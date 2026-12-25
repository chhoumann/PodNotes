import { MAX_NETWORK_TIMEOUT_MS, requestWithTimeout } from "src/utility/networkRequest";
import type { Provider, ProviderRequest, Send } from "./providers/types";

/** Why a transcription failed, as the user can act on it. */
export type FailureKind =
	| "auth"
	| "credits"
	| "model-unavailable"
	| "privacy"
	| "rejected"
	| "unfetched"
	| "format"
	| "rate-limited"
	| "server"
	| "too-large"
	| "network"
	| "empty";

export class TranscriptionError extends Error {
	constructor(
		readonly kind: FailureKind,
		message: string,
		/** How long the server asked to wait before another send. */
		readonly retryAfterMs?: number,
	) {
		super(message);
		this.name = "TranscriptionError";
	}
}

/** What a failure sentence names. */
export interface FailureContext {
	readonly provider: string;
	readonly model: string;
	/** The host and port of a server at an address the user entered. */
	readonly server?: string;
}

/**
 * The sentence the user reads for each failure. PodNotes writes all of them: a provider's
 * own error text can quote the address it was sent, so it is never shown or logged.
 */
const SENTENCES: Record<FailureKind, (context: FailureContext, status?: number) => string> = {
	auth: ({ provider, server }) =>
		`${server ? `The server at ${server}` : provider} rejected the API key. Check it in the transcript settings.`,
	credits: ({ provider }) =>
		`Your ${provider} account is out of credit. Add credit there, then try again.`,
	"model-unavailable": ({ provider, model, server }) =>
		server
			? `The server at ${server} has no ${model} model at that address. Check the address and the model in the transcript settings.`
			: `${provider} does not offer the ${model} model to this API key.`,
	privacy: ({ provider, model }) =>
		`${provider} does not offer the ${model} model under your ${provider} privacy settings. Change them there, or choose another model in the transcript settings.`,
	rejected: ({ provider }) => `${provider} could not transcribe this audio.`,
	"too-large": ({ provider }) => `${provider} refused this audio as too large.`,
	unfetched: ({ provider }) => `${provider} could not fetch the episode.`,
	format: ({ provider }) => `${provider} did not answer in a format PodNotes reads.`,
	"rate-limited": ({ provider }) =>
		`${provider} is limiting how fast your key may be used. Try again in a few minutes.`,
	server: ({ provider }, status) => `${provider} failed (HTTP ${status}). Try again later.`,
	network: ({ provider, server }) =>
		server
			? `PodNotes could not reach the server at ${server}. Check the address in the transcript settings.`
			: `Could not reach ${provider}. Check your connection.`,
	empty: ({ provider }) => `${provider} found no speech in this episode.`,
};

export function failure(
	kind: FailureKind,
	context: FailureContext,
	status?: number,
	retryAfterMs?: number,
): TranscriptionError {
	return new TranscriptionError(kind, SENTENCES[kind](context, status), retryAfterMs);
}

/** The failures another send can get past. */
const RETRIED: ReadonlySet<FailureKind> = new Set(["rate-limited", "server", "network"]);
/** Sends that may fail with no word from the server on when to try again. */
const MAX_UNGUIDED_SENDS = 3;
const EVERY_HTTP_STATUS = Array.from({ length: 500 }, (_, index) => 100 + index);

function kindOf(status: number): FailureKind {
	if (status === 401 || status === 403) return "auth";
	if (status === 402) return "credits";
	if (status === 404) return "model-unavailable";
	if (status === 413) return "too-large";
	if (status === 429) return "rate-limited";
	if (status === 408 || status === 409 || status >= 500) return "server";
	return "rejected";
}

/**
 * A request goes out again only after a failure another send can get past. A server that
 * says how long to wait is asked again after that long, as often as it says so, until the
 * job is aborted. One that does not say gets three sends, since each uploads the audio
 * again and may be billed.
 * requestUrl is used because providers do not allow Obsidian's origin, which rules out `fetch`.
 */
export function createSender(
	readFailure: Provider["failure"],
	context: FailureContext,
	signal: AbortSignal,
	/** Told how long a server asked to wait before the next send. */
	onWait?: (delayMs: number) => void,
): Send {
	// Only an address the user entered may be on their own machine or network.
	const privateHosts = context.server !== undefined;
	const sendOnce = async (request: ProviderRequest): Promise<unknown> => {
		const { body, contentType } = await encode(request);
		let response;
		try {
			response = await requestWithTimeout(request.url, {
				method: "POST",
				headers: request.headers,
				contentType,
				body,
				acceptedStatuses: EVERY_HTTP_STATUS,
				privateHosts,
				signal,
			});
		} catch {
			if (signal.aborted) throw signal.reason;
			throw failure("network", context);
		}

		const { status } = response;
		const answered = status >= 200 && status < 300;
		let json: unknown;
		try {
			json = JSON.parse(new TextDecoder().decode(response.arrayBuffer));
		} catch {
			if (answered) throw failure("server", context, status);
		}
		if (answered) return json;
		throw failure(
			readFailure?.(status, json) ?? kindOf(status),
			context,
			status,
			serverRetryDelayMs(new Headers(response.headers)),
		);
	};

	return async (request) => {
		for (let unguided = 0; ;) {
			try {
				return await sendOnce(request);
			} catch (error) {
				if (!(error instanceof TranscriptionError) || !RETRIED.has(error.kind)) throw error;
				// Asking for no wait at all is no guidance, and would send in a tight loop.
				if (error.retryAfterMs) {
					onWait?.(error.retryAfterMs);
					await wait(error.retryAfterMs, signal);
				} else {
					if (++unguided >= MAX_UNGUIDED_SENDS) throw error;
					await wait(1000 * unguided, signal);
				}
			}
		}
	};
}

/** The bytes `form` adds to the files in it when sent. */
export async function multipartOverhead(form: FormData): Promise<number> {
	const { body } = await encode({ url: "https://localhost/", headers: {}, body: form });
	return body.byteLength;
}

async function encode({
	url,
	body,
}: ProviderRequest): Promise<{ body: ArrayBuffer; contentType: string | undefined }> {
	if (body instanceof File) return { body: await body.arrayBuffer(), contentType: body.type };
	if (body instanceof FormData) {
		// The platform writes the multipart body and picks its boundary.
		const multipart = new Request(url, { method: "POST", body });
		return {
			body: await multipart.arrayBuffer(),
			contentType: multipart.headers.get("content-type") ?? undefined,
		};
	}
	return {
		body: new TextEncoder().encode(JSON.stringify(body)).buffer,
		contentType: "application/json",
	};
}

/** How long the server's `Retry-After` asks to wait. */
function serverRetryDelayMs(headers: Headers): number | undefined {
	let delayMs = parseFloat(headers.get("retry-after-ms") ?? "");
	const retryAfter = headers.get("retry-after");
	if (Number.isNaN(delayMs) && retryAfter) {
		const seconds = parseFloat(retryAfter);
		delayMs = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000;
	}
	return delayMs >= 0 ? delayMs : undefined;
}

async function wait(delayMs: number, signal: AbortSignal): Promise<void> {
	// A timer holds at most 32 bits, so a longer wait takes several.
	for (let left = delayMs; left > 0; left -= MAX_NETWORK_TIMEOUT_MS) {
		await sleep(Math.min(left, MAX_NETWORK_TIMEOUT_MS), signal);
	}
}

function sleep(delayMs: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			window.clearTimeout(timeout);
			reject(
				signal.reason instanceof Error
					? signal.reason
					: new Error(String(signal.reason ?? "Aborted")),
			);
		};
		const timeout = window.setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, delayMs);
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
	});
}

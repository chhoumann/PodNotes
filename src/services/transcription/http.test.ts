// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { providerMock } from "../../../tests/mocks/providerRequestUrl";
import { createSender } from "./http";

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<typeof import("obsidian")>()),
	requestUrl: (await import("../../../tests/mocks/providerRequestUrl")).providerRequestUrl,
}));

const DAY_MS = 86_400_000;
const request = { url: "https://api.example.com/", headers: {}, body: {} };

beforeEach(() => {
	vi.useFakeTimers();
	providerMock.mockReset();
});

afterEach(() => {
	vi.useRealTimers();
});

test("waits out a Retry-After longer than one timer can hold", async () => {
	providerMock
		.mockResolvedValueOnce(
			new Response("", { status: 503, headers: { "retry-after": `${30 * 86_400}` } }),
		)
		.mockResolvedValueOnce(Response.json({ ok: true }));
	const send = createSender(
		undefined,
		{ provider: "Example", model: "example" },
		new AbortController().signal,
	);

	const answer = send(request);
	await vi.advanceTimersByTimeAsync(30 * DAY_MS - 1);
	expect(providerMock).toHaveBeenCalledOnce();
	await vi.advanceTimersByTimeAsync(1);

	await expect(answer).resolves.toEqual({ ok: true });
});

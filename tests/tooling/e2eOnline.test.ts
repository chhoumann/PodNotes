import type { ObsidianClient } from "obsidian-e2e";
import { describe, expect, it } from "vitest";
import { setOffline } from "../e2e/journey/actions";

type NetworkParams = {
	offline: boolean;
	latency: number;
	downloadThroughput: number;
	uploadThroughput: number;
};

/**
 * Models Chromium's Network.emulateNetworkConditions semantics: emulation is
 * active only when offline is true or latency/throughput throttling is set;
 * clearing it reverts navigator.onLine to the OS network state.
 */
function createFakeRenderer(osOnline: boolean) {
	let emulatedOffline: boolean | undefined;
	const cdpCalls: NetworkParams[] = [];
	const events: Array<"online" | "offline"> = [];
	const isOnline = () => (emulatedOffline === undefined ? osOnline : !emulatedOffline);

	const client = {
		async exec(command: string, args?: { method?: string; params?: string }) {
			if (command !== "dev:cdp" || args?.method !== "Network.emulateNetworkConditions") {
				throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
			}
			const before = isOnline();
			const params = JSON.parse(args.params ?? "{}") as NetworkParams;
			cdpCalls.push(params);
			const active =
				params.offline ||
				params.latency > 0 ||
				params.downloadThroughput >= 0 ||
				params.uploadThroughput >= 0;
			emulatedOffline = active ? params.offline : undefined;
			const after = isOnline();
			if (after !== before) events.push(after ? "online" : "offline");
			return { stdout: "" };
		},
		dev: {
			async evalJson<T>(code: string): Promise<T> {
				if (code === "navigator.onLine") return isOnline() as T;
				if (code === "navigator.onLine === true") return (isOnline() === true) as T;
				if (code === "navigator.onLine === false") return (isOnline() === false) as T;
				throw new Error(`Unexpected eval: ${code}`);
			},
		},
		async waitFor<T>(predicate: () => Promise<T | false>, options?: { message?: string }) {
			const value = await predicate();
			if (!value) throw new Error(`Timed out waiting for ${options?.message ?? "value"}`);
			return value;
		},
	} as unknown as ObsidianClient;

	return { client, cdpCalls, events, isOnline };
}

describe("e2e setOffline", () => {
	it("is a no-op when already online and clears emulation without latency on normal hosts", async () => {
		const host = createFakeRenderer(true);

		await setOffline(host.client, false);
		expect(host.cdpCalls).toEqual([]);
		expect(host.events).toEqual([]);
		expect(host.isOnline()).toBe(true);

		await setOffline(host.client, true);
		expect(host.isOnline()).toBe(false);
		expect(host.events).toEqual(["offline"]);
		expect(host.cdpCalls).toEqual([
			{ offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
		]);

		await setOffline(host.client, false);
		expect(host.isOnline()).toBe(true);
		expect(host.events).toEqual(["offline", "online"]);
		expect(host.cdpCalls).toEqual([
			{ offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
			{ offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
		]);
	});

	it("restores online state on loopback-only hosts without flickering on repeated online calls", async () => {
		const isolated = createFakeRenderer(false);
		expect(isolated.isOnline()).toBe(false);

		await setOffline(isolated.client, false);
		expect(isolated.isOnline()).toBe(true);
		expect(isolated.events).toEqual(["online"]);
		expect(isolated.cdpCalls).toEqual([
			{ offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
			{ offline: false, latency: 1, downloadThroughput: -1, uploadThroughput: -1 },
		]);

		await setOffline(isolated.client, false);
		expect(isolated.isOnline()).toBe(true);
		expect(isolated.events).toEqual(["online"]);
		expect(isolated.cdpCalls).toHaveLength(2);

		await setOffline(isolated.client, true);
		expect(isolated.isOnline()).toBe(false);
		expect(isolated.events).toEqual(["online", "offline"]);

		await setOffline(isolated.client, false);
		expect(isolated.isOnline()).toBe(true);
		expect(isolated.events).toEqual(["online", "offline", "online"]);
	});
});

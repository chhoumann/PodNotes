import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { createPodNotesE2EHarness, type PodNotesData } from "./harness";
import { restartObsidian } from "./journey/actions";
import { PLUGIN_ID } from "./runtime";

const getContext = createPodNotesE2EHarness("quit-save");
const isolatedInstance = Boolean(process.env.OBSIDIAN_E2E_OBSIDIAN_HOME);

test.runIf(isolatedInstance).each(["normally", "with a pending read"])(
	"keeps a setting changed 50 ms before the main window closes %s",
	async (scenario) => {
		const { obsidian, plugin } = getContext();
		const dataPath = await plugin.dataPath();
		await plugin.data<PodNotesData>().patch((data) => {
			data.defaultVolume = 1;
		});
		await plugin.reload({ waitUntilReady: true });

		// Hold the real pre-save read until quit, regardless of disk speed.
		const holdRead =
			scenario === "with a pending read"
				? `
			const read = pod.loadData.bind(pod);
			const quitting = new Promise(resolve => app.workspace.on("quit", resolve));
			pod.loadData = async () => {
				const data = await read();
				await quitting;
				return data;
			};
		`
				: "";

		let onDisk: PodNotesData | undefined;
		await restartObsidian(
			obsidian,
			async () => {
				// Read by this process while Obsidian is gone.
				onDisk = JSON.parse(await readFile(dataPath, "utf8")) as PodNotesData;
			},
			`const pod = app.plugins.plugins.${PLUGIN_ID}; ${holdRead} pod.api.volume = 0.392`,
		);

		expect(onDisk?.defaultVolume, "the volume saved before Obsidian exited").toBe(0.392);
		expect(
			await obsidian.dev.evalJson<number>(`app.plugins.plugins.${PLUGIN_ID}.api.volume`),
			"the restarted player's volume",
		).toBe(0.392);
	},
);

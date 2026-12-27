import { rename, rm, utimes, writeFile } from "node:fs/promises";
import { describe, expect, onTestFinished, test } from "vitest";
import { createPodNotesE2EHarness, type PodNotesData } from "./harness";
import { closeSettings, leaveField, openPodNotesSettings, settingValue } from "./journey/actions";
import { click, pressKey, typeInto, typeText } from "./journey/input";
import { recordWrites } from "./journey/library";
import { ui } from "./journey/targets";
import { eventually } from "./journey/wait";
import { jsLiteral, RELOAD_OPTIONS } from "./runtime";

const getContext = createPodNotesE2EHarness("settings-saves");

describe("PodNotes settings saves", () => {
	test("a typing burst writes data.json once after it pauses, and completing it writes nothing more", async () => {
		const { obsidian, plugin } = getContext();
		const typed = "UI3/Typed note path.md";
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		const path = ui.settingControl("Episode note path", "input");

		const typing = await recordWrites(obsidian);
		await typeInto(obsidian, path, "", { replace: true });
		for (const character of typed) await typeText(obsidian, character);
		await plugin.waitForData<PodNotesData>((data) => data.note?.path === typed, {
			timeoutMs: 5_000,
			intervalMs: 100,
		});
		await obsidian.sleep(1_000);
		expect(await typing.stop(), "writes for the burst").toMatchObject({
			attempted: 1,
			completed: 1,
			failed: 0,
		});

		const completing = await recordWrites(obsidian);
		await leaveField(obsidian);
		await obsidian.sleep(1_000);
		expect(await completing.stop(), "writes for completing a saved edit").toMatchObject({
			attempted: 0,
		});
	});

	test("Enter completes an edit while its field keeps focus", async () => {
		const { obsidian } = getContext();
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		const saved = await settingValue(obsidian, "Skip back (s)");

		await typeInto(obsidian, ui.settingControl("Skip back (s)", "input"), "-", {
			replace: true,
		});
		await pressKey(obsidian, "Enter");

		expect(
			await obsidian.dev.evalJson(`(() => {
				const field = document.activeElement;
				return [field?.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent, field?.value];
			})()`),
			"the focused field shows the saved value for an entry it cannot use",
		).toEqual(["Skip back (s)", saved]);
	});

	test("blur keeps an external setting received after the focused edit was saved", async () => {
		const { obsidian, plugin } = getContext();
		const local = "Local/{{title}}.md";
		const remote = "Remote/{{title}}.md";
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		const path = ui.settingControl("Episode note path", "input");
		await typeInto(obsidian, path, local, { replace: true });
		await plugin.waitForData<PodNotesData>((data) => data.note?.path === local, {
			timeoutMs: 5_000,
			intervalMs: 100,
		});
		await obsidian.dev.evalJsonAsync(
			"app.plugins.plugins.podnotes.flushSaves().then(() => true)",
		);
		const synced = await plugin.data<PodNotesData>().read();
		if (!synced.note) throw new Error("The saved episode note settings are missing");
		synced.note.path = remote;
		await plugin.data<PodNotesData>().write(synced);
		await obsidian.dev.evalJsonAsync(
			`(async () => {
				await app.plugins.plugins.podnotes.onExternalSettingsChange();
				app.setting.pluginTabs.find(tab => tab.id === "podnotes").update();
				return true;
			})()`,
		);
		expect(
			await obsidian.dev.evalJson(`({
			memory: app.plugins.plugins.podnotes.settings.note.path,
			field: document.activeElement.value,
			focused: (${path.elements}).includes(document.activeElement)
		})`),
		).toEqual({ memory: remote, field: local, focused: true });

		await leaveField(obsidian);
		await obsidian.dev.evalJsonAsync(
			"app.plugins.plugins.podnotes.flushSaves().then(() => true)",
		);

		expect(await settingValue(obsidian, "Episode note path")).toBe(remote);
		expect((await plugin.data<PodNotesData>().read()).note?.path).toBe(remote);
	});

	test.each([
		{
			name: "Episode note path",
			key: "path",
			other: "Episode note template",
			selector: "input",
		},
		{
			name: "Episode note template",
			key: "template",
			other: "Episode note path",
			selector: "textarea",
		},
	] as const)(
		"native sync preserves focused $name and a click completes it",
		async ({ name, key, other, selector }) => {
			const { obsidian, plugin } = getContext();
			await openPodNotesSettings(obsidian);
			onTestFinished(() => closeSettings(obsidian));
			const target = ui.settingControl(name, selector);
			await typeInto(obsidian, target, "Local draft", { replace: true });
			await plugin.waitForData<PodNotesData>((data) => data.note?.[key] === "Local draft", {
				timeoutMs: 5_000,
				intervalMs: 100,
			});
			await obsidian.dev.evalJsonAsync(
				"app.plugins.plugins.podnotes.flushSaves().then(() => true)",
			);
			await obsidian.dev.evalJson(
				'document.activeElement.setSelectionRange(1, 4, "backward"), true',
			);

			for (const remote of ["First sync", "Second sync"]) {
				const synced = await plugin.data<PodNotesData>().read();
				synced.note = { path: remote, template: remote };
				synced.autoQueue = true;
				await plugin.data<PodNotesData>().write(synced);
				expect(
					await eventually(obsidian, () => settingValue(obsidian, other), remote),
				).toBe(remote);
				expect(
					await obsidian.dev.evalJson(`({
				memory: app.plugins.plugins.podnotes.settings.note[${jsLiteral(key)}],
				field: document.activeElement.value,
				focused: (${target.elements}).includes(document.activeElement),
				selection: [document.activeElement.selectionStart, document.activeElement.selectionEnd, document.activeElement.selectionDirection]
			})`),
				).toEqual({
					memory: remote,
					field: "Local draft",
					focused: true,
					selection: [1, 4, "backward"],
				});
			}

			await click(
				obsidian,
				ui.settingControl("Queue episodes I switch away from", ".checkbox-container"),
			);
			expect(await settingValue(obsidian, "Queue episodes I switch away from")).toBe(false);
			expect(await settingValue(obsidian, name)).toBe("Second sync");
			await obsidian.dev.evalJsonAsync(
				"app.plugins.plugins.podnotes.flushSaves().then(() => true)",
			);
			expect((await plugin.data<PodNotesData>().read()).note?.[key]).toBe("Second sync");
			await closeSettings(obsidian);
			await openPodNotesSettings(obsidian);
			expect(await settingValue(obsidian, name)).toBe("Second sync");
		},
	);

	test("open Settings show a synced change whose file keeps an earlier modified time", async () => {
		const { obsidian, plugin } = getContext();
		const dataPath = await plugin.dataPath();
		const beside = `${dataPath}.synced`;
		onTestFinished(() => rm(beside, { force: true }));
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		const synced = await plugin.data<PodNotesData>().read();
		synced.note = { path: "Synced path", template: "Synced template" };

		// A sync client that keeps modified times writes beside the file and moves it over.
		const savedOnOtherDevice = new Date(Date.now() - 60_000);
		await writeFile(beside, JSON.stringify(synced));
		await utimes(beside, savedOnOtherDevice, savedOnOtherDevice);
		await rename(beside, dataPath);

		expect(
			await eventually(
				obsidian,
				() => settingValue(obsidian, "Episode note path"),
				"Synced path",
			),
		).toBe("Synced path");
		expect(await settingValue(obsidian, "Episode note template")).toBe("Synced template");
	});

	test("leaving a field saves a return to its original text before the debounce", async () => {
		const { obsidian, plugin } = getContext();
		const initial = "Initial/{{title}}.md";
		const edited = "Paused/{{title}}.md";
		await plugin.updateDataAndReload<PodNotesData>((data) => {
			data.note = { path: initial, template: "# {{title}}" };
		}, RELOAD_OPTIONS);
		await openPodNotesSettings(obsidian);
		onTestFinished(() => closeSettings(obsidian));
		const path = ui.settingControl("Episode note path", "input");
		await typeInto(obsidian, path, edited, { replace: true });
		await plugin.waitForData<PodNotesData>((data) => data.note?.path === edited, {
			timeoutMs: 5_000,
			intervalMs: 100,
		});

		await typeInto(obsidian, path, initial, { replace: true });
		await leaveField(obsidian);
		await obsidian.sleep(100);

		expect((await plugin.data<PodNotesData>().read()).note?.path).toBe(initial);
	});

	test("an edit still in its field is saved when Settings closes", async () => {
		const { obsidian, plugin } = getContext();
		await openPodNotesSettings(obsidian);
		await typeInto(
			obsidian,
			ui.settingControl("Transcript path", "input"),
			"Kept/{{title}}.md",
			{
				replace: true,
			},
		);

		await closeSettings(obsidian);

		await plugin.waitForData<PodNotesData>(
			(data) => data.transcript?.path === "Kept/{{title}}.md",
			{ timeoutMs: 5_000, intervalMs: 100 },
		);
	});
});

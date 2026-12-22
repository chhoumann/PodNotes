// Captures the docs screenshots in this worktree's isolated Obsidian, so they can
// be regenerated after any UI change. Run from the repo root:
//
//   pnpm run build && pnpm run start:e2e-obsidian
//   node docs/scripts/screenshots.mjs [shot ...]
//
// It drives the instance with the verify skill's screens tooling
// (.claude/skills/verify/screens): the fixture library seeds the podcasts, and
// the instance's pages and player give the view's shots. It copies the notes in
// docs/screenshots/vault into the instance's vault, creates episode notes and
// captures timestamps with PodNotes' own commands, and writes every shot at 2x,
// in light and dark, to docs/public/screenshots. It leaves the vault with an
// empty library, so seed it again before other verify work.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	connectCapture,
	LINUX_SECRET_WARNING_CSS,
	typeText,
	videoToGif,
	withRecording,
} from "obsidian-e2e/capture";
import sharp from "sharp";
import {
	evaluate,
	go,
	offline,
	place,
	playback,
	press,
	provision,
	root,
	shot,
	theme,
	UI,
	waitFor,
} from "../../.claude/skills/verify/screens/instance.mjs";
import { library, seed } from "../../.claude/skills/verify/screens/scenes.mjs";
import {
	ACCENT,
	API,
	cdp,
	docsLibrary,
	drawCovers,
	episode,
	instance,
	plan,
	seedDir,
	writeNote,
} from "./scene.mjs";
import { jsLiteral } from "../../scripts/js-literal.mjs";

const outDir = fileURLToPath(new URL("../public/screenshots", import.meta.url));
const work = path.join(root, ".obsidian-e2e-artifacts", "docs-screenshots");
const NET = fileURLToPath(new URL("../../.claude/skills/verify/net.mjs", import.meta.url));
const THEMES = /** @type {const} */ (["light", "dark"]);
const HERO = { width: 1440, height: 900, sidebar: 360 };
const DEMO = { width: 1200, height: 900, sidebar: 360 };
const SETTINGS_WINDOW = { width: 1120, height: 1200, sidebar: 360 };
const SETTINGS_OVERVIEW = { width: 1120, height: 800, sidebar: 360 };
/** The landing page shows the note and the table as two frames of this size. */
const FRAME = { width: 600, height: 572 };
/** Leaves the note and the table exactly the frame's width beside Obsidian's ribbon. */
const NOTE_WINDOW = FRAME.width + 44;
// Linux draws scrollbars that macOS hides until you scroll, and window buttons
// that belong to the operating system, not to Obsidian.
const CAPTURE_CSS = "::-webkit-scrollbar, .titlebar-button-container { display: none; }";

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Renders the current layout at 2x without moving anything. */
async function hiDpi() {
	const { width, height, phone } = await evaluate(
		`return { width: innerWidth, height: innerHeight, phone: app.isMobile };`,
	);
	await cdp("Emulation.setDeviceMetricsOverride", {
		width,
		height,
		deviceScaleFactor: 2,
		mobile: phone,
		...(phone && { screenWidth: width, screenHeight: height }),
	});
	await waitFor(`return devicePixelRatio === 2;`, "The window did not render at 2x", 5000);
}

/**
 * The view in the right sidebar, `sidebar` px wide, in a desktop window of
 * `width` x `height` with the file explorer open.
 */
async function desktop({ width, height, sidebar }) {
	await place("sidebar");
	await evaluate(`
		const win = require("electron").remote.getCurrentWindow();
		win.setContentSize(${width}, ${height});
		await new Promise((resolve) => setTimeout(resolve, 500));
		app.workspace.leftSplit.expand();
		app.workspace.rightSplit.setSize(${sidebar});
		return true;
	`);
	await waitFor(
		`return innerWidth === ${width} && innerHeight === ${height};`,
		`The window did not become ${width} x ${height}`,
		5000,
	);
	await hiDpi();
}

/** A phone screen tall enough to show a whole settings group. @param {number} height */
async function tallPhone(height) {
	await cdp("Emulation.setDeviceMetricsOverride", {
		width: 390,
		height,
		deviceScaleFactor: 2,
		mobile: true,
		screenWidth: 390,
		screenHeight: height,
	});
	await waitFor(
		`return innerHeight === ${height} && devicePixelRatio === 2;`,
		"The phone window did not grow for the settings",
		5000,
	);
}

/** Opens a vault file in the one main-area tab and shows it in the file explorer. */
async function openFile(/** @type {string} */ file) {
	await evaluate(`
		const file = app.vault.getAbstractFileByPath(${jsLiteral(file)});
		let leaf;
		app.workspace.iterateRootLeaves((candidate) => (leaf ??= candidate));
		await leaf.openFile(file);
		// iterateRootLeaves skips tabs Obsidian has not loaded yet, so walk the tree.
		const prune = (node) => {
			for (const child of [...(node.children ?? [])]) {
				if (child.children) prune(child);
				else if (child !== leaf) child.detach();
			}
		};
		prune(app.workspace.rootSplit);
		app.workspace.setActiveLeaf(leaf, { focus: false });
		const explorer = app.workspace.getLeavesOfType("file-explorer")[0];
		await explorer?.loadIfDeferred?.();
		explorer?.view.revealInFolder(file);
		return true;
	`);
	await waitFor(
		`return app.workspace.getActiveFile()?.path === ${jsLiteral(file)};`,
		`${file} did not open`,
	);
}

const only = new Set(process.argv.slice(2));
const wanted = (/** @type {string} */ name) => only.size === 0 || only.has(name);

/**
 * Writes `<name>.webp` in light and `<name>-dark.webp` in dark. `rect` is a page
 * function, as source, that returns the crop in CSS px. `focus` keeps the editor
 * focused, as the phone's editor toolbar needs. Obsidian's status bar would
 * float over the PodNotes view, so every shot hides it.
 * @param {string} name @param {string} rect
 * @param {{ css?: string, focus?: boolean }} [options]
 */
async function capture(name, rect, { css = "", focus = false } = {}) {
	if (!wanted(name)) return;
	fs.mkdirSync(work, { recursive: true });
	await drawCovers();
	for (const name_ of THEMES) {
		await theme(name_);
		await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: -10, y: -10 });
		await evaluate(`
			document.getElementById("docs-capture")?.remove();
			document.head.createEl("style", { attr: { id: "docs-capture" },
				text: ${jsLiteral(`${CAPTURE_CSS} .status-bar { display: none; } ${css}`)} });
			if (!${focus}) document.activeElement?.blur?.();
			document.querySelectorAll(".tooltip, .notice").forEach((el) => el.remove());
			return true;
		`);
		await waitFor(
			`return [...document.images].every((img) => {
				const r = img.getBoundingClientRect();
				return img.complete || r.width === 0 || r.bottom < 0 || r.top > innerHeight;
			});`,
			"Images did not load",
		);
		await sleep(600);
		const clip = await evaluate(`return (${rect})();`);
		const [x, y, width, height] = ["x", "y", "width", "height"].map((key) =>
			Math.round(clip[key]),
		);
		const { data } = await cdp("Page.captureScreenshot", {
			format: "png",
			clip: { x, y, width, height, scale: 1 },
		});
		const png = path.join(work, `${name}-${name_}.png`);
		fs.writeFileSync(png, Buffer.from(data, "base64"));
		await webp(png, name, name_);
	}
	await evaluate(`document.getElementById("docs-capture")?.remove(); return true;`);
}

/** @param {string} png @param {string} name @param {string} themeName */
async function webp(png, name, themeName) {
	fs.mkdirSync(outDir, { recursive: true });
	const out = path.join(outDir, `${name}${themeName === "dark" ? "-dark" : ""}.webp`);
	await sharp(png).webp({ quality: 86 }).toFile(out);
	console.log(path.relative(root, out));
}

/**
 * Shoots the PodNotes view, through the screens tooling, in both themes. `crop` is
 * a page function, as source, that returns `{ top, bottom }` in CSS px of the
 * window, either of them optional, to cut the shot to.
 * @param {string} name @param {string} [text] Text the view shows once it is ready.
 * @param {string} [crop]
 */
async function viewShot(name, text, crop) {
	if (!wanted(name)) return;
	fs.mkdirSync(work, { recursive: true });
	await drawCovers();
	for (const name_ of THEMES) {
		await theme(name_);
		const png = path.join(work, `${name}-${name_}.png`);
		await shot(png, text, name_);
		if (!crop) {
			await webp(png, name, name_);
			continue;
		}
		const { top, bottom } = await evaluate(`
			const view = document.querySelector(".podcast-view").getBoundingClientRect();
			const { top = view.top, bottom = view.bottom } = (${crop})();
			return { top: Math.round(top - view.top), bottom: Math.round(bottom - view.top) };
		`);
		const { width } = await sharp(png).metadata();
		const cropped = path.join(work, `${name}-${name_}-crop.png`);
		await sharp(png)
			.extract({ left: 0, top: top * 2, width, height: (bottom - top) * 2 })
			.toFile(cropped);
		await webp(cropped, name, name_);
	}
}

/** Opens a page of the view, with the full player over it or not. */
async function show(
	/** @type {import("../../.claude/skills/verify/screens/scenes.mjs").Page} */ page,
	player = false,
) {
	await go(page);
	await evaluate(
		`app.plugins.plugins.podnotes.navigation.${player ? "expand" : "collapse"}(); return true;`,
	);
}

/** A crop down to the last element matching `selector`, plus `pad`, as page source. */
const below = (/** @type {string} */ selector, pad = 16) =>
	`() => ({ bottom: Math.max(...[...document.querySelectorAll(${jsLiteral(selector)})]
		.filter((el) => el.getClientRects().length > 0)
		.map((el) => el.getBoundingClientRect().bottom)) + ${pad} })`;
// The first-run screen centers a short block in a tall sidebar.
const FIRST_RUN = `() => ({
	top: document.querySelector(".pn-first-run .pn-empty-mark").getBoundingClientRect().top - 32,
	bottom: document.querySelector(".pn-first-run .pn-alts").getBoundingClientRect().bottom + 32,
})`;

/** A crop of the open note's text column between two of its blocks, as page source. */
const noteCrop = (/** @type {string} */ from, /** @type {string} */ to) => `() => {
	const leaf = app.workspace.getLeavesOfType("markdown")[0].view;
	const view = leaf.contentEl;
	const pane = view.getBoundingClientRect();
	const header = leaf.containerEl.querySelector(".view-header").getBoundingClientRect();
	const column = view.querySelector(".cm-sizer").getBoundingClientRect();
	const blocks = [...view.querySelectorAll(".inline-title, .metadata-container, .cm-line, .callout")];
	// On a phone the header floats over the note, and the navigation bar sits over its bottom.
	const navbar = document.querySelector(".mobile-navbar")?.getBoundingClientRect().top ?? innerHeight;
	const top = Math.max(pane.top, header.bottom + 12, (${from})(blocks).getBoundingClientRect().top - 16);
	const cap = Math.min(pane.bottom, navbar - 12);
	const last = (${to})(blocks).getBoundingClientRect().bottom;
	const rects = blocks.map((el) => el.getBoundingClientRect());
	const shown = blocks.filter((el) => el.textContent.trim() || el.querySelector("img")).map((el) => el.getBoundingClientRect());
	// Ends below the last block that fits whole and above the next, so the edge never cuts a line of text.
	const end = Math.max(...rects.map((rect) => rect.bottom).filter((edge) => edge <= last && edge + 12 <= cap));
	const next = Math.min(...shown.map((rect) => rect.top).filter((edge) => edge >= end - 0.5));
	const bottom = end === last ? end + 12 : Math.min(end + 12, next);
	const left = Math.max(pane.left, column.x - 16);
	const right = Math.min(pane.right, column.right + 16);
	return { x: left, y: top, width: right - left, height: bottom - top };
}`;
const TITLE = `(blocks) => blocks.find((el) => el.matches(".inline-title"))`;
const FIRST_LINE = `(blocks) => blocks.find((el) => el.matches(".cm-line") && el.textContent.trim())`;
const CALLOUT = `(blocks) => blocks.find((el) => el.matches(".callout"))`;
const NOTES_HEADING = `(blocks) => blocks.find((el) => el.textContent.trim() === "Notes")`;
const LAST_LINE = `(blocks) => blocks.filter((el) => el.matches(".cm-line") && el.textContent.trim()).at(-1)`;
const LAST_TIMESTAMP = `(blocks) => blocks.filter((el) => /\\d\\d:\\d\\d:\\d\\d/.test(el.textContent)).at(-1)`;
/** Width over height of the phone screens. */
const PHONE_RATIO = 0.4875;
/** The settings group with this heading, as page source. */
const settingsGroup = (/** @type {string} */ heading) =>
	`[...app.setting.activeTab.containerEl.querySelectorAll(".setting-group")]
	.find((el) => el.querySelector(".setting-item-heading")?.innerText.trim() === ${jsLiteral(heading)})`;
const TRANSCRIPT_GROUP = settingsGroup("Transcripts");
/** A crop of the Transcripts group between two of its rows, or of one row of another group, as page source. */
const rowsCrop = (
	/** @type {string} */ group,
	/** @type {string} */ from,
	/** @type {string} */ to = from,
) => `() => {
	const group = ${settingsGroup(group)};
	const row = (name) => [...group.querySelectorAll(".setting-item")]
		.find((el) => el.offsetParent && el.querySelector(".setting-item-name")?.innerText === name).getBoundingClientRect();
	const { x, right } = group.getBoundingClientRect();
	const top = row(${jsLiteral(from)}).top;
	return { x, y: top, width: right - x, height: row(${jsLiteral(to)}).bottom - top };
}`;
const SETTINGS_MODAL = `() => document.querySelector(".modal.mod-settings").getBoundingClientRect().toJSON()`;
const BASES_TABLE = `() => {
	const box = document.querySelector('.workspace-leaf-content[data-type="bases"]').getBoundingClientRect();
	const rows = [...document.querySelectorAll('.workspace-leaf-content[data-type="bases"] .bases-tr')];
	const top = rows[0].getBoundingClientRect().top - 12;
	const last = rows.at(-1).getBoundingClientRect();
	const right = Math.max(...rows.flatMap((row) => [...row.children].map((cell) => cell.getBoundingClientRect().right)));
	return { x: box.x, y: top, width: Math.min(box.width, right - box.x + 24),
		height: Math.min(innerHeight, last.bottom + 24) - top };
}`;
// The PodNotes view in a phone's right drawer, down to the full player's panel
// buttons. The drawer's own tab switcher and file details sit below it.
const DRAWER_PLAYER = `() => {
			const view = document.querySelector(".workspace-drawer.mod-right .podcast-view").getBoundingClientRect();
			const panels = document.querySelector(".workspace-drawer.mod-right section.pn-player .pn-switch").getBoundingClientRect();
			return { x: view.x, y: view.y, width: view.width, height: panels.bottom + 4 - view.y };
		}`;
/**
 * The drawer's part that PodNotes fills, in a phone's proportions. The drawer leaves a
 * strip of the note at its left, and its tab switcher and file details sit below.
 */
const DRAWER_SCREEN = `() => {
	const view = document.querySelector(".workspace-drawer.mod-right .podcast-view").getBoundingClientRect();
	const height = view.width / ${PHONE_RATIO};
	return { x: view.x, y: view.bottom - height, width: view.width, height };
}`;
/** A note on a phone, from below the space the phone's status bar covers. */
const NOTE_SCREEN = `() => {
	const height = innerWidth / ${PHONE_RATIO};
	return { x: 0, y: innerHeight - height, width: innerWidth, height };
}`;
// PodNotes' own properties hold the fixture server's address, which says nothing
// to a reader, so the note's shots hide them.
const HIDE_ID_PROPERTIES =
	'.metadata-property:is([data-property-key="guid" i], [data-property-key="feedurl" i]) { display: none; }';
const SETTINGS_CAPTURE_CSS = `${LINUX_SECRET_WARNING_CSS} body:not(.is-mobile) .modal.mod-settings { height: 92vh !important; max-height: 92vh !important; } .modal-close-button, .modal-header-button, .modal.mod-settings .modal-header { visibility: hidden !important; }`;
/** The example address and model the setup guide shows. The settings shots never contact them. */
const EXAMPLE_SERVER_URL = "http://localhost:8000/v1";
const EXAMPLE_SERVER_MODEL = "whisper-large-v3-turbo";

/**
 * Opens Settings -> PodNotes and scrolls the Transcripts group to the top.
 * @param {"elevenlabs" | "openrouter" | "openai-compatible"} provider
 */
async function openTranscriptSettings(provider) {
	const serverUrl = EXAMPLE_SERVER_URL;
	const onServer = provider === "openai-compatible";
	await evaluate(`
		const plugin = app.plugins.plugins.podnotes;
		app.secretStorage.setSecret("podnotes-elevenlabs-api-key", "sk-verify-fixture-not-real");
		app.secretStorage.setSecret("podnotes-openrouter-api-key", "sk-verify-fixture-not-real");
		plugin.settings.transcript.provider = ${jsLiteral(provider)};
		plugin.settings.transcript.serverUrl = ${jsLiteral(onServer ? serverUrl : "")};
		plugin.settings.transcript.model = ${jsLiteral(onServer ? EXAMPLE_SERVER_MODEL : "")};
		plugin.settings.transcript.diarization.enabled = ${!onServer};
		plugin.settings.elevenLabsSecretId = "podnotes-elevenlabs-api-key";
		plugin.settings.openRouterSecretId = "podnotes-openrouter-api-key";
		plugin.settings.openAICompatibleSecretId = "";
		await plugin.saveSettings();
		app.setting.close();
		// Defer opening the tab past obsidian eval's synchronous console capture, then waitFor below checks the rendered DOM.
		setTimeout(() => {
			app.setting.open();
			app.setting.openTabById("podnotes");
		}, 0);
		return true;
	`);
	await waitFor(
		onServer
			? `const group = ${TRANSCRIPT_GROUP};
			if (!group) return false;
			const items = [...group.querySelectorAll(".setting-item")];
			const address = items
				.find((el) => el.querySelector(".setting-item-name")?.innerText === "Server address")
				?.querySelector("input");
			const model = items
				.find((el) => el.querySelector(".setting-item-name")?.innerText === "Server model" && el.offsetParent !== null)
				?.querySelector("input");
			return address?.value === ${jsLiteral(serverUrl)} && model?.value === ${jsLiteral(EXAMPLE_SERVER_MODEL)};`
			: `const group = ${TRANSCRIPT_GROUP};
			if (!group) return false;
			const model = [...group.querySelectorAll(".setting-item")]
				.find((el) => el.querySelector(".setting-item-name")?.innerText === "Model" && el.offsetParent !== null)
				?.querySelector("select.dropdown");
			return Boolean(model) && (${jsLiteral(provider)} !== "openrouter" || model.options.length >= 6);`,
		`The Transcripts settings for ${provider} did not render`,
		10000,
	);
	await evaluate(`
		const group = ${TRANSCRIPT_GROUP};
		group.scrollIntoView({ block: "start" });
		return true;
	`);
	await sleep(300);
}

/** Opens Settings -> PodNotes with the note template and speed PodNotes ships. */
async function openSettings() {
	await evaluate(`
		app.setting.close();
		setTimeout(() => {
			app.setting.open();
			app.setting.openTabById("podnotes");
		}, 0);
		return true;
	`);
	await waitFor(
		`return Boolean(${settingsGroup("Import and export")});`,
		"The PodNotes settings did not render",
		10000,
	);
	// Each field's placeholder is its default.
	await evaluate(`
		const { note } = app.plugins.plugins.podnotes.settings;
		const field = document.querySelector('textarea[name="Episode note template"]');
		note.template = field.value = field.placeholder;
		const speed = [...document.querySelectorAll(".mod-settings .setting-item")]
			.find((el) => el.querySelector(".setting-item-name")?.innerText === "Default speed");
		speed.querySelector("select").value = "1";
		document.activeElement?.blur?.();
		return true;
	`);
	await sleep(300);
}

/** Shoots the two settings whose field and result belong together. @param {string} [suffix] */
async function templateRows(suffix = "") {
	for (const [name, row] of [
		["settings-timestamp", "Timestamp template"],
		["settings-note-template", "Episode note template"],
	]) {
		if (!wanted(`${name}${suffix}`)) continue;
		await evaluate(`
			[...document.querySelectorAll(".mod-settings .setting-item")]
				.find((el) => el.querySelector(".setting-item-name")?.innerText === ${jsLiteral(row)})
				.scrollIntoView({ block: "center" });
			return true;
		`);
		await capture(`${name}${suffix}`, rowsCrop("Notes", row), { css: SETTINGS_CAPTURE_CSS });
	}
}

/** Puts back the docs' own note template, which openSettings replaces. */
async function restoreTemplate() {
	await evaluate(`
		app.setting.close();
		app.plugins.plugins.podnotes.settings.note.template = ${jsLiteral(plan.noteTemplate)};
		return true;
	`);
}

/** Shoots the rows that set up each transcription provider. @param {string} [suffix] */
async function providerRows(suffix = "") {
	const shots = /** @type {const} */ ({
		"transcript-settings": ["elevenlabs", "Model"],
		"openrouter-settings": ["openrouter", "Model"],
		"openai-compatible-settings": ["openai-compatible", "Server model"],
	});
	for (const [name, [provider, last]] of Object.entries(shots)) {
		if (!wanted(`${name}${suffix}`)) continue;
		await openTranscriptSettings(provider);
		await capture(`${name}${suffix}`, rowsCrop("Transcripts", "Transcription provider", last), {
			css: SETTINGS_CAPTURE_CSS,
		});
	}
	await evaluate(`app.setting.close(); return true;`);
}

/**
 * Opens the Add secret dialog with an ID filled in. Link... opens it on a device with no
 * secrets. With some, it opens a list first, whose Add secret... button leads here.
 */
async function openAddSecret() {
	await openSettings();
	await evaluate(`
		const button = [...${TRANSCRIPT_GROUP}.querySelectorAll("button")].find((el) => /^(Link|Change)/.test(el.innerText));
		button.scrollIntoView({ block: "center" });
		button.click();
		return true;
	`);
	await waitFor(
		`const dialog = [...document.querySelectorAll(".modal")].at(-1);
		const add = [...dialog.querySelectorAll("button")].find((el) => /^Add secret/.test(el.innerText));
		if (add) add.click();
		return dialog.innerText.startsWith("Add secret") && dialog.innerText.includes("Enter your secret");`,
		"The Add secret dialog did not open",
		5000,
	);
	await evaluate(`
		const [id, secret] = [...document.querySelectorAll(".modal")].at(-1).querySelectorAll("input");
		id.value = "elevenlabs-api-key";
		secret.value = "sk-example-not-a-real-key";
		return true;
	`);
}
/** Numbers the first match of each selector in the PodNotes view, for a labelled picture. @param {string[]} selectors */
async function number(selectors) {
	await evaluate(`
		const view = document.querySelector(".podcast-view");
		for (const [i, selector] of ${jsLiteral(selectors)}.entries()) {
			const el = view.querySelector(selector);
			const box = el.getBoundingClientRect();
			const badge = document.body.createDiv({ cls: "docs-number", text: String(i + 1) });
			// Beside a button, before a row's count, on a cover's corner, or on the mini player's edge.
			const [left, top] = {
				button: [box.left - 28, box.top + box.height / 2 - 12],
				row: [box.right - 64, box.top + box.height / 2 - 12],
				corner: [box.left - 6, box.top - 10],
			}[box.width < 60 ? "button" : box.height < 40 ? "row" : "corner"];
			badge.style.cssText = "position:fixed;z-index:999;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;" +
				"background:#2a1810;color:#fff;font:700 13px/1 sans-serif;box-shadow:0 0 0 2px #fff;" +
				"left:" + Math.max(4, Math.round(left)) + "px;top:" + Math.round(top) + "px";
		}
		return true;
	`);
}

/**
 * Shoots the open note and the table of every note as two frames of one size, in a window
 * narrow enough that both read at full size on the landing page.
 * @param {string} note
 */
async function notePair(note) {
	if (!wanted("note-page") && !wanted("note-table")) return;
	await desktop({ width: NOTE_WINDOW, height: 900, sidebar: 360 });
	await evaluate(
		"app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse(); return true;",
	);
	await openFile(note);
	await showProperties(false);
	await scrollNote("");
	await capture(
		"note-page",
		`() => {
			const view = app.workspace.getLeavesOfType("markdown")[0].view.contentEl;
			const title = view.querySelector(".inline-title").getBoundingClientRect();
			return { x: view.getBoundingClientRect().x, y: title.y - 28, width: ${FRAME.width}, height: ${FRAME.height} };
		}`,
		{ css: ".metadata-container { display: none !important; }" },
	);
	const file = "PodNotes/Frame.base";
	await evaluate(`
		const base = await app.vault.adapter.read("PodNotes/Episodes.base");
		await app.vault.create(${jsLiteral(file)}, base
			.replace("file.name: 400", "file.name: 270")
			.replace("note.podcast: 210", "note.podcast: 170")
			.replace("note.status: 100", "note.status: 90")
			.replace("note.rating: 70", "note.rating: 70"));
		return true;
	`);
	await openFile(file);
	await sleep(1500);
	await capture(
		"note-table",
		`() => {
			const row = document.querySelector('.workspace-leaf-content[data-type="bases"] .bases-tr').getBoundingClientRect();
			return { x: row.x, y: row.y, width: ${FRAME.width}, height: ${FRAME.height} };
		}`,
	);
	await openFile(note);
	await evaluate(`
		await app.vault.delete(app.vault.getAbstractFileByPath(${jsLiteral(file)}));
		app.workspace.leftSplit.expand();
		app.workspace.rightSplit.expand();
		return true;
	`);
}

/** Transcribes `item` through the fixture provider and returns the opened note's path. */
async function transcribeEpisode(/** @type {{ title: string, podcastName: string }} */ item) {
	await evaluate(`
		const plugin = app.plugins.plugins.podnotes;
		app.secretStorage.setSecret("podnotes-elevenlabs-api-key", "sk-verify-fixture-not-real");
		plugin.settings.transcript.provider = "elevenlabs";
		plugin.settings.transcript.model = "";
		plugin.settings.transcript.diarization.enabled = true;
		plugin.settings.elevenLabsSecretId = "podnotes-elevenlabs-api-key";
		await plugin.saveSettings();
		const existing = app.vault.getAbstractFileByPath("transcripts");
		if (existing) await app.vault.delete(existing, true);
		return true;
	`);
	await load(item);
	const before = await evaluate(`return app.workspace.getActiveFile()?.path ?? null;`);
	await evaluate(`app.commands.executeCommandById("podnotes:podnotes-transcribe"); return true;`);
	await waitFor(
		`const file = app.workspace.getActiveFile()?.path;
		return Boolean(file) && file !== ${jsLiteral(before)} && file.startsWith("transcripts/");`,
		`The transcript note for ${item.title} did not open`,
	);
	return evaluate(`return app.workspace.getActiveFile().path;`);
}

/** Replaces the instance vault's files with docs/screenshots/vault and sets up Obsidian for it. */
async function prepareVault() {
	for (const entry of fs.readdirSync(provision.vaultPath)) {
		if (entry !== ".obsidian")
			fs.rmSync(path.join(provision.vaultPath, entry), { recursive: true });
	}
	await waitFor(
		`return app.vault.getFiles().length === 0;`,
		"Obsidian still lists files that were deleted",
	);
	fs.cpSync(path.join(seedDir, "vault"), provision.vaultPath, { recursive: true });
	await evaluate(`
		app.setting.close();
		for (const id of ["file-explorer", "command-palette", "properties", "bases", "page-preview", "outline", "word-count"]) {
			const plugin = app.internalPlugins.getPluginById(id);
			if (plugin && !plugin.enabled) await plugin.enable(true);
		}
		app.vault.setConfig("showInlineTitle", true);
		app.vault.setConfig("readableLineLength", true);
		app.vault.setConfig("accentColor", ${jsLiteral(ACCENT)});
		app.vault.setConfig("mobileToolbarCommands", ["podnotes:capture-timestamp",
			"editor:toggle-bold", "editor:insert-wikilink", "editor:toggle-checklist-status", "editor:undo"]);
		return true;
	`);
	await waitFor(
		`return Boolean(app.vault.getAbstractFileByPath("PodNotes/Episodes.base"));`,
		"Obsidian did not index the docs vault",
	);
}

/** Plays an episode from its podcast's page, as a listener does, then pauses it. */
async function load(/** @type {{ title: string, podcastName: string }} */ item) {
	await show({ kind: "feed", key: item.podcastName });
	execFileSync(
		process.execPath,
		[UI, "click", ".podcast-view .pn-ep-main", "--text", item.title.slice(0, 40)],
		{ stdio: "inherit" },
	);
	await waitFor(
		`let state; app.plugins.plugins.podnotes.player.state.subscribe((value) => (state = value))();
		return state.status === "playing" && state.episode.title === ${jsLiteral(item.title)};`,
		`${item.title} did not play`,
	);
	await evaluate(`app.plugins.plugins.podnotes.player.pause(); return true;`);
}

/** Creates a podcast's feed note with Create podcast feed note and its picker. */
async function writeFeedNote(/** @type {string} */ podcast) {
	const before = await evaluate(`return app.workspace.getActiveFile()?.path ?? null;`);
	await evaluate(
		`app.commands.executeCommandById("podnotes:create-podcast-feed-note"); return true;`,
	);
	await waitFor(`return Boolean(document.querySelector(".prompt-input"));`, "No podcast picker");
	execFileSync(process.execPath, [UI, "fill", ".prompt-input", podcast], { stdio: "inherit" });
	execFileSync(process.execPath, [UI, "click", ".suggestion-item", "--text", podcast], {
		stdio: "inherit",
	});
	await waitFor(
		`const file = app.workspace.getActiveFile()?.path;
		return Boolean(file) && file !== ${jsLiteral(before)} && file.startsWith("PodNotes/Podcasts/");`,
		`The feed note for ${podcast} did not open`,
	);
}

/** Folds or unfolds the open note's properties. */
async function showProperties(/** @type {boolean} */ open) {
	await evaluate(`
		const box = app.workspace.getLeavesOfType("markdown")[0].view.contentEl.querySelector(".metadata-container");
		if (box.classList.contains("is-collapsed") === ${open}) box.querySelector(".metadata-properties-heading").click();
		await new Promise((resolve) => setTimeout(resolve, 300));
		return true;
	`);
}

/** Scrolls the open note so `line` sits near the top, or to the top for "". */
async function scrollNote(/** @type {string} */ line) {
	await evaluate(`
		const editor = app.workspace.getLeavesOfType("markdown")[0].view.editor;
		const view = editor.cm;
		const index = [...Array(editor.lineCount()).keys()].find((i) => editor.getLine(i) === ${jsLiteral(line)}) ?? 0;
		view.scrollDOM.scrollTop = ${jsLiteral(line)} ? view.lineBlockAt(view.state.doc.line(index + 1).from).top - 40 : 0;
		await new Promise((resolve) => setTimeout(resolve, 300));
		return true;
	`);
}

/** Puts the cursor at the end of the open note's last timestamp line. */
async function cursorAfterLastTimestamp() {
	await evaluate(`
		const editor = app.workspace.getLeavesOfType("markdown")[0].view.editor;
		const last = [...Array(editor.lineCount()).keys()].findLast((i) => /^- \\[\\d/.test(editor.getLine(i)));
		editor.focus();
		editor.setCursor(last, editor.getLine(last).length);
		return true;
	`);
}

/**
 * Records the README demo in one theme: capture a timestamp from the command
 * palette, then type a note after it. The note goes in through the editor,
 * because the headless window does not keep keyboard focus in the editor.
 * @param {string} heroNote @param {"light" | "dark"} themeName
 */
async function recordDemo(heroNote, themeName) {
	await drawCovers();
	const text = await evaluate(`return await app.vault.adapter.read(${jsLiteral(heroNote)});`);
	await theme(themeName);
	await evaluate(`
		app.internalPlugins.getPluginById("command-palette").instance.recentCommands = [];
		document.getElementById("docs-capture")?.remove();
		document.head.createEl("style", { attr: { id: "docs-capture" },
			text: ${jsLiteral(`${CAPTURE_CSS} .status-bar { display: none; }`)} });
		app.workspace.leftSplit.collapse();
		const editor = app.workspace.getLeavesOfType("markdown")[0].view.editor;
		const lines = [...Array(editor.lineCount()).keys()];
		const last = lines.findLast((i) => /^- \\[\\d/.test(editor.getLine(i)));
		editor.focus();
		editor.setCursor(last, editor.getLine(last).length);
		editor.replaceSelection("\\n");
		// The note is too short to scroll its Notes heading to the top, so start at the artwork.
		const artwork = lines.find((i) => editor.getLine(i).startsWith("!["));
		editor.cm.scrollDOM.scrollTop = editor.cm.lineBlockAt(editor.cm.state.doc.line(artwork + 1).from).top - 16;
		${API}.currentTime = ${plan.demo.at};
		${API}.start();
		return true;
	`);
	await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: -10, y: -10 });
	await sleep(800);
	const port = fs
		.readFileSync(path.join(instance.userDataPath, "DevToolsActivePort"), "utf8")
		.split("\n")[0];
	const client = await connectCapture({ port: Number(port), timeoutMs: 30000 });
	const video = path.join(work, `demo-${themeName}.mp4`);
	try {
		await withRecording(
			client,
			video,
			async () => {
				await sleep(1200);
				await evaluate(
					`app.commands.executeCommandById("command-palette:open"); return true;`,
				);
				await sleep(500);
				await typeText(client, "capture timestamp", {
					delayMs: 70,
					selector: ".prompt-input",
				});
				await sleep(700);
				execFileSync(process.execPath, [UI, "key", "Enter"]);
				await sleep(900);
				// Types without holding the eval open, because a slow eval's answer comes with
				// the CLI's own log lines.
				await evaluate(`
					const editor = app.workspace.getLeavesOfType("markdown")[0].view.editor;
					const text = [...${jsLiteral(plan.demo.note)}];
					const timer = setInterval(() => {
						const ch = text.shift();
						if (ch === undefined) clearInterval(timer);
						else editor.replaceSelection(ch);
					}, 45);
					return true;
				`);
				await sleep(plan.demo.note.length * 45 + 2200);
			},
			{ fps: 24, backend: "screencast" },
		);
	} finally {
		client.close();
	}
	await videoToGif(video, path.join(outDir, `demo${themeName === "dark" ? "-dark" : ""}.gif`), {
		width: DEMO.width,
		fps: 12,
	});
	console.log(`docs/public/screenshots/demo${themeName === "dark" ? "-dark" : ""}.gif`);
	await evaluate(`
		${API}.stop();
		await app.vault.adapter.write(${jsLiteral(heroNote)}, ${jsLiteral(text)});
		document.getElementById("docs-capture")?.remove();
		app.workspace.leftSplit.expand();
		return true;
	`);
	await sleep(800);
}

async function main() {
	const lib = await library();
	await prepareVault();
	await seed("lists", docsLibrary);

	// Each episode's note, made as a listener makes it. The last one stays loaded.
	// With the automatic queue off, the queue stays as the scene seeded it.
	await place("pane");
	await evaluate("app.plugins.plugins.podnotes.setAutoQueue(false); return true;");
	/** @type {Map<string, string>} */
	const notes = new Map();
	for (const entry of plan.episodes) {
		const item = episode(lib, entry.podcast, entry.title);
		await load(item);
		notes.set(entry.title, await writeNote({ ...entry, title: item.title }));
	}
	await evaluate("app.plugins.plugins.podnotes.setAutoQueue(true); return true;");
	for (const podcast of plan.feedNotes) await writeFeedNote(podcast);
	const hero = plan.episodes.at(-1);
	const heroNote = /** @type {string} */ (notes.get(hero.title));
	await playback(hero.playAt);

	// The view in the right sidebar.
	await place("sidebar");
	await hiDpi();
	await show({ kind: "library" });
	await viewShot("podcast-grid", "Podcasts", below(".podcast-view .pn-grid"));
	if (wanted("new-view")) {
		// Shorter than the other shots, so the library fills it.
		await cdp("Emulation.clearDeviceMetricsOverride");
		await evaluate(`
			const win = require("electron").remote.getCurrentWindow();
			const [width, height] = win.getContentSize();
			win.setContentSize(width, height - 150);
			await new Promise((resolve) => setTimeout(resolve, 500));
			return true;
		`);
		await hiDpi();
		await number([
			'[aria-label="Add podcast"]',
			".pn-navitem:nth-of-type(2)",
			".pn-gridcard",
			".pn-mini-open",
		]);
		await capture(
			"new-view",
			`() => {
				const view = document.querySelector(".podcast-view").getBoundingClientRect();
				const player = document.querySelector(".podcast-view .pn-mini-open").getBoundingClientRect();
				return { x: view.x, y: view.y, width: view.width, height: player.bottom + 10 - view.y };
			}`,
		);
		await evaluate(
			`document.querySelectorAll(".docs-number").forEach((el) => el.remove()); return true;`,
		);
		await place("sidebar");
		await hiDpi();
	}
	await show({ kind: "feed", key: episode(lib, hero.podcast, hero.title).podcastName });
	// The view keeps room below the mini player for Obsidian's status bar, which shots hide.
	await viewShot("episode-list", hero.title, below(".podcast-view .pn-mini-open", 10));
	await show({ kind: "queue" });
	await viewShot("queue", "Queue", below('.podcast-view [role="list"][aria-label="Queue"]'));
	await show({ kind: "library" }, true);
	await viewShot(
		"player",
		"The method of loci in practice",
		below("section.pn-player .pn-switch"),
	);

	// The wide full player, with its panels as tabs.
	await place("pane");
	await hiDpi();
	await show({ kind: "library" }, true);
	await press("Transcript");
	await viewShot("transcript", "and he will only give you one of them.");

	// The note beside the player, in a desktop window.
	await desktop(HERO);
	await show({ kind: "library" }, true);
	await press("Transcript");
	await openFile(heroNote);
	await showProperties(true);
	await scrollNote("");
	await capture("episode-note", noteCrop(TITLE, CALLOUT), { css: HIDE_ID_PROPERTIES });
	// Folded, so the captured timestamps sit mid-window.
	await showProperties(false);
	await scrollNote("## Notes");
	await capture("timestamps", noteCrop(NOTES_HEADING, LAST_LINE));
	await scrollNote("");
	// The table's columns need the width of both sidebars.
	await evaluate("app.workspace.rightSplit.collapse(); return true;");
	await openFile("PodNotes/Episodes.base");
	await sleep(1500);
	await capture("bases", BASES_TABLE);
	await notePair(heroNote);

	if (wanted("demo")) {
		await desktop(DEMO);
		await show({ kind: "library" }, true);
		await openFile(heroNote);
		for (const name of THEMES) await recordDemo(heroNote, name);
		await playback(hero.playAt);
	}

	// Settings, and a saved transcript note.
	const watchNet = () =>
		execFileSync(
			process.execPath,
			[NET, "watch", "--turns", JSON.stringify(plan.transcript.turns)],
			{ stdio: "inherit" },
		);
	watchNet();
	await desktop(SETTINGS_OVERVIEW);
	await openSettings();
	await capture("settings", SETTINGS_MODAL);
	await openAddSecret();
	await capture(
		"add-secret",
		`() => [...document.querySelectorAll(".modal")].at(-1).getBoundingClientRect().toJSON()`,
		{
			css: `${LINUX_SECRET_WARNING_CSS} .modal { border-radius: 0 !important; border: 0 !important; }`,
		},
	);
	await evaluate(`
		for (const dialog of [...document.querySelectorAll(".modal:not(.mod-settings)")].reverse())
			for (const el of dialog.querySelectorAll("button")) if (el.innerText === "Cancel") el.click();
		return true;
	`);
	await desktop(SETTINGS_WINDOW);
	await openSettings();
	await templateRows();
	await restoreTemplate();
	await providerRows();
	await evaluate("app.plugins.plugins.podnotes.setAutoQueue(false); return true;");
	const transcriptNote = await transcribeEpisode(
		episode(lib, plan.transcript.podcast, plan.transcript.title),
	);
	await desktop(HERO);
	await openFile(transcriptNote);
	await scrollNote("");
	await capture("transcript-note", noteCrop(FIRST_LINE, LAST_LINE), {
		css: ".inline-title { display: none; }",
	});
	await load(episode(lib, hero.podcast, hero.title));
	await playback(hero.playAt);
	await evaluate("app.plugins.plugins.podnotes.setAutoQueue(true); return true;");

	// Obsidian's phone layout. `place("phone")` reloads the window, so re-install the network mock.
	await place("phone");
	watchNet();
	await hiDpi();
	await openSettings();
	await capture("settings-phone", SETTINGS_MODAL);
	await tallPhone(1500);
	await templateRows("-phone");
	await restoreTemplate();
	await providerRows("-phone");
	execFileSync(process.execPath, [NET, "unwatch"], { stdio: "inherit" });

	await place("phone");
	await hiDpi();
	await openFile(heroNote);
	await showProperties(true);
	await scrollNote("");
	await capture("episode-note-phone", noteCrop(TITLE, CALLOUT), { css: HIDE_ID_PROPERTIES });
	await showProperties(false);
	await capture("hero-phone", noteCrop(TITLE, LAST_TIMESTAMP));
	await scrollNote("## Notes");
	await capture("timestamps-phone", noteCrop(NOTES_HEADING, LAST_LINE));
	await cursorAfterLastTimestamp();
	await scrollNote("## Notes");
	await sleep(1500);
	// The toolbar shows only while the editor has focus.
	await scrollNote("");
	// The ring points at the capture button. It is not part of Obsidian.
	await capture("phone-note", NOTE_SCREEN, {
		css: `.cm-cursorLayer { display: none; } .cm-content { caret-color: transparent !important; }
			.mobile-toolbar-option:first-child { border-radius: 50%; box-shadow: 0 0 0 3px ${ACCENT}; }
			.mobile-toolbar *:has(.mobile-toolbar-option) { overflow: visible !important; }`,
		focus: true,
	});
	await openFile(transcriptNote);
	await scrollNote("");
	await capture("transcript-note-phone", noteCrop(FIRST_LINE, LAST_LINE), {
		css: ".inline-title { display: none; } .is-mobile .view-header { visibility: hidden !important; }",
	});
	await evaluate(`
		const folder = app.vault.getAbstractFileByPath("transcripts");
		if (folder) await app.vault.delete(folder, true);
		return true;
	`);
	await openFile("PodNotes/Episodes.base");
	await sleep(1500);
	await capture("bases-phone", BASES_TABLE);
	// Show player's path on a phone: the view in the right sidebar's drawer.
	await openFile(heroNote);
	await evaluate(`
		app.workspace.detachLeavesOfType("podcast_player_view");
		await app.plugins.plugins.podnotes.showPlayer();
		return true;
	`);
	await waitFor(
		`return document.querySelector(".workspace-drawer.mod-right section.pn-player")?.getBoundingClientRect().width > 0;`,
		"The full player did not open in the right drawer",
	);
	// The drawer slides in, and a tap on a moving button misses it.
	await sleep(600);
	await capture("phone-player", DRAWER_SCREEN);
	await press("Transcript");
	await capture("transcript-phone", DRAWER_PLAYER);
	await capture("phone-transcript", DRAWER_SCREEN);
	await show({ kind: "library" });
	await capture("phone-library", DRAWER_SCREEN);
	await show({ kind: "queue" });
	await capture("phone-queue", DRAWER_SCREEN);
	// What a listener without a connection sees, with two episodes downloaded.
	if (wanted("phone-offline")) {
		await seed("offline", docsLibrary);
		await offline(true);
		await show({ kind: "latest" });
		await capture("phone-offline", DRAWER_SCREEN);
		await offline(false);
	}

	// A new install: the empty library.
	await evaluate(`
		app.secretStorage.setSecret("podnotes-elevenlabs-api-key", "");
		app.secretStorage.setSecret("podnotes-openrouter-api-key", "");
		return true;
	`);
	await seed("empty");
	await place("sidebar");
	await hiDpi();
	await show({ kind: "library" });
	await viewShot("add-podcast", "Add your first podcast", FIRST_RUN);
	await theme("light");
	await cdp("Emulation.clearDeviceMetricsOverride");
	console.log(`Wrote the screenshots to ${path.relative(root, outDir)}`);
}

await main();

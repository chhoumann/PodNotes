import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { SUPERCAST_FIXTURE_HOST } from "../../scripts/e2e-instance.mjs";
import { createPodNotesE2EHarness } from "./harness";
import { asPhone, placePodNotes, showAddPodcast, showLibrary } from "./journey/actions";
import {
	type FixtureFeed,
	type FixtureServer,
	pubDate,
	startFixtureServer,
} from "./journey/fixtures";
import { click, hover, pressKey, touchDrag, typeInto } from "./journey/input";
import { observePlayback, seedLibrary, waitForLibrary, waitForPlayback } from "./journey/library";
import { PLAYER_VIEW, ui, type UiTarget } from "./journey/targets";
import {
	eventually,
	isShown,
	shownMenu,
	waitUntilFocused,
	waitUntilMenuTakesKeys,
	waitUntilShown,
} from "./journey/wait";
import { jsLiteral } from "./runtime";
import { assertNoNewRuntimeErrors } from "./runtime-evidence";

const getContext = createPodNotesE2EHarness("journey-description");
const EVIDENCE = path.resolve(".obsidian-e2e-artifacts/description");

const SENTINEL = "DESCRIPTION_SENTINEL";
const LONG_URL = `https://show.test/${"a-very-long-path-segment-".repeat(12)}end`;
const LONG_TITLE =
	"Why cities stopped building tram lines, and what a decade of new ones in France, Spain and Denmark says about bringing them back";
const LINKS: Record<string, string> = {
	Safe: "https://show.test/notes",
	Mail: "mailto:hello@show.test",
	Vault: "obsidian://open?vault=dev&file=Secret",
	Script: "javascript:alert(1)",
};

const artwork = ui.playerControl("Show description");

/** A private feed that quotes its own address, with one episode for each kind of description. */
async function openShow(place: Parameters<typeof placePodNotes>[1]): Promise<FixtureServer> {
	const context = getContext();
	const { obsidian, plugin } = context;
	const episodes = [
		{
			title: LONG_TITLE,
			seconds: 60,
			pubDate: pubDate(0),
			description: "Summary",
			content: "",
		},
		{
			title: "Pictures only",
			seconds: 60,
			pubDate: pubDate(1),
			content: '<p><img src="http://podnotes.test/pixel.gif" alt="Pixel"></p>',
			description: "<p>&#8203;</p>",
		},
		{
			title: "Plain text",
			seconds: 60,
			pubDate: pubDate(2),
			description: "One &amp; two\n\nThree",
		},
		{ title: "Playing meanwhile", seconds: 60, pubDate: pubDate(3) },
	];
	const show: FixtureFeed = {
		title: "Street Level",
		slug: "street-level",
		host: SUPERCAST_FIXTURE_HOST,
		path: `/feeds/${SENTINEL}/feed.xml`,
		artwork: true,
		episodes,
	};
	const server = await startFixtureServer([show]);
	onTestFinished(() => server.stop());
	const address = server.feedUrl(show);
	const encoded = address.replaceAll(":", "&#58;").replaceAll("/", "&#x2F;");
	const pixel = `${server.artworkUrl(show)}?pixel`;
	episodes[0].content = `<p><img src="${pixel}" alt="Cover"></p>
<p style="color: #000; background: url(${pixel}-style)">Trams carried more people than cars in most European cities until the 1950s. Transport historian <strong>Marie Lefebvre</strong> explains why the tracks came up, and what it costs to put them back.</p>
<h2>In this episode</h2>
<ul>${["Why Copenhagen closed its last line in 1972", "How Strasbourg paid for 40 km of track", "What a tram stop does to the shops around it"].map((item) => `<li>${item}</li>`).join("")}</ul>
<p>${Object.entries(LINKS)
		.map(
			([name, href]) =>
				`<a href="${href}" style="color: #000" onclick="alert(1)">${name}</a>`,
		)
		.join(", ")}</p>
<p>Sources: ${LONG_URL}</p>
<iframe src="${pixel}-frame"></iframe><script>window.descriptionRan = true</script>
<p>Your private feed: ${address}. Again: ${encoded}.</p>
<p>Split: ${address.replace(SENTINEL, `<b>${SENTINEL}</b>`)}</p>
<div>Rejoined: ${address.replace(SENTINEL, `<style>x</style><title>x</title><datalist><option>x</option></datalist><dialog>x</dialog><noembed>x</noembed><xmp>x</xmp><b>${SENTINEL}</b>`)}</div>
<div>Lines: ${address.slice(0, 20)}<br>
${address.slice(20, 40)}</div>
<div>${address.slice(40)}</div>
<p> <a href="https://show.test"><img src="${pixel}-linked"></a><br></p>
<form><input name="attributes"><input name="matches"></form><img name="body"><img name="body">
${"<p>Every episode has a transcript, and members get the full interview a week early.</p>".repeat(12)}
<p>The end.</p>`;
	server.retitle(show, episodes[0], episodes[0].title);

	await seedLibrary(context, server);
	await placePodNotes(obsidian, place);
	await showAddPodcast(obsidian);
	await typeInto(obsidian, ui.podcastSearch, address);
	await click(obsidian, ui.addPodcast(show.title));
	await waitForLibrary(plugin, (library) => library.subscriptions.length === 1, "subscribed");
	const secretId = await obsidian.dev.evalJson<string>(
		`app.plugins.plugins.podnotes.settings.savedFeeds[${jsLiteral(show.title)}].urlSecretId`,
	);
	onTestFinished(() =>
		obsidian.dev.evalJson(`app.secretStorage.setSecret(${jsLiteral(secretId)}, ""), true`),
	);
	await showLibrary(obsidian);
	await click(obsidian, ui.podcastCard(show.title));
	await waitUntilShown(obsidian, ui.episode(LONG_TITLE));
	return server;
}

async function play(title: string): Promise<void> {
	const { obsidian } = getContext();
	await click(obsidian, ui.episode(title));
	await waitForPlayback(
		obsidian,
		(state) => state.playing && state.seconds > 0 && state.episode?.title === title,
		`${title} playing`,
	);
}

type Shown = Readonly<{
	title: string;
	text: string;
	html: string;
	links: Record<string, string>;
	titleLines: number;
	overflow: number[];
	titleClearsClose: boolean;
	headingsFitTitle: boolean;
	gaps: number[];
	insideWindow: boolean;
	scrolls: boolean;
	selectable: string;
	linkContrast: number[];
}>;

/** The description as the user meets it: what it says, and how it fits its modal. */
async function shown(): Promise<Shown> {
	const { obsidian } = getContext();
	await waitUntilShown(obsidian, ui.description);
	// A phone's modal slides in, so it is measured once it stands still.
	let last = "";
	await obsidian.waitFor(
		async () => {
			const box = await obsidian.dev.evalJson<string>(
				'JSON.stringify(document.querySelector(".modal.pn-description").getBoundingClientRect())',
			);
			const still = box === last;
			last = box;
			return still;
		},
		{ timeoutMs: 5_000, intervalMs: 150, message: "the description standing still" },
	);
	return await obsidian.dev.evalJson<Shown>(`(() => {
		const modal = document.querySelector(".modal.pn-description");
		const title = modal.querySelector(".modal-title");
		const body = modal.querySelector(".modal-content");
		const range = document.createRange();
		range.selectNodeContents(title);
		const lines = [...range.getClientRects()];
		const close = modal.querySelector(".modal-header-button, .modal-close-button").getBoundingClientRect();
		const box = modal.getBoundingClientRect();
		return {
			title: title.textContent,
			text: body.innerText,
			html: body.innerHTML,
			links: Object.fromEntries([...body.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])),
			titleLines: lines.length,
			overflow: [modal, title, body].map((el) => el.scrollWidth - el.clientWidth),
			titleClearsClose: title.getBoundingClientRect().right - parseFloat(getComputedStyle(title).paddingRight) <= close.left,
			headingsFitTitle: [...body.querySelectorAll("h2")].every((heading) => parseFloat(getComputedStyle(heading).fontSize) <= parseFloat(getComputedStyle(title).fontSize)),
			gaps: [...new Set([...body.querySelectorAll("p + p")].map((p) => Math.round(p.getBoundingClientRect().top - p.previousElementSibling.getBoundingClientRect().bottom)))],
			insideWindow: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
			scrolls: body.scrollHeight > body.clientHeight,
			selectable: getComputedStyle(body).userSelect,
			linkContrast: (body.querySelector("a") ? ["theme-light", "theme-dark"] : []).map((theme) => {
				const { className } = document.body;
				document.body.classList.remove("theme-light", "theme-dark");
				document.body.classList.add(theme);
				const luminance = (color) => {
					const [r, g, b] = color.match(/[\\d.]+/g).slice(0, 3).map((part) => part / 255)
						.map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
					return 0.2126 * r + 0.7152 * g + 0.0722 * b;
				};
				const [low, high] = [
					luminance(getComputedStyle(body.querySelector("a")).color),
					luminance(getComputedStyle(modal).backgroundColor),
				].sort((a, b) => a - b);
				document.body.className = className;
				return Math.round(((high + 0.05) / (low + 0.05)) * 100) / 100;
			}),
		};
	})()`);
}

function expectSafe({ title, text, html, links }: Shown): void {
	expect(title).toBe(LONG_TITLE);
	expect(text).toContain("Trams carried more people than cars");
	expect(text).not.toContain("Summary");
	expect(links).toEqual({ Safe: LINKS.Safe, Mail: LINKS.Mail });
	expect(text).toContain("Safe, Mail, Vault, Script");
	expect(html).not.toMatch(/style=|onclick|<img|<iframe|<script|obsidian:|javascript:/);
	expect(html).not.toContain(SENTINEL);
	expect(text).toContain("Split: podnotes-private-feed:Street%20Level\n");
	expect(text).toContain("Lines: podnotes-private-feed:Street%20Level\n");
	expect(text).toContain("Rejoined: podnotes-private-feed:Street%20Level\n");
	expect(html, "no paragraph an image left empty").not.toMatch(/<p>(\s|<br>)*<\/p>/);
	expect(text).toContain(
		"Your private feed: podnotes-private-feed:Street%20Level. Again: podnotes-private-feed:Street%20Level.",
	);
}

function expectFits(description: Shown): void {
	expect(description).toMatchObject({
		overflow: [0, 0, 0],
		titleClearsClose: true,
		headingsFitTitle: true,
		// One margin between paragraphs, not two.
		gaps: [16],
		insideWindow: true,
		scrolls: true,
		selectable: "text",
	});
	expect(description.titleLines).toBeGreaterThan(1);
	const [light, dark] = description.linkContrast;
	expect(light, "WCAG AA for links in the light theme").toBeGreaterThanOrEqual(4.5);
	expect(dark, "WCAG AA for links in the dark theme").toBeGreaterThanOrEqual(4.5);
}

/** Scrolls the description as its device does: a desktop's arrow keys, which it has from the start, or a finger. */
async function scrollToEnd(device: "desktop" | "phone"): Promise<void> {
	const { obsidian } = getContext();
	const top = () =>
		obsidian.dev.evalJson<number>(
			'Math.round(document.querySelector(".pn-description .modal-content").scrollTop)',
		);
	expect(await top()).toBe(0);
	if (device === "phone") await touchDrag(obsidian, { x: 195, y: 600 }, { x: 195, y: 300 });
	else for (let press = 0; press < 3; press++) await pressKey(obsidian, "ArrowDown");
	await obsidian.waitFor(async () => (await top()) > 0, {
		timeoutMs: 5_000,
		intervalMs: 100,
		message: "the description scrolling",
	});
	const lastLine = await obsidian.dev.evalJson<boolean>(`(() => {
		const body = document.querySelector(".pn-description .modal-content");
		body.scrollTop = body.scrollHeight;
		return body.lastElementChild.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom;
	})()`);
	expect(lastLine, "the last line in sight at the end").toBe(true);
}

async function closeWithEscape(): Promise<void> {
	const { obsidian } = getContext();
	await pressKey(obsidian, "Escape");
	expect(await eventually(obsidian, () => isShown(obsidian, ui.description), false)).toBe(false);
}

async function screenshot(name: string): Promise<void> {
	const { obsidian } = getContext();
	await mkdir(EVIDENCE, { recursive: true });
	await obsidian.dev.screenshot(path.join(EVIDENCE, `${name}.png`));
}

/** How far the artwork moves or resizes when it stands on the stage without its button. */
async function artworkShift(): Promise<number[]> {
	return await getContext().obsidian.dev.evalJson<number[]>(`(() => {
		const button = document.querySelector(${jsLiteral(`${PLAYER_VIEW} .pn-player .pn-art`)});
		const cover = button.firstElementChild;
		const read = () => {
			const { left, top, width, height } = cover.getBoundingClientRect();
			const { borderRadius, boxShadow } = getComputedStyle(cover);
			return { box: [left, top, width, height], look: borderRadius + boxShadow };
		};
		const pressed = read();
		const target = button.getBoundingClientRect();
		button.replaceWith(cover);
		const plain = read();
		cover.replaceWith(button);
		button.append(cover);
		if (plain.look !== pressed.look) throw new Error("The artwork looks different in its button");
		return [
			...pressed.box.map((value, index) => value - plain.box[index]),
			target.width - pressed.box[2],
			target.height - pressed.box[3],
		];
	})()`);
}

test("an episode's menu shows its description, safe and redacted, while another episode plays on", async () => {
	const { obsidian } = getContext();
	const server = await openShow({ sidebar: 360 });
	await assertNoNewRuntimeErrors(obsidian);
	await play("Playing meanwhile");
	await click(obsidian, ui.collapsePlayer);

	const options = ui.episodeMenu(LONG_TITLE);
	await click(obsidian, options);
	await waitUntilShown(obsidian, ui.menuItem("Show description"));
	const items = (await shownMenu(obsidian)).map(({ title }) => title);
	expect(items.slice(0, 5)).toEqual([
		"Play",
		"Add to queue",
		"Show description",
		"Create note",
		"Download",
	]);
	await hover(obsidian, ui.menuItem("Show description"));
	await screenshot("desktop-episode-menu");
	const before = await observePlayback(obsidian);
	await click(obsidian, ui.menuItem("Show description"));

	const description = await shown();
	expectSafe(description);
	expectFits(description);
	await screenshot("desktop-description");
	await scrollToEnd("desktop");
	const during = await observePlayback(obsidian);
	expect(during).toMatchObject({ playing: true, episode: { title: "Playing meanwhile" } });
	expect(during.seconds).toBeGreaterThan(before.seconds);
	await closeWithEscape();
	await waitUntilFocused(obsidian, options);
	expect(await isShown(obsidian, ui.fullPlayer), "the full player stays closed").toBe(false);
	expect(server.requests().filter((request) => request.includes("pixel"))).toEqual([]);
	expect(await obsidian.dev.evalJson("window.descriptionRan ?? null")).toBeNull();

	await click(obsidian, ui.episodeMenu("Pictures only"));
	await waitUntilShown(obsidian, ui.menuItem("Create note"));
	expect((await shownMenu(obsidian)).map(({ title }) => title)).not.toContain("Show description");
	await waitUntilMenuTakesKeys(obsidian);
	await pressKey(obsidian, "Escape");

	await click(obsidian, ui.episode("Plain text"), { button: "right" });
	await click(obsidian, ui.menuItem("Show description"));
	expect((await shown()).text).toBe("One & two\n\nThree");
	await closeWithEscape();
	await assertNoNewRuntimeErrors(obsidian);
}, 120_000);

test.each(["desktop", "phone"] as const)(
	"on a %s, the player's artwork opens the same description, without moving a pixel",
	async (device) => {
		const { obsidian } = getContext();
		if (device === "phone") await asPhone(obsidian);
		await openShow(device === "phone" ? "right drawer" : { sidebar: 300 });
		await assertNoNewRuntimeErrors(obsidian);
		await play(LONG_TITLE);
		await waitUntilShown(obsidian, artwork);

		expect(await artworkShift()).toEqual([0, 0, 0, 0, 0, 0]);
		await screenshot(`${device}-player`);
		await click(obsidian, artwork);
		const description = await shown();
		expectSafe(description);
		expectFits(description);
		await screenshot(`${device}-description-from-player`);
		await scrollToEnd(device);
		expect(await observePlayback(obsidian)).toMatchObject({
			playing: true,
			episode: { title: LONG_TITLE },
		});
		await closeWithEscape();
		await waitUntilFocused(obsidian, artwork);
		expect(await isShown(obsidian, ui.fullPlayer), "Escape leaves the player open").toBe(true);

		await pressKey(obsidian, "Space");
		await waitUntilShown(obsidian, ui.description);
		await closeWithEscape();
		await click(obsidian, ui.playerControl("Episode options"));
		await click(obsidian, ui.menuItem("Show description"));
		expectSafe(await shown());
		await closeWithEscape();

		await click(obsidian, ui.collapsePlayer);
		await play("Pictures only");
		await waitUntilShown(obsidian, {
			name: "plain artwork",
			elements: `[...document.querySelectorAll(${jsLiteral(`${PLAYER_VIEW} .pn-stage > img.pn-cover`)})]`,
		} satisfies UiTarget);
		expect(await isShown(obsidian, artwork)).toBe(false);
		await assertNoNewRuntimeErrors(obsidian);
	},
	180_000,
);

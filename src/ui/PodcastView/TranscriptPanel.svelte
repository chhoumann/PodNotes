<script lang="ts">
	import { tick, untrack } from "svelte";
	import type { TFile } from "obsidian";
	import type { Episode } from "src/types/Episode";
	import { formatDuration } from "src/utility/formatDuration";
	import { isLocalFile } from "src/utility/isLocalFile";
	import { transcriptionChoice } from "src/services/transcription";
	import { transcriptNote } from "src/services/TranscriptionService";
	import { getEpisodeMediaType } from "src/utility/mediaType";
	import { icon } from "../obsidian/icon";
	import { openNote } from "../openNote";
	import { useServices } from "./context";
	import Panel, { reveal } from "./Panel.svelte";
	import SearchField from "./SearchField.svelte";
	import {
		cachedTranscript,
		foldCase,
		lineAt,
		loadTranscript,
		readNote,
		type SavedNote,
		type ShownTranscript,
	} from "./transcript";

	type Load =
		| { kind: "loading" }
		| { kind: "error" }
		| { kind: "none" }
		| ({ kind: "ready" } & ShownTranscript);
	type Line = { readonly start?: number; readonly speaker?: string; readonly text: string };

	let {
		episode,
		position,
		onseek,
	}: {
		episode: Episode;
		position: number;
		onseek(time: number): void;
	} = $props();
	const {
		app,
		feeds,
		online,
		settings,
		rowHasNote,
		saveTranscriptNote,
		transcribeFromAudio,
		device,
	} = useServices();

	let load = $state.raw<Load>({ kind: "loading" });
	let list: HTMLElement | undefined = $state();
	let findButton: HTMLButtonElement | undefined = $state();
	let finding = $state(false);
	let query = $state("");
	let hit = $state(0);
	let following = $state(true);
	let ownScrollTop = 0;
	let controller = new AbortController();

	const lines = $derived<readonly Line[]>(load.kind === "ready" ? load.transcript.lines : []);
	const current = $derived(
		load.kind === "ready" && load.transcript.kind === "timed"
			? lineAt(load.transcript.lines, position)
			: -1,
	);
	const needle = $derived(finding ? foldCase(query) : "");
	const shown = $derived(
		lines
			.map((line, index) => ({ line, index }))
			.filter(({ line }) => !needle || foldCase(line.text).includes(needle)),
	);
	const audio = $derived(getEpisodeMediaType(episode) === "audio");
	// The note saved before, which the command would refuse to save again. A note made, moved or
	// deleted since changes rowHasNote, and the transcript path is a setting.
	const note = $derived.by(() => {
		void $rowHasNote;
		return transcriptNote(app.vault, $settings, episode, device());
	});
	const notePath = $derived(note?.path);
	const choice = $derived(transcriptionChoice($settings));
	const provider = $derived(choice.server ? "your server" : choice.label);

	$effect(() => {
		void episode;
		finding = false;
		query = "";
		following = true;
		load = { kind: "loading" };
	});

	// The note's lines show while the feed has none, so a note saved, moved or edited shows anew.
	$effect(() => {
		const target = episode;
		const path = notePath;
		untrack(() => show(target));
		const edited =
			path === undefined
				? undefined
				: app.vault.on("modify", (file) => {
						if (file.path === path) reread(target);
					});
		return () => {
			if (edited) app.vault.offref(edited);
			controller.abort();
		};
	});

	$effect(() => {
		if (list && (finding ? needle : following)) {
			reveal(list, finding ? hit : current);
			ownScrollTop = list.scrollTop;
		}
	});

	$effect(() => {
		const scroller = list;
		if (!scroller) return;
		// A resize that lowers the list's last scroll position moves it without the reader.
		const scrolled = () => {
			const own = Math.min(ownScrollTop, scroller.scrollHeight - scroller.clientHeight);
			if (Math.abs(scroller.scrollTop - own) > 1) following = false;
		};
		scroller.addEventListener("scroll", scrolled);
		return () => scroller.removeEventListener("scroll", scrolled);
	});

	/** Loads the episode's transcript, and shows what is on screen until it has. */
	function show(target: Episode) {
		controller.abort();
		const cached = cachedTranscript(target);
		if (cached) {
			load = { kind: "ready", source: "feed", transcript: cached };
			return;
		}
		if (cached === null && !note) {
			load = { kind: "none" };
			return;
		}
		const { signal } = (controller = new AbortController());
		loadTranscript(feeds, target, signal, device(), note ? saved(note) : undefined).then(
			(shown) => {
				if (!signal.aborted) load = shown ? { kind: "ready", ...shown } : { kind: "none" };
			},
			() => {
				if (!signal.aborted) load = { kind: "error" };
			},
		);
	}

	/**
	 * Reads the edited note again. The feed's answer is the same as before, so a feed whose
	 * transcript failed is not asked again on every save, and a feed's transcript stays.
	 */
	function reread(target: Episode) {
		if (!note || load.kind === "loading" || (load.kind === "ready" && load.source === "feed"))
			return;
		controller.abort();
		const { signal } = (controller = new AbortController());
		readNote(saved(note)).then(
			(transcript) => {
				if (signal.aborted) return;
				if (transcript) load = { kind: "ready", source: "note", transcript };
				else show(target);
			},
			() => {
				if (!signal.aborted) load = { kind: "error" };
			},
		);
	}

	function saved(file: TFile): SavedNote {
		return {
			vault: app.vault,
			file,
			speakerTemplate: $settings.transcript.diarization.speakerTemplate,
		};
	}

	function seek(time: number) {
		following = true;
		onseek(time);
	}

	function findKey(event: KeyboardEvent) {
		if (event.key !== "Enter" || shown.length === 0) return;
		event.preventDefault();
		hit = (hit + (event.shiftKey ? shown.length - 1 : 1)) % shown.length;
	}

	/** Closes Find and returns whether it was open. */
	export function closeFind(): boolean {
		if (!finding) return false;
		finding = false;
		query = "";
		following = true;
		void tick().then(() => findButton?.focus());
		return true;
	}

	function pieces(text: string): string[] {
		const found: string[] = [];
		const lower = foldCase(text);
		let from = 0;
		for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
			found.push(text.slice(from, at), text.slice(at, at + needle.length));
			from = at + needle.length;
		}
		found.push(text.slice(from));
		return found;
	}
</script>

<div class="pn-tx">
	<Panel
		head={load.kind === "ready" ? head : undefined}
		list={load.kind === "ready" ? "Transcript" : undefined}
		bind:scroller={list}
	>
		{#if load.kind === "loading"}
			<div class="pn-panel-empty" role="status">Loading transcript</div>
		{:else if load.kind !== "ready"}
			{const failed = $derived(load.kind === "error")}
			<div class="pn-panel-empty" role={failed ? "alert" : undefined}>
				<span
					class="pn-panel-empty-icon"
					{@attach icon(failed ? "alert-triangle" : "captions")}
				></span>
				<span>
					{failed
						? "Transcript didn't load"
						: isLocalFile(episode)
							? "No transcript yet"
							: "No transcript in this feed"}
				</span>
				{#if failed}
					<button
						type="button"
						class="pn-btn"
						onclick={() => {
							load = { kind: "loading" };
							show(episode);
						}}
					>
						Retry
					</button>
				{/if}
				{#if note}
					{@render saveNote()}
				{:else if !failed && audio}
					<button
						type="button"
						class="pn-btn"
						disabled={!$online && !choice.server}
						onclick={() => transcribeFromAudio()}
					>
						<span {@attach icon("key")}></span>Transcribe with {provider}
						{#if !choice.server}<span class="pn-tag">Paid</span>{/if}
					</button>
				{/if}
			</div>
		{:else if shown.length === 0}
			<li class="pn-panel-empty">No lines match</li>
		{:else}
			{#each shown as { line, index }, at (index)}
				<li>
					{#if line.speaker && line.speaker !== shown[at - 1]?.line.speaker}
						<div class="pn-tx-spk">{line.speaker}</div>
					{/if}
					{#if line.start === undefined}
						<p class={["pn-row", { "is-hit": needle && at === hit }]}>
							{@render text(line.text)}
						</p>
					{:else}
						{const start = $derived(line.start)}
						<button
							type="button"
							class={[
								"pn-bare pn-row",
								{ "is-now": index === current, "is-hit": needle && at === hit },
							]}
							aria-current={index === current || undefined}
							onclick={() => seek(start)}
						>
							<span class="tm">{formatDuration(start)}</span>
							<span>{@render text(line.text)}</span>
						</button>
					{/if}
				</li>
			{/each}
		{/if}
	</Panel>
	<div class="pn-tx-live" aria-live="polite">
		{#if current >= 0 && !following && !finding}
			<button type="button" class="pn-tx-follow" onclick={() => (following = true)}>
				<span {@attach icon("captions")}></span>Follow
			</button>
		{/if}
	</div>
</div>

{#snippet text(value: string)}
	{#if needle}
		{#each pieces(value) as piece, i (i)}
			{#if i % 2}
				<mark>
					{piece}
				</mark>
			{:else}
				{piece}
			{/if}
		{/each}
	{:else}
		{value}
	{/if}
{/snippet}

{#snippet head()}
	{#if finding}
		<SearchField
			value={query}
			placeholder="Find in transcript"
			autofocus
			oninput={(value) => {
				query = value;
				hit = 0;
			}}
			onkeydown={findKey}
		/>
		<button
			type="button"
			class="pn-iconbtn"
			aria-label="Close find"
			onclick={closeFind}
			{@attach icon("x")}
		></button>
	{:else}
		{#if load.kind === "ready" && load.source === "note"}
			<span class="pn-tx-icon" {@attach icon("file-text")}></span>
			<span>Saved note</span>
		{:else}
			<span class="pn-tx-icon" {@attach icon("rss")}></span>
			<span>Feed transcript</span>
			<span class="pn-tag">Free</span>
		{/if}
		<span class="pn-spacer"></span>
		<button
			type="button"
			class="pn-iconbtn"
			aria-label="Find in transcript"
			bind:this={findButton}
			onclick={() => (finding = true)}
			{@attach icon("search")}
		></button>
		{@render saveNote()}
	{/if}
{/snippet}

{#snippet saveNote()}
	<button
		type="button"
		class="pn-btn pn-tx-save"
		disabled={!note && !$online}
		onclick={() => (note ? openNote(app, note) : saveTranscriptNote())}
	>
		<span class="pn-tx-icon" {@attach icon(note ? "file-text" : "file-plus")}></span
		><span>
			{note ? "Open note" : "Save as note"}
		</span>
	</button>
{/snippet}

<style>
	.pn-tx :global {
		position: relative;
		width: 100%;
		height: 100%;

		/* Following compares exact scroll positions, so the list must not animate them. */
		.pn-panel-scroll {
			scroll-behavior: auto;
			overflow-anchor: none;
		}

		.pn-tx-icon {
			display: flex;
			--icon-size: 14px;
		}

		.pn-tag {
			flex: none;
			padding: 1px 6px;
			border-radius: 4px;
			background: var(--background-modifier-border);
			color: var(--text-muted);
			font-size: var(--font-ui-smaller);
			font-weight: var(--font-medium);
			line-height: 1.4;
		}

		.pn-panel-head .pn-btn {
			height: 26px;
			padding: 0 var(--size-4-2);
			font-size: var(--font-ui-smaller);
		}

		.pn-panel-head:has(.pn-search) {
			gap: var(--size-2-2);
		}

		.pn-panel-head .pn-input {
			height: 28px;
		}

		.pn-tx-spk {
			margin: var(--size-4-2) 0 2px calc(44px + var(--size-4-3) + var(--size-4-2));
			color: var(--text-muted);
			font-size: var(--font-ui-smaller);
			font-weight: var(--font-semibold);
		}

		& p.pn-row {
			display: block;
			margin: 0;
		}

		.pn-row.is-hit {
			box-shadow: inset 0 0 0 1px var(--interactive-accent);
		}

		& mark {
			padding: 0 1px;
			border-radius: 2px;
			background: var(--highlight-background, var(--text-highlight-bg));
			color: inherit;
		}

		.pn-tx-live {
			position: absolute;
			left: 50%;
			bottom: var(--size-4-3);
			z-index: 3;
			transform: translateX(-50%);
		}

		.pn-tx-follow {
			gap: 6px;
			height: 28px;
			padding: 0 var(--size-4-3);
			border-radius: 14px;
			background: var(--interactive-accent);
			box-shadow: var(--shadow-s);
			color: var(--text-on-accent);
			font-size: var(--font-ui-smaller);
			font-weight: var(--font-medium);
			--icon-size: 14px;
		}

		@media (hover: hover) {
			.pn-tx-follow:hover {
				background: var(--interactive-accent-hover);
			}
		}

		/* Save keeps its label where the head has room for it, wherever the panel is. */
		.pn-panel-head {
			container-type: inline-size;

			/* 340 px: a phone's icon, title, Free tag, 44 px Find and labelled Save. */
			@container (width < 340px) {
				.pn-tx-save {
					width: 28px;
					padding: 0;
				}

				/* Folded out of sight, the label still names the button. */
				.pn-tx-save span:last-child {
					position: absolute;
					width: 1px;
					height: 1px;
					overflow: hidden;
					clip-path: inset(50%);
				}
			}
		}

		.is-phone & .pn-tx-follow {
			height: 44px;
			padding: 0 var(--size-4-4);
			border-radius: 22px;
			font-size: var(--font-ui-small);
		}
	}
</style>

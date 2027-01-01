<script lang="ts">
	import Tip from './Tip.svelte';
	import type { Medal } from '#lib/game.ts';

	type Props = {
		medal: Medal;
		/** Drawn grey: the medal that was being played for, and no longer can be won. */
		lost?: boolean;
		/** Names it for assistive technology. Left out where the words beside it
		 *  already say which medal it is, and it is decoration. */
		label?: string | undefined;
		/** What it was won for, shown beside it (see Tip.svelte): for a medal
		 *  somebody holds, as opposed to one that says what a level is worth. */
		tip?: string | undefined;
		/** Lets a tap or the keyboard bring the tip up: see Tip.svelte. */
		focusable?: boolean;
	};

	let { medal, lost = false, label, tip, focusable = false }: Props = $props();

	// Face and rim. Light enough to read on the dark page and on a team tile.
	const METAL: Record<Medal, [string, string]> = {
		bronze: ['#d98a4b', '#8f4f1f'],
		silver: ['#d5dae2', '#7d8694'],
		gold: ['#f6c93a', '#a97a08']
	};
	const GREY: [string, string] = ['#6b7280', '#4b5563'];

	const [face, rim] = $derived(lost ? GREY : METAL[medal]);
</script>

{#snippet drawing()}
	<!-- Sized by the text it sits in. -->
	<svg
		viewBox="0 0 24 24"
		class="inline-block h-[1.25em] w-[1.25em] shrink-0"
		role={label ? 'img' : undefined}
		aria-label={label}
		aria-hidden={label ? undefined : true}
		data-medal={lost ? 'lost' : medal}
	>
		<!-- Ribbon -->
		<path d="M7 1h4l2.5 8h-4z" fill={lost ? '#4b5563' : '#3b82f6'} />
		<path d="M17 1h-4l-2.5 8h4z" fill={lost ? '#374151' : '#1d4ed8'} />
		<!-- Disc -->
		<circle cx="12" cy="15.5" r="7" fill={face} stroke={rim} stroke-width="1.5" />
		<circle cx="12" cy="15.5" r="3.75" fill="none" stroke={rim} stroke-width="1" />
	</svg>
{/snippet}

{#if tip}
	<Tip text={tip} kind="medal" {focusable}>{@render drawing()}</Tip>
{:else}
	{@render drawing()}
{/if}

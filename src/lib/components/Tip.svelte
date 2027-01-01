<script lang="ts">
	import type { Snippet } from 'svelte';

	type Props = {
		/** What the tip says. */
		text: string;
		/** Which drawing it belongs to: the tests find a tip by it. */
		kind: 'medal' | 'trophy';
		/**
		 * Whether the drawing takes focus itself, so that a tap or the keyboard
		 * can bring the tip up. For one standing on its own; not for one inside a
		 * link, which has the focus already and whose tap has to follow it.
		 */
		focusable?: boolean;
		children: Snippet;
	};

	let { text, kind, focusable = false, children }: Props = $props();
</script>

<!-- A tooltip of the page's own rather than a `title`: that one takes a second
     to appear, can't be styled, and never shows for a keyboard or a finger.
     This shows while the pointer is over the drawing, while whatever it sits
     inside has keyboard focus (on the home page, a team's tile), and, where it
     can take focus itself, while it has it, which is what a tap gives it.

     One that can is a button, as a tip to be brought up by hand is: it is
     named by the drawing inside it, and pressing it does no more than focus it.
     Explicitly: Safari leaves a pressed button unfocused.

     Hidden from assistive technology, which has the drawing's own name, and
     set in its own small type whatever the text around it looks like. It
     wraps, so that near the edge of a screen it stays on it. -->
{#snippet body()}
	{@render children()}
	<span
		aria-hidden="true"
		{...{ [`data-${kind}-tip`]: '' }}
		class="pointer-events-none absolute top-full left-1/2 z-30 mt-1.5 hidden w-max max-w-52 -translate-x-1/2 rounded-md bg-gray-950 px-2.5 py-1.5 text-center font-sans text-xs leading-snug font-medium tracking-normal text-white normal-case shadow-lg ring-1 ring-white/20 group-hover/tip:block group-focus/tip:block in-focus-visible:block"
	>
		{text}
	</span>
{/snippet}

{#if focusable}
	<button
		type="button"
		class="group/tip relative inline-flex cursor-default rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
		onclick={(event) => event.currentTarget.focus()}
	>
		{@render body()}
	</button>
{:else}
	<span class="group/tip relative inline-flex">{@render body()}</span>
{/if}

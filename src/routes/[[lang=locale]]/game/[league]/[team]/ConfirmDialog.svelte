<script lang="ts">
	type Props = {
		/** Shown while true. The parent sets it back to false from either callback. */
		open: boolean;
		title: string;
		body: string;
		confirmLabel: string;
		cancelLabel: string;
		onconfirm: () => void;
		oncancel: () => void;
	};

	const { open, title, body, confirmLabel, cancelLabel, onconfirm, oncancel }: Props = $props();

	const uid = $props.id();
	let dialog = $state<HTMLDialogElement>();

	// The browser's own modal: it keeps focus inside while open, closes on
	// Escape, and hands focus back to whatever had it before when it closes,
	// which here is the level menu's button.
	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) dialog.showModal();
		else if (!open && dialog.open) dialog.close();
	});

	// Every way the dialog closes comes through here. Only the confirm button
	// sets this return value: Escape and the other button leave it empty, and
	// so mean no.
	function onclose() {
		if (!dialog) return;
		const confirmed = dialog.returnValue === 'confirm';
		dialog.returnValue = '';
		if (confirmed) onconfirm();
		else oncancel();
	}
</script>

<dialog
	bind:this={dialog}
	{onclose}
	aria-labelledby="{uid}-title"
	aria-describedby="{uid}-body"
	class="m-auto w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-white/10 bg-gray-900 p-5 text-white shadow-2xl backdrop:bg-black/60"
>
	<h2 id="{uid}-title" class="text-base font-bold">{title}</h2>
	<p id="{uid}-body" class="mt-2 text-sm text-gray-300">{body}</p>
	<form method="dialog" class="mt-5 flex justify-end gap-2">
		<!-- First, and so where focus starts: the answer that loses nothing. -->
		<button
			value="cancel"
			class="rounded-lg border border-white/20 px-4 py-2 text-sm font-semibold hover:bg-white/10"
		>
			{cancelLabel}
		</button>
		<button
			value="confirm"
			class="rounded-lg bg-white/15 px-4 py-2 text-sm font-semibold hover:bg-white/25"
		>
			{confirmLabel}
		</button>
	</form>
</dialog>

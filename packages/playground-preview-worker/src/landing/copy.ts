const statusMessage = document.getElementById("copy-status");

for (const button of document.querySelectorAll<HTMLButtonElement>(
	"[data-copy-target]"
)) {
	const target = document.getElementById(button.dataset.copyTarget ?? "");
	if (!target || !statusMessage) {
		continue;
	}

	let reset: number | undefined;
	button.hidden = false;
	button.addEventListener("click", async () => {
		window.clearTimeout(reset);
		delete button.dataset.copied;
		statusMessage.textContent = "";
		delete statusMessage.dataset.error;

		try {
			await navigator.clipboard.writeText(target.textContent ?? "");
			button.dataset.copied = "true";
			statusMessage.textContent = "Copied to clipboard.";
			reset = window.setTimeout(() => delete button.dataset.copied, 1500);
		} catch {
			const selection = window.getSelection();
			const range = document.createRange();
			range.selectNodeContents(target);
			selection?.removeAllRanges();
			selection?.addRange(range);
			statusMessage.dataset.error = "true";
			statusMessage.textContent = "Copy the selected text with your keyboard.";
		}
	});
}

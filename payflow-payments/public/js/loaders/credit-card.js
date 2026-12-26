document.addEventListener('DOMContentLoaded', () => {
	const card = document.getElementById('loader-card');
	const processingBarsContainer = document.getElementById('processing-bars');
	const bar1 = document.getElementById('bar1');
	const bar2 = document.getElementById('bar2');
	const bar3 = document.getElementById('bar3');
	const statusText = document.getElementById('status-text');

	// Initial text state
	statusText.textContent = 'Initializing...';
	statusText.style.opacity = 0; // Start transparent, then fade in

	// Animation sequence
	setTimeout(() => {
		statusText.style.animation = 'textFadeIn 0.3s ease-out forwards';
	}, 50);

	setTimeout(() => {
		// Card appears
		card.style.animation = 'cardEnter 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94) forwards';

		statusText.style.animation = 'textFadeOut 0.2s ease-in forwards';
		setTimeout(() => {
			statusText.textContent = 'Processing Payment...';
			statusText.style.animation = 'textFadeIn 0.3s ease-out forwards';
		}, 100);
	}, 200);

	setTimeout(() => {
		// Processing bars appear and animate
		processingBarsContainer.style.opacity = 1; // Make container visible
		processingBarsContainer.style.animation = 'textFadeIn 0.2s ease-out forwards';

		bar1.style.animation = 'barPulse 1.2s infinite ease-in-out';
		bar2.style.animation = 'barPulse 1.2s 0.2s infinite ease-in-out'; // Staggered
		bar3.style.animation = 'barPulse 1.2s 0.4s infinite ease-in-out'; // Staggered
	}, 250);
});

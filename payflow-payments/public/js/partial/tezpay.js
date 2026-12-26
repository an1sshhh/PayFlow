document.addEventListener('DOMContentLoaded', () => {
	const tabs = document.querySelectorAll('.payment-method-tab');
	const panes = document.querySelectorAll('.payment-content');

	tabs.forEach((tab) => {
		tab.addEventListener('click', () => {
			// 1) deactivate everything
			tabs.forEach((t) => t.classList.remove('active'));
			panes.forEach((p) => p.classList.remove('active'));

			// 2) activate this tab…
			tab.classList.add('active');

			// 3) …and the matching pane
			const id = tab.dataset.tab + '-payment';
			const pane = document.getElementById(id);
			if (pane) pane.classList.add('active');
		});
	});
});

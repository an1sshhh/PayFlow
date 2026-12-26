/* PayFlow developer docs — progressive enhancement for views/v4 pages. */
(function () {
	'use strict';

	var content = document.querySelector('.docs-content');
	if (!content) {
		return;
	}

	// Wrap tables so wide ones scroll instead of breaking the layout.
	content.querySelectorAll('table').forEach(function (table) {
		if (table.parentElement.classList.contains('table-wrap')) {
			return;
		}
		var wrap = document.createElement('div');
		wrap.className = 'table-wrap';
		table.parentNode.insertBefore(wrap, table);
		wrap.appendChild(table);
	});

	// Code blocks: syntax highlight + copy button.
	content.querySelectorAll('pre > code').forEach(function (code) {
		var pre = code.parentElement;
		var block = pre.parentElement;
		if (!block.classList.contains('code-block')) {
			block = document.createElement('div');
			block.className = 'code-block';
			pre.parentNode.insertBefore(block, pre);
			block.appendChild(pre);
		}
		if (window.hljs) {
			window.hljs.highlightElement(code);
		}
		var button = document.createElement('button');
		button.type = 'button';
		button.className = 'copy-btn';
		button.textContent = 'Copy';
		button.addEventListener('click', function () {
			var done = function () {
				button.textContent = 'Copied';
				setTimeout(function () {
					button.textContent = 'Copy';
				}, 1500);
			};
			if (navigator.clipboard) {
				navigator.clipboard.writeText(code.innerText).then(done);
			}
		});
		block.appendChild(button);
	});

	// "On this page" table of contents from section headings.
	var toc = document.querySelector('.docs-toc ul');
	var sections = Array.prototype.slice.call(content.querySelectorAll('section[id]'));
	if (toc && sections.length > 1) {
		sections.forEach(function (section) {
			var heading = section.querySelector('h2');
			if (!heading) {
				return;
			}
			var li = document.createElement('li');
			var a = document.createElement('a');
			a.href = '#' + section.id;
			a.textContent = heading.textContent;
			li.appendChild(a);
			toc.appendChild(li);
		});

		var links = toc.querySelectorAll('a');
		var setActive = function (id) {
			links.forEach(function (link) {
				link.classList.toggle('is-active', link.getAttribute('href') === '#' + id);
			});
		};
		if ('IntersectionObserver' in window) {
			var observer = new IntersectionObserver(
				function (entries) {
					entries.forEach(function (entry) {
						if (entry.isIntersecting) {
							setActive(entry.target.id);
						}
					});
				},
				{ rootMargin: '-80px 0px -70% 0px' }
			);
			sections.forEach(function (section) {
				observer.observe(section);
			});
		}
	} else if (toc) {
		toc.parentElement.style.visibility = 'hidden';
	}

	// Mobile sidebar toggle.
	var toggle = document.querySelector('.nav-toggle');
	if (toggle) {
		toggle.addEventListener('click', function () {
			var open = document.body.classList.toggle('nav-open');
			toggle.setAttribute('aria-expanded', String(open));
		});
		document.querySelectorAll('.docs-sidebar a').forEach(function (link) {
			link.addEventListener('click', function () {
				document.body.classList.remove('nav-open');
			});
		});
	}
})();

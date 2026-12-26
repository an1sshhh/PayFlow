// utilities
let get = function (selector, scope) {
	scope = scope || document;
	return scope.querySelector(selector);
};

let getAll = function (selector, scope) {
	if (!scope) scope = document;
	return scope.querySelectorAll(selector);
};

// setup typewriter effect in the terminal demo
if (document.getElementsByClassName('demo').length > 0) {
	let i = 0;
	let txt = `scribbler
            [Entry mode; press Ctrl+D to save and quit; press Ctrl+C to quit without saving]

            ###todo for new year dinner party

            - milk
            - butter
            - green onion
            - lots and lots of kiwis 🥝`;
	let speed = 60;

	function typeItOut() {
		if (i < txt.length) {
			document.getElementsByClassName('demo')[0].innerHTML += txt.charAt(i);
			i++;
			setTimeout(typeItOut, speed);
		}
	}

	setTimeout(typeItOut, 1800);
}

// toggle tabs on codeblock
window.addEventListener('load', function () {
	// get all tab_containers in the document
	let tabContainers = getAll('.tab__container');

	// bind click event to each tab container
	for (const tabContainer of tabContainers) {
		get('.tab__menu', tabContainer).addEventListener('click', tabClick);
	}

	// each click event is scoped to the tab_container
	function tabClick(event) {
		let scope = event.currentTarget.parentNode;
		let clickedTab = event.target;
		let tabs = getAll('.tab', scope);
		let panes = getAll('.tab__pane', scope);
		let activePane = get(`.${clickedTab.getAttribute('data-tab')}`, scope);

		// remove all active tab classes
		for (const tab of tabs) {
			tab.classList.remove('active');
		}

		// remove all active pane classes
		for (const pane of panes) {
			pane.classList.remove('active');
		}

		// apply active classes on desired tab and pane
		clickedTab.classList.add('active');
		activePane.classList.add('active');
	}
});

//in page scrolling for documentaiton page
let btns = getAll('.js-btn');
let sections = getAll('.js-section');

function setActiveLink(event) {
	// remove all active tab classes
	for (const btn of btns) {
		btn.classList.remove('selected');
	}

	event.target.classList.add('selected');
}

function smoothScrollTo(i, event) {
	let element = sections[i];
	setActiveLink(event);

	window.scrollTo({
		behavior: 'smooth',
		top: element.offsetTop - 20,
		left: 0,
	});
}

if (btns.length && sections.length > 0) {
	for (let i = 0; i < btns.length; i++) {
		btns[i].addEventListener('click', smoothScrollTo.bind(this, i));
	}
}

// fix menu to page-top once user starts scrolling
window.addEventListener('scroll', function () {
	let docNav = get('.doc__nav > ul');

	if (docNav) {
		if (window.scrollY > 63) {
			docNav.classList.add('fixed');
		} else {
			docNav.classList.remove('fixed');
		}
	}
});

// responsive navigation
let topNav = get('.menu');
let icon = get('.toggle');

window.addEventListener('load', function () {
	function showNav() {
		if (topNav.className === 'menu') {
			topNav.className += ' responsive';
			icon.className += ' open';
		} else {
			topNav.className = 'menu';
			icon.classList.remove('open');
		}
	}
	icon.addEventListener('click', showNav);
});

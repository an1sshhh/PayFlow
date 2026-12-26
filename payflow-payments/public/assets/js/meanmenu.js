!(function ($) {
	'use strict';
	$.fn.meanmenu = function (e) {
		let n = {
			meanMenuTarget: jQuery(this),
			meanMenuContainer: '.luvion-responsive-menu',
			meanMenuClose: 'X',
			meanMenuCloseSize: '18px',
			meanMenuOpen: '<span /><span /><span />',
			meanRevealPosition: 'right',
			meanRevealPositionDistance: '0',
			meanRevealColour: '',
			meanScreenWidth: '480',
			meanNavPush: '',
			meanShowChildren: !0,
			meanExpandableChildren: !0,
			meanExpand: '+',
			meanContract: '-',
			meanRemoveAttrs: !1,
			onePage: !1,
			meanDisplay: 'block',
			removeElements: '',
		};
		e = $.extend(n, e);
		let a = window.innerWidth || document.documentElement.clientWidth;
		return this.each(function () {
			//NOSONAR
			let n = e.meanMenuTarget,
				t = e.meanMenuContainer,
				r = e.meanMenuClose,
				i = e.meanMenuCloseSize,
				s = e.meanMenuOpen,
				u = e.meanRevealPosition,
				m = e.meanRevealPositionDistance,
				l = e.meanRevealColour,
				o = e.meanScreenWidth,
				c = e.meanNavPush,
				v = '.meanmenu-reveal',
				h = e.meanShowChildren,
				d = e.meanExpandableChildren,
				y = e.meanExpand,
				j = e.meanContract,
				Q = e.meanRemoveAttrs,
				f = e.onePage,
				g = e.meanDisplay,
				p = e.removeElements,
				C = !1;
				//NOSONAR
			((/iPhone/i.exec(navigator.userAgent) ||
				/iPod/i.exec(navigator.userAgent) ||
				/iPad/i.exec(navigator.userAgent) ||
				/Android/i.exec(navigator.userAgent) ||
				/Blackberry/i.exec(navigator.userAgent) ||
				/Windows Phone/i.exec(navigator.userAgent)) &&
				(C = !0),
				(/MSIE 8/i.exec(navigator.userAgent) || /MSIE 7/i.exec(navigator.userAgent)) &&
					jQuery('html').css('overflow-y', 'scroll')); //NOSONAR
			let w = '',
				x = function () {
					if ('center' === u) {
						let e = window.innerWidth || document.documentElement.clientWidth,
							n = e / 2 - 22 + 'px';
						w = 'left:' + n + ';right:auto;'; //NOSONAR
						if (C) {
							jQuery('.meanmenu-reveal').animate({ left: n });
						} else {
							jQuery('.meanmenu-reveal').css('left', n);
						}
					}
				},
				handleNavItemClick = function () {
					if (jQuery(this).is('.mean-remove')) {
						jQuery(this).attr('class', 'mean-remove');
					} else {
						jQuery(this).removeAttr('class');
					}
					jQuery(this).removeAttr('id'); //NOSONAR
				},
				handleSubmenuExpand = function () {
					if (jQuery(this).children().length) {
						jQuery(this, 'li:first')
							.parent()
							.append('<a class="mean-expand" href="#" style="font-size: ' + i + '">' + y + '</a>');
					}
				},
				handleExpandClick = function (e) {
					e.preventDefault();
					if (jQuery(this).hasClass('mean-clicked')) {
						jQuery(this).text(y);
						jQuery(this).prev('ul').slideUp(300);
					} else {
						jQuery(this).text(j);
						jQuery(this).prev('ul').slideDown(300);
					}
					jQuery(this).toggleClass('mean-clicked');
				},
				handleMenuClick = function (e) {
					e.preventDefault();
					if (A === !1) {
						M.css('text-align', 'center');
						M.css('text-indent', '0');
						M.css('font-size', i);
						jQuery('.mean-nav ul:first').slideDown();
						A = !0;
					} else {
						jQuery('.mean-nav ul:first').slideUp();
						A = !1;
					}
					M.toggleClass('meanclose');
					P();
					jQuery(p).addClass('mean-remove'); //NOSONAR
				},
				handleOnePageClick = function () {
					jQuery('.mean-nav ul:first').slideUp();
					A = !1;
					jQuery(M).toggleClass('meanclose').html(s); //NOSONAR
				},
				A = !1,
				E = !1;
			if ('right' === u) {
				w = 'right:' + m + ';left:auto;';
			}
			if ('left' === u) {
				w = 'left:' + m + ';right:auto;';
			}
			x(); //NOSONAR
			let M = '',
				P = function () {
					M.html(jQuery(M).is('.meanmenu-reveal.meanclose') ? r : s);
				},
				W = function () {
					//NOSONAR
					jQuery('.mean-bar,.mean-push').remove();
					jQuery(t).removeClass('mean-container');
					jQuery(n).css('display', g);
					A = !1;
					E = !1;
					jQuery(p).removeClass('mean-remove'); //NOSONAR
				},
				b = function () {
					let e = 'background:' + l + ';color:' + l + ';' + w;
					if (o >= a) {
						jQuery(p).addClass('mean-remove');
						E = !0;
						jQuery(t).addClass('mean-container');
						jQuery('.mean-container').prepend(
							'<div class="mean-bar"><a href="#nav" class="meanmenu-reveal" style="' +
								e +
								'">Show Navigation</a><nav class="mean-nav"></nav></div>'
						); //NOSONAR
						let r = jQuery(n).html();
						jQuery('.mean-nav').html(r);
						if (Q) {
							jQuery('nav.mean-nav ul, nav.mean-nav ul *').each(handleNavItemClick);
						}
						jQuery(n).before('<div class="mean-push" />');
						jQuery('.mean-push').css('margin-top', c);
						jQuery(n).hide();
						jQuery('.meanmenu-reveal').show();
						jQuery(v).html(s);
						M = jQuery(v);
						jQuery('.mean-nav ul').hide();
						if (h) {
							if (d) {
								jQuery('.mean-nav ul ul').each(handleSubmenuExpand);
								jQuery('.mean-expand').on('click', handleExpandClick);
							} else {
								jQuery('.mean-nav ul ul').show();
							}
						} else {
							jQuery('.mean-nav ul ul').hide();
						}
						jQuery('.mean-nav ul li').last().addClass('mean-last');
						M.removeClass('meanclose');
						jQuery(M).click(handleMenuClick);
						if (f) {
							jQuery('.mean-nav ul > li > a:first-child').on('click', handleOnePageClick);
						}
					} else W();
				};
			if (C) {
				jQuery(window).resize(function () {
					a = window.innerWidth || document.documentElement.clientWidth;
					W();
					if (o >= a) {
						b();
						x();
					} else {
						W();
					}
				});
			}
			jQuery(window).resize(function () {
				a = window.innerWidth || document.documentElement.clientWidth;
				if (C) {
					x();
					if (o >= a) {
						if (E === !1) b();
					} else {
						W();
					}
				} else {
					W();
					if (o >= a) {
						b();
						x();
					}
				}
			});
			b();
		});
	};
})(jQuery);

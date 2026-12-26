/* eslint-disable */ // NOSONAR

/*!
 * Modernizr v2.7.2
 * www.modernizr.com
 *
 * Copyright (c) Faruk Ates, Paul Irish, Alex Sexton
 * Available under the BSD and MIT licenses: www.modernizr.com/license/ // NOSONAR
 */
; window.Modernizr = function (a, b, c) { function u(a) { j.cssText = a } function v(a, b) { return u(prefixes.join(a + ";") + (b || "")) } function w(a, b) { return typeof a === b } function x(a, b) { return !!~("" + a).indexOf(b) } function y(a, b, d) { for (let e in a) { let f = b[a[e]]; if (f !== c) return d === !1 ? a[e] : w(f, "function") ? f.bind(d || b) : f } return !1 } let d = "2.8.3", e = {}, f = !0, g = b.documentElement, h = "modernizr", i = b.createElement(h), j = i.style, k, l = {}.toString, m = {}, n = {}, o = {}, p = [], q = p.slice, r, s = {}.hasOwnProperty, t; !w(s, "undefined") && !w(s.call, "undefined") ? t = function (a, b) { return s.call(a, b) } : t = function (a, b) { return b in a && w(a.constructor.prototype[b], "undefined") }, Function.prototype.bind || (Function.prototype.bind = function (b) { let c = this; if (typeof c != "function") throw new TypeError; let d = q.call(arguments, 1), e = function () { if (this instanceof e) { let a = function () { }; a.prototype = c.prototype; let f = new a, g = c.apply(f, d.concat(q.call(arguments))); return Object(g) === g ? g : f } return c.apply(b, d.concat(q.call(arguments))) }; return e }); for (let z in m) t(m, z) && (r = z.toLowerCase(), e[r] = m[z](), p.push((e[r] ? "" : "no-") + r)); return e.addTest = function (a, b) { if (typeof a == "object") for (let d in a) t(a, d) && e.addTest(d, a[d]); else { a = a.toLowerCase(); if (e[a] !== c) return e; b = typeof b == "function" ? b() : b, typeof f != "undefined" && f && (g.className += " " + (b ? "" : "no-") + a), e[a] = b } return e }, u(""), i = k = null, function (a, b) { function l(a, b) { let c = a.createElement("p"), d = a.getElementsByTagName("head")[0] || a.documentElement; return c.innerHTML = "x<style>" + b + "</style>", d.insertBefore(c.lastChild, d.firstChild) } function m() { let a = s.elements; return typeof a == "string" ? a.split(" ") : a } function n(a) { let b = j[a[h]]; return b || (b = {}, i++, a[h] = i, j[i] = b), b } function o(a, c, d) { c || (c = b); if (k) return c.createElement(a); d || (d = n(c)); let g; return d.cache[a] ? g = d.cache[a].cloneNode() : f.test(a) ? g = (d.cache[a] = d.createElem(a)).cloneNode() : g = d.createElem(a), g.canHaveChildren && !e.test(a) && !g.tagUrn ? d.frag.appendChild(g) : g } function p(a, c) { a || (a = b); if (k) return a.createDocumentFragment(); c = c || n(a); let d = c.frag.cloneNode(), e = 0, f = m(), g = f.length; for (; e < g; e++)d.createElement(f[e]); return d } function q(a, b) { b.cache || (b.cache = {}, b.createElem = a.createElement, b.createFrag = a.createDocumentFragment, b.frag = b.createFrag()), a.createElement = function (c) { return s.shivMethods ? o(c, a, b) : b.createElem(c) }, a.createDocumentFragment = Function("h,f", "return function(){let n=f.cloneNode(),c=n.createElement;h.shivMethods&&(" + m().join().replace(/[\w\-]+/g, function (a) { return b.createElem(a), b.frag.createElement(a), 'c("' + a + '")' }) + ");return n}")(s, b.frag) } function r(a) { a || (a = b); let c = n(a); return s.shivCSS && !g && !c.hasCSS && (c.hasCSS = !!l(a, "article,aside,dialog,figcaption,figure,footer,header,hgroup,main,nav,section{display:block}mark{background:#FF0;color:#000}template{display:none}")), k || q(a, c), a } let c = "3.7.0", d = a.html5 || {}, e = /^<|^(?:button|map|select|textarea|object|iframe|option|optgroup)$/i, f = /^(?:a|b|code|div|fieldset|h1|h2|h3|h4|h5|h6|i|label|li|ol|p|q|span|strong|style|table|tbody|td|th|tr|ul)$/i, g, h = "_html5shiv", i = 0, j = {}, k; (function () { try { let a = b.createElement("a"); a.innerHTML = "<xyz></xyz>", g = "hidden" in a, k = a.childNodes.length == 1 || function () { b.createElement("a"); let a = b.createDocumentFragment(); return typeof a.cloneNode == "undefined" || typeof a.createDocumentFragment == "undefined" || typeof a.createElement == "undefined" }() } catch (c) { g = !0, k = !0 } })(); let s = { elements: d.elements || "abbr article aside audio bdi canvas data datalist details dialog figcaption figure footer header hgroup main mark meter nav output progress section summary template time video", version: c, shivCSS: d.shivCSS !== !1, supportsUnknownElements: k, shivMethods: d.shivMethods !== !1, type: "default", shivDocument: r, createElement: o, createDocumentFragment: p }; a.html5 = s, r(b) }(this, b), e._version = d, g.className = g.className.replace(/(^|\s)no-js(\s|$)/, "$1$2") + (f ? " js " + p.join(" ") : ""), e }(this, this.document), function (a, b, c) { function d(a) { return "[object Function]" == o.call(a) } function e(a) { return "string" == typeof a } function f() { } function g(a) { return !a || "loaded" == a || "complete" == a || "uninitialized" == a } function h() { let a = p.shift(); q = 1, a ? a.t ? m(function () { ("c" == a.t ? B.injectCss : B.injectJs)(a.s, 0, a.a, a.x, a.e, 1) }, 0) : (a(), h()) : q = 0 } function i(a, c, d, e, f, i, j) { function k(b) { if (!o && g(l.readyState) && (u.r = o = 1, !q && h(), l.onload = l.onreadystatechange = null, b)) { "img" != a && m(function () { t.removeChild(l) }, 50); for (let d in y[c]) y[c].hasOwnProperty(d) && y[c][d].onload() } } let j = j || B.errorTimeout, l = b.createElement(a), o = 0, r = 0, u = { t: d, s: c, e: f, a: i, x: j }; 1 === y[c] && (r = 1, y[c] = []), "object" == a ? l.data = c : (l.src = c, l.type = a), l.width = l.height = "0", l.onerror = l.onload = l.onreadystatechange = function () { k.call(this, r) }, p.splice(e, 0, u), "img" != a && (r || 2 === y[c] ? (t.insertBefore(l, s ? null : n), m(k, j)) : y[c].push(l)) } function j(a, b, c, d, f) { return q = 0, b = b || "j", e(a) ? i("c" == b ? v : u, a, b, this.i++, c, d, f) : (p.splice(this.i++, 0, a), 1 == p.length && h()), this } function k() { let a = B; return a.loader = { load: j, i: 0 }, a } let l = b.documentElement, m = a.setTimeout, n = b.getElementsByTagName("script")[0], o = {}.toString, p = [], q = 0, r = "MozAppearance" in l.style, s = r && !!b.createRange().compareNode, t = s ? l : n.parentNode, l = a.opera && "[object Opera]" == o.call(a.opera), l = !!b.attachEvent && !l, u = r ? "object" : l ? "script" : "img", v = l ? "script" : u, w = Array.isArray || function (a) { return "[object Array]" == o.call(a) }, x = [], y = {}, z = { timeout: function (a, b) { return b.length && (a.timeout = b[0]), a } }, A, B; B = function (a) { function b(a) { let a = a.split("!"), b = x.length, c = a.pop(), d = a.length, c = { url: c, origUrl: c, prefixes: a }, e, f, g; for (f = 0; f < d; f++)g = a[f].split("="), (e = z[g.shift()]) && (c = e(c, g)); for (f = 0; f < b; f++)c = x[f](c); return c } function g(a, e, f, g, h) { let i = b(a), j = i.autoCallback; i.url.split(".").pop().split("?").shift(), i.bypass || (e && (e = d(e) ? e : e[a] || e[g] || e[a.split("/").pop().split("?")[0]]), i.instead ? i.instead(a, e, f, g, h) : (y[i.url] ? i.noexec = !0 : y[i.url] = 1, f.load(i.url, i.forceCSS || !i.forceJS && "css" == i.url.split(".").pop().split("?").shift() ? "c" : c, i.noexec, i.attrs, i.timeout), (d(e) || d(j)) && f.load(function () { k(), e && e(i.origUrl, h, g), j && j(i.origUrl, h, g), y[i.url] = 2 }))) } function h(a, b) { function c(a, c) { if (a) { if (e(a)) c || (j = function () { let a = [].slice.call(arguments); k.apply(this, a), l() }), g(a, j, b, 0, h); else if (Object(a) === a) for (n in m = function () { let b = 0, c; for (c in a) a.hasOwnProperty(c) && b++; return b }(), a) a.hasOwnProperty(n) && (!c && !--m && (d(j) ? j = function () { let a = [].slice.call(arguments); k.apply(this, a), l() } : j[n] = function (a) { return function () { let b = [].slice.call(arguments); a && a.apply(this, b), l() } }(k[n])), g(a[n], j, b, n, h)) } else !c && l() } let h = !!a.test, i = a.load || a.both, j = a.callback || f, k = j, l = a.complete || f, m, n; c(h ? a.yep : a.nope, !!i), i && c(i) } let i, j, l = this.yepnope.loader; if (e(a)) g(a, 0, l, 0); else if (w(a)) for (i = 0; i < a.length; i++)j = a[i], e(j) ? g(j, 0, l, 0) : w(j) ? B(j) : Object(j) === j && h(j, l); else Object(a) === a && h(a, l) }, B.addPrefix = function (a, b) { z[a] = b }, B.addFilter = function (a) { x.push(a) }, B.errorTimeout = 1e4, null == b.readyState && b.addEventListener && (b.readyState = "loading", b.addEventListener("DOMContentLoaded", A = function () { b.removeEventListener("DOMContentLoaded", A, 0), b.readyState = "complete" }, 0)), a.yepnope = k(), a.yepnope.executeStack = h, a.yepnope.injectJs = function (a, c, d, e, i, j) { let k = b.createElement("script"), l, o, e = e || B.errorTimeout; k.src = a; for (o in d) k.setAttribute(o, d[o]); c = j ? h : c || f, k.onreadystatechange = k.onload = function () { !l && g(k.readyState) && (l = 1, c(), k.onload = k.onreadystatechange = null) }, m(function () { l || (l = 1, c(1)) }, e), i ? k.onload() : n.parentNode.insertBefore(k, n) }, a.yepnope.injectCss = function (a, c, d, e, g, i) { let e = b.createElement("link"), j, c = i ? h : c || f; e.href = a, e.rel = "stylesheet", e.type = "text/css"; for (j in d) e.setAttribute(j, d[j]); g || (n.parentNode.insertBefore(e, n), m(c, 0)) } }(this, document), Modernizr.load = function () { yepnope.apply(window, [].slice.call(arguments, 0)) }; // NOSONAR // COMPLEX FUNCTION

//! moment.js
//! version : 2.20.1
//! authors : Tim Wood, Iskren Chernev, Moment.js contributors
//! license : MIT
//! momentjs.com

; (function (global, factory) {
    typeof exports === 'object' && typeof module !== 'undefined' ? module.exports = factory() : // NOSONAR // NESTED TERNARY
        typeof define === 'function' && define.amd ? define(factory) : // NOSONAR // NESTED TERNARY
            global.moment = factory() // NOSONAR
}(this, (function () {
    'use strict';

    let hookCallback;

    function hooks() {
        return hookCallback.apply(null, arguments); // NOSONAR
    }

    // This is done to register the method called with moment()
    // without creating circular dependencies.
    function setHookCallback(callback) {
        hookCallback = callback;
    }

    function isArray(input) {
        return input instanceof Array || Object.prototype.toString.call(input) === '[object Array]'; // NOSONAR
    }

    function isObject(input) {
        // IE8 will treat undefined and null as object if it wasn't for
        // input != null // NOSONAR
        return input != null && Object.prototype.toString.call(input) === '[object Object]'; // NOSONAR
    }

    function isObjectEmpty(obj) {
        if (Object.getOwnPropertyNames) { // NOSONAR
            return (Object.getOwnPropertyNames(obj).length === 0); // NOSONAR
        } else {
            let k;
            for (k in obj) { // NOSONAR
                if (obj.hasOwnProperty(k)) { // NOSONAR
                    return false;
                }
            }
            return true;
        }
    }

    function isUndefined(input) {
        return input === void 0;
    }

    function isNumber(input) {
        return typeof input === 'number' || Object.prototype.toString.call(input) === '[object Number]'; // NOSONAR
    }

    function isDate(input) {
        return input instanceof Date || Object.prototype.toString.call(input) === '[object Date]'; // NOSONAR
    }

    function map(arr, fn) {
        let res = [], i;
        for (i = 0; i < arr.length; ++i) { // NOSONAR
            res.push(fn(arr[i], i)); // NOSONAR
        }
        return res;
    }

    function hasOwnProp(a, b) {
        return Object.prototype.hasOwnProperty.call(a, b); // NOSONAR
    }

    function extend(a, b) {
        for (let i in b) { // NOSONAR
            if (hasOwnProp(b, i)) {
                a[i] = b[i];
            }
        }

        if (hasOwnProp(b, 'toString')) {
            a.toString = b.toString;
        }

        if (hasOwnProp(b, 'valueOf')) {
            a.valueOf = b.valueOf;
        }

        return a;
    }

    function createUTC(input, format, locale, strict) {
        return createLocalOrUTC(input, format, locale, strict, true).utc();
    }

    function defaultParsingFlags() {
        // We need to deep clone this object.
        return {
            empty: false,
            unusedTokens: [],
            unusedInput: [],
            overflow: -2,
            charsLeftOver: 0,
            nullInput: false,
            invalidMonth: null,
            invalidFormat: false,
            userInvalidated: false,
            iso: false,
            parsedDateParts: [],
            meridiem: null,
            rfc2822: false,
            weekdayMismatch: false
        };
    }

    function getParsingFlags(m) {
        if (m._pf == null) { // NOSONAR
            m._pf = defaultParsingFlags(); // NOSONAR
        }
        return m._pf;
    }

    let some;
    if (Array.prototype.some) { // NOSONAR
        some = Array.prototype.some;
    } else {
        some = function (fun) {
            let t = Object(this); // NOSONAR
            let len = t.length >>> 0; // NOSONAR

            for (let i = 0; i < len; i++) { // NOSONAR
                if (i in t && fun.call(this, t[i], i, t)) { // NOSONAR
                    return true;
                }
            }

            return false;
        };
    }

    function isValid(m) {
        if (m._pf == null) { // NOSONAR
            let flags = getParsingFlags(m);
            let parsedParts = some.call(flags.parsedDateParts, function (i) { // NOSONAR
                return i != null; // NOSONAR
            });
            let isNowValid = !isNaN(m._d.getTime()) && // NOSONAR
                flags.overflow < 0 && // NOSONAR
                !flags.empty &&
                !flags.invalidMonth &&
                !flags.invalidWeekday &&
                !flags.weekdayMismatch &&
                !flags.nullInput &&
                !flags.invalidFormat &&
                !flags.userInvalidated &&
                (!flags.meridiem || (flags.meridiem && parsedParts)); // NOSONAR

            if (m._strict) { // NOSONAR
                isNowValid = isNowValid &&
                    flags.charsLeftOver === 0 &&
                    flags.unusedTokens.length === 0 &&
                    flags.bigHour === undefined;
            }

            if (Object.isFrozen == null || !Object.isFrozen(m)) { // NOSONAR
                m._isValid = isNowValid;
            }
            else {
                return isNowValid;
            }
        }
        return m._isValid;
    }

    function createInvalid(flags) {
        let m = createUTC(NaN);
        if (flags != null) { // NOSONAR
            extend(getParsingFlags(m), flags);
        }
        else {
            getParsingFlags(m).userInvalidated = true;
        }

        return m;
    }

    // Plugins that add properties should also add the key here (null value),
    // so we can properly clone ourselves.
    let momentProperties = hooks.momentProperties = [];

    function copyConfig(to, from) { // NOSONAR
        let i, prop, val;

        if (!isUndefined(from._isAMomentObject)) { // NOSONAR
            to._isAMomentObject = from._isAMomentObject;
        }
        if (!isUndefined(from._i)) { // NOSONAR
            to._i = from._i;
        }
        if (!isUndefined(from._f)) { // NOSONAR
            to._f = from._f;
        }
        if (!isUndefined(from._l)) { // NOSONAR
            to._l = from._l;
        }
        if (!isUndefined(from._strict)) { // NOSONAR
            to._strict = from._strict;
        }
        if (!isUndefined(from._tzm)) { // NOSONAR
            to._tzm = from._tzm;
        }
        if (!isUndefined(from._isUTC)) { // NOSONAR
            to._isUTC = from._isUTC;
        }
        if (!isUndefined(from._offset)) { // NOSONAR
            to._offset = from._offset;
        }
        if (!isUndefined(from._pf)) { // NOSONAR
            to._pf = getParsingFlags(from); // NOSONAR
        }
        if (!isUndefined(from._locale)) { // NOSONAR
            to._locale = from._locale;
        }

        if (momentProperties.length > 0) { // NOSONAR
            for (i = 0; i < momentProperties.length; i++) { // NOSONAR
                prop = momentProperties[i];
                val = from[prop];
                if (!isUndefined(val)) {
                    to[prop] = val;
                }
            }
        }

        return to;
    }

    let updateInProgress = false;

    // Moment prototype object
    function Moment(config) {
        copyConfig(this, config);
        this._d = new Date(config._d != null ? config._d.getTime() : NaN); // NOSONAR
        if (!this.isValid()) {
            this._d = new Date(NaN); // NOSONAR
        }
        // Prevent infinite loop in case updateOffset creates new moment
        // objects.
        if (updateInProgress === false) { // NOSONAR
            updateInProgress = true;
            hooks.updateOffset(this);
            updateInProgress = false;
        }
    }

    function isMoment(obj) {
        return obj instanceof Moment || (obj != null && obj._isAMomentObject != null); // NOSONAR
    }

    function absFloor(number) {
        if (number < 0) {
            // -0 -> 0
            return Math.ceil(number) || 0; // NOSONAR
        } else {
            return Math.floor(number); // NOSONAR
        }
    }

    function toInt(argumentForCoercion) {
        let coercedNumber = +argumentForCoercion,
            value = 0;

        if (coercedNumber !== 0 && isFinite(coercedNumber)) { // NOSONAR
            value = absFloor(coercedNumber);
        }

        return value;
    }

    // compare two arrays, return the number of differences
    function compareArrays(array1, array2, dontConvert) {
        let len = Math.min(array1.length, array2.length), // NOSONAR
            lengthDiff = Math.abs(array1.length - array2.length), // NOSONAR
            diffs = 0,
            i;
        for (i = 0; i < len; i++) {
            if ((dontConvert && array1[i] !== array2[i]) || // NOSONAR
                (!dontConvert && toInt(array1[i]) !== toInt(array2[i]))) { // NOSONAR
                diffs++;
            }
        }
        return diffs + lengthDiff;
    }

    function warn(msg) {
        if (hooks.suppressDeprecationWarnings === false &&
            (typeof console !== 'undefined') && console.warn) { // NOSONAR
            console.warn('Deprecation warning: ' + msg); // NOSONAR
        }
    }

    function deprecate(msg, fn) {
        let firstTime = true;

        return extend(function () {
            if (hooks.deprecationHandler != null) { // NOSONAR
                hooks.deprecationHandler(null, msg);
            }
            if (firstTime) {
                let args = [];
                let arg;
                for (let i = 0; i < arguments.length; i++) { // NOSONAR
                    arg = '';
                    if (typeof arguments[i] === 'object') { // NOSONAR
                        arg += '\n[' + i + '] ';
                        for (let key in arguments[0]) { // NOSONAR
                            arg += key + ': ' + arguments[0][key] + ', ';
                        }
                        arg = arg.slice(0, -2); // Remove trailing comma and space // NOSONAR
                    } else {
                        arg = arguments[i];
                    }
                    args.push(arg); // NOSONAR
                }
                warn(msg + '\nArguments: ' + Array.prototype.slice.call(args).join('') + '\n' + (new Error()).stack); // NOSONAR
                firstTime = false;
            }
            return fn.apply(this, arguments); // NOSONAR
        }, fn);
    }

    let deprecations = {};

    function deprecateSimple(name, msg) {
        if (hooks.deprecationHandler != null) { // NOSONAR
            hooks.deprecationHandler(name, msg);
        }
        if (!deprecations[name]) {
            warn(msg);
            deprecations[name] = true;
        }
    }

    hooks.suppressDeprecationWarnings = false;
    hooks.deprecationHandler = null;

    function isFunction(input) { // NOSONAR
        return input instanceof Function || Object.prototype.toString.call(input) === '[object Function]'; // NOSONAR
    }

    function set(config) {
        let prop, i;
        for (i in config) { // NOSONAR
            prop = config[i];
            if (isFunction(prop)) { // NOSONAR
                this[i] = prop;
            } else {
                this['_' + i] = prop;
            }
        }
        this._config = config;
        // Lenient ordinal parsing accepts just a number in addition to
        this._dayOfMonthOrdinalParseLenient = new RegExp(
            (this._dayOfMonthOrdinalParse.source || this._ordinalParse.source) + // NOSONAR
            '|' + (/\d{1,2}/).source); // NOSONAR
    }

    function mergeConfigs(parentConfig, childConfig) {
        let res = extend({}, parentConfig), prop;
        for (prop in childConfig) { // NOSONAR
            if (hasOwnProp(childConfig, prop)) {
                if (isObject(parentConfig[prop]) && isObject(childConfig[prop])) { // NOSONAR
                    res[prop] = {};
                    extend(res[prop], parentConfig[prop]);
                    extend(res[prop], childConfig[prop]);
                } else if (childConfig[prop] != null) { // NOSONAR
                    res[prop] = childConfig[prop];
                } else {
                    delete res[prop];
                }
            }
        }
        for (prop in parentConfig) { // NOSONAR
            if (hasOwnProp(parentConfig, prop) &&
                !hasOwnProp(childConfig, prop) &&
                isObject(parentConfig[prop])) {
                // make sure changes to properties don't modify parent config
                res[prop] = extend({}, res[prop]);
            }
        }
        return res;
    }

    function Locale(config) {
        if (config != null) { // NOSONAR
            this.set(config);
        }
    }

    let keys;

    if (Object.keys) { // NOSONAR
        keys = Object.keys;
    } else {
        keys = function (obj) {
            let i, res = [];
            for (i in obj) { // NOSONAR
                if (hasOwnProp(obj, i)) {
                    res.push(i); // NOSONAR
                }
            }
            return res;
        };
    }

    let defaultCalendar = {
        sameDay: '[Today at] LT',
        nextDay: '[Tomorrow at] LT',
        nextWeek: 'dddd [at] LT',
        lastDay: '[Yesterday at] LT',
        lastWeek: '[Last] dddd [at] LT',
        sameElse: 'L'
    };

    function calendar(key, mom, now) {
        let output = this._calendar[key] || this._calendar['sameElse'];
        return isFunction(output) ? output.call(mom, now) : output; // NOSONAR
    }

    let defaultLongDateFormat = {
        LTS: 'h:mm:ss A',
        LT: 'h:mm A',
        L: 'MM/DD/YYYY', // NOSONAR
        LL: 'MMMM D, YYYY',
        LLL: 'MMMM D, YYYY h:mm A',
        LLLL: 'dddd, MMMM D, YYYY h:mm A'
    };

    function longDateFormat(key) {
        let format = this._longDateFormat[key],
            formatUpper = this._longDateFormat[key.toUpperCase()]; // NOSONAR

        if (format || !formatUpper) { // NOSONAR
            return format;
        }

        this._longDateFormat[key] = formatUpper.replace(/MMMM|MM|DD|dddd/g, function (val) { // NOSONAR
            return val.slice(1); // NOSONAR
        });

        return this._longDateFormat[key];
    }

    let defaultInvalidDate = 'Invalid date';

    function invalidDate() {
        return this._invalidDate;
    }

    let defaultOrdinal = '%d';
    let defaultDayOfMonthOrdinalParse = /\d{1,2}/; // NOSONAR

    function ordinal(number) {
        return this._ordinal.replace('%d', number); // NOSONAR
    }

    let defaultRelativeTime = {
        future: 'in %s',
        past: '%s ago',
        s: 'a few seconds',
        ss: '%d seconds',
        m: 'a minute',
        mm: '%d minutes',
        h: 'an hour',
        hh: '%d hours',
        d: 'a day',
        dd: '%d days',
        M: 'a month',
        MM: '%d months',
        y: 'a year',
        yy: '%d years'
    };

    function relativeTime(number, withoutSuffix, string, isFuture) {
        let output = this._relativeTime[string];
        return (isFunction(output)) ? // NOSONAR
            output(number, withoutSuffix, string, isFuture) :
            output.replace(/%d/i, number); // NOSONAR
    }

    function pastFuture(diff, output) {
        let format = this._relativeTime[diff > 0 ? 'future' : 'past']; // NOSONAR
        return isFunction(format) ? format(output) : format.replace(/%s/i, output); // NOSONAR
    }

    let aliases = {};

    function addUnitAlias(unit, shorthand) {
        let lowerCase = unit.toLowerCase(); // NOSONAR
        aliases[lowerCase] = aliases[lowerCase + 's'] = aliases[shorthand] = unit;
    }

    function normalizeUnits(units) {
        return typeof units === 'string' ? aliases[units] || aliases[units.toLowerCase()] : undefined; // NOSONAR
    }

    function normalizeObjectUnits(inputObject) {
        let normalizedInput = {},
            normalizedProp,
            prop;

        for (prop in inputObject) { // NOSONAR
            if (hasOwnProp(inputObject, prop)) {
                normalizedProp = normalizeUnits(prop);
                if (normalizedProp) {
                    normalizedInput[normalizedProp] = inputObject[prop];
                }
            }
        }

        return normalizedInput;
    }

    let priorities = {};

    function addUnitPriority(unit, priority) {
        priorities[unit] = priority;
    }

    function getPrioritizedUnits(unitsObj) {
        let units = [];
        for (let u in unitsObj) { // NOSONAR
            units.push({ unit: u, priority: priorities[u] }); // NOSONAR
        }
        units.sort(function (a, b) { // NOSONAR
            return a.priority - b.priority;
        });
        return units;
    }

    function zeroFill(number, targetLength, forceSign) {
        let absNumber = '' + Math.abs(number), // NOSONAR
            zerosToFill = targetLength - absNumber.length,
            sign = number >= 0;
        return (sign ? (forceSign ? '+' : '') : '-') + // NOSONAR // NESTED TERNARY
            Math.pow(10, Math.max(0, zerosToFill)).toString().substr(1) + absNumber; // NOSONAR
    }

    let formattingTokens = /(\[[^\[]*\])|(\\)?([Hh]mm(ss)?|Mo|MM?M?M?|Do|DDDo|DD?D?D?|ddd?d?|do?|w[o|w]?|W[o|W]?|Qo?|YYYYYY|YYYYY|YYYY|YY|gg(ggg?)?|GG(GGG?)?|e|E|a|A|hh?|HH?|kk?|mm?|ss?|S{1,9}|x|X|zz?|ZZ?|.)/g; // NOSONAR

    let localFormattingTokens = /(\[[^\[]*\])|(\\)?(LTS|LT|LL?L?L?|l{1,4})/g; // NOSONAR

    let formatFunctions = {};

    let formatTokenFunctions = {};

    // token:    'M'
    // padded:   ['MM', 2]
    // ordinal:  'Mo'
    // callback: function () { this.month() + 1 }
    function addFormatToken(token, padded, ordinal, callback) {
        let func = callback;
        if (typeof callback === 'string') { // NOSONAR
            func = function () {
                return this[callback]();
            };
        }
        if (token) {
            formatTokenFunctions[token] = func;
        }
        if (padded) {
            formatTokenFunctions[padded[0]] = function () {
                return zeroFill(func.apply(this, arguments), padded[1], padded[2]); // NOSONAR
            };
        }
        if (ordinal) {
            formatTokenFunctions[ordinal] = function () {
                return this.localeData().ordinal(func.apply(this, arguments), token); // NOSONAR
            };
        }
    }

    function removeFormattingTokens(input) {
        if (input.match(/\[[\s\S]/)) { // NOSONAR
            return input.replace(/^\[|\]$/g, ''); // NOSONAR
        }
        return input.replace(/\\/g, ''); // NOSONAR
    }

    function makeFormatFunction(format) { // NOSONAR
        let array = format.match(formattingTokens), i, length; // NOSONAR

        for (i = 0, length = array.length; i < length; i++) { // NOSONAR
            if (formatTokenFunctions[array[i]]) {
                array[i] = formatTokenFunctions[array[i]];
            } else {
                array[i] = removeFormattingTokens(array[i]);
            }
        }

        return function (mom) {
            let output = '', i;
            for (i = 0; i < length; i++) {
                output += isFunction(array[i]) ? array[i].call(mom, format) : array[i]; // NOSONAR
            }
            return output;
        };
    }

    // format date using native date object
    function formatMoment(m, format) {
        if (!m.isValid()) {
            return m.localeData().invalidDate();
        }

        format = expandFormat(format, m.localeData());
        formatFunctions[format] = formatFunctions[format] || makeFormatFunction(format); // NOSONAR

        return formatFunctions[format](m);
    }

    function expandFormat(format, locale) {
        let i = 5;

        function replaceLongDateFormatTokens(input) {
            return locale.longDateFormat(input) || input; // NOSONAR
        }

        localFormattingTokens.lastIndex = 0;
        while (i >= 0 && localFormattingTokens.test(format)) { // NOSONAR
            format = format.replace(localFormattingTokens, replaceLongDateFormatTokens); // NOSONAR
            localFormattingTokens.lastIndex = 0;
            i -= 1;
        }

        return format;
    }

    let match1 = /\d/;            //       0 - 9 // NOSONAR
    let match2 = /\d\d/;          //      00 - 99 // NOSONAR
    let match3 = /\d{3}/;         //     000 - 999 // NOSONAR
    let match4 = /\d{4}/;         //    0000 - 9999 // NOSONAR
    let match6 = /[+-]?\d{6}/;    // -999999 - 999999 // NOSONAR
    let match1to2 = /\d\d?/;         //       0 - 99 // NOSONAR
    let match3to4 = /\d\d\d\d?/;     //     999 - 9999 // NOSONAR
    let match5to6 = /\d\d\d\d\d\d?/; //   99999 - 999999 // NOSONAR
    let match1to3 = /\d{1,3}/;       //       0 - 999 // NOSONAR
    let match1to4 = /\d{1,4}/;       //       0 - 9999 // NOSONAR
    let match1to6 = /[+-]?\d{1,6}/;  // -999999 - 999999 // NOSONAR

    let matchUnsigned = /\d+/;           //       0 - inf // NOSONAR
    let matchSigned = /[+-]?\d+/;      //    -inf - inf // NOSONAR

    let matchOffset = /Z|[+-]\d\d:?\d\d/gi; // +00:00 -00:00 +0000 -0000 or Z // NOSONAR
    let matchShortOffset = /Z|[+-]\d\d(?::?\d\d)?/gi; // +00 -00 +00:00 -00:00 +0000 -0000 or Z // NOSONAR // NESTED TERNARY

    let matchTimestamp = /[+-]?\d+(\.\d{1,3})?/; // 123456789 123456789.123 // NOSONAR

    // any word (or two) characters or numbers including two/three word month in arabic.
    // includes scottish gaelic two word and hyphenated months
    let matchWord = /[0-9]{0,256}['a-z\u00A0-\u05FF\u0700-\uD7FF\uF900-\uFDCF\uFDF0-\uFF07\uFF10-\uFFEF]{1,256}|[\u0600-\u06FF\/]{1,256}(\s*?[\u0600-\u06FF]{1,256}){1,2}/i; // NOSONAR


    let regexes = {};

    function addRegexToken(token, regex, strictRegex) {
        regexes[token] = isFunction(regex) ? regex : function (isStrict, localeData) { // NOSONAR
            return (isStrict && strictRegex) ? strictRegex : regex; // NOSONAR
        };
    }

    function getParseRegexForToken(token, config) {
        if (!hasOwnProp(regexes, token)) {
            return new RegExp(unescapeFormat(token)); // NOSONAR
        }

        return regexes[token](config._strict, config._locale); // NOSONAR
    }

    // Code from http://stackoverflow.com/questions/3561493/is-there-a-regexp-escape-function-in-javascript
    function unescapeFormat(s) {
        return regexEscape(s.replace('\\', '').replace(/\\(\[)|\\(\])|\[([^\]\[]*)\]|\\(.)/g, function (matched, p1, p2, p3, p4) { // NOSONAR
            return p1 || p2 || p3 || p4; // NOSONAR // NESTED TERNARY
        }));
    }

    function regexEscape(s) {
        return s.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&'); // NOSONAR
    }

    let tokens = {};

    function addParseToken(token, callback) {
        let i, func = callback;
        if (typeof token === 'string') { // NOSONAR
            token = [token];
        }
        if (isNumber(callback)) {
            func = function (input, array) {
                array[callback] = toInt(input);
            };
        }
        for (i = 0; i < token.length; i++) { // NOSONAR
            tokens[token[i]] = func;
        }
    }

    function addWeekParseToken(token, callback) {
        addParseToken(token, function (input, array, config, token) {
            config._w = config._w || {};
            callback(input, config._w, config, token); // NOSONAR
        });
    }

    function addTimeToArrayFromToken(token, input, config) {
        if (input != null && hasOwnProp(tokens, token)) { // NOSONAR
            tokens[token](input, config._a, config, token); // NOSONAR
        }
    }

    let YEAR = 0;
    let MONTH = 1;
    let DATE = 2;
    let HOUR = 3;
    let MINUTE = 4;
    let SECOND = 5;
    let MILLISECOND = 6;
    let WEEK = 7;
    let WEEKDAY = 8;

    // FORMATTING

    addFormatToken('Y', 0, 0, function () {
        let y = this.year();
        return y <= 9999 ? '' + y : '+' + y; // NOSONAR
    });

    addFormatToken(0, ['YY', 2], 0, function () {
        return this.year() % 100;
    });

    addFormatToken(0, ['YYYY', 4], 0, 'year');
    addFormatToken(0, ['YYYYY', 5], 0, 'year');
    addFormatToken(0, ['YYYYYY', 6, true], 0, 'year');

    // ALIASES

    addUnitAlias('year', 'y');

    // PRIORITIES

    addUnitPriority('year', 1);

    // PARSING

    addRegexToken('Y', matchSigned);
    addRegexToken('YY', match1to2, match2);
    addRegexToken('YYYY', match1to4, match4);
    addRegexToken('YYYYY', match1to6, match6);
    addRegexToken('YYYYYY', match1to6, match6);

    addParseToken(['YYYYY', 'YYYYYY'], YEAR);
    addParseToken('YYYY', function (input, array) {
        array[YEAR] = input.length === 2 ? hooks.parseTwoDigitYear(input) : toInt(input); // NOSONAR
    });
    addParseToken('YY', function (input, array) {
        array[YEAR] = hooks.parseTwoDigitYear(input);
    });
    addParseToken('Y', function (input, array) {
        array[YEAR] = parseInt(input, 10); // NOSONAR
    });

    // HELPERS

    function daysInYear(year) {
        return isLeapYear(year) ? 366 : 365; // NOSONAR
    }

    function isLeapYear(year) {
        return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0; // NOSONAR
    }

    // HOOKS

    hooks.parseTwoDigitYear = function (input) {
        return toInt(input) + (toInt(input) > 68 ? 1900 : 2000); // NOSONAR
    };

    // MOMENTS

    let getSetYear = makeGetSet('FullYear', true);

    function getIsLeapYear() {
        return isLeapYear(this.year());
    }

    function makeGetSet(unit, keepTime) {
        return function (value) {
            if (value != null) { // NOSONAR
                set$1(this, unit, value);
                hooks.updateOffset(this, keepTime);
                return this;
            } else {
                return get(this, unit);
            }
        };
    }

    function get(mom, unit) {
        return mom.isValid() ?
            mom._d['get' + (mom._isUTC ? 'UTC' : '') + unit]() : NaN; // NOSONAR // NESTED TERNARY
    }

    function set$1(mom, unit, value) {
        if (mom.isValid() && !isNaN(value)) { // NOSONAR
            if (unit === 'FullYear' && isLeapYear(mom.year()) && mom.month() === 1 && mom.date() === 29) { // NOSONAR
                mom._d['set' + (mom._isUTC ? 'UTC' : '') + unit](value, mom.month(), daysInMonth(value, mom.month())); // NOSONAR
            }
            else {
                mom._d['set' + (mom._isUTC ? 'UTC' : '') + unit](value); // NOSONAR
            }
        }
    }

    // MOMENTS

    function stringGet(units) {
        units = normalizeUnits(units);
        if (isFunction(this[units])) { // NOSONAR
            return this[units]();
        }
        return this;
    }


    function stringSet(units, value) {
        if (typeof units === 'object') { // NOSONAR
            units = normalizeObjectUnits(units);
            let prioritized = getPrioritizedUnits(units);
            for (let i = 0; i < prioritized.length; i++) { // NOSONAR
                this[prioritized[i].unit](units[prioritized[i].unit]); // NOSONAR
            }
        } else {
            units = normalizeUnits(units);
            if (isFunction(this[units])) { // NOSONAR
                return this[units](value);
            }
        }
        return this;
    }

    function mod(n, x) {
        return ((n % x) + x) % x;
    }

    let indexOf;

    if (Array.prototype.indexOf) { // NOSONAR
        indexOf = Array.prototype.indexOf;
    } else {
        indexOf = function (o) {
            // I know
            let i;
            for (i = 0; i < this.length; ++i) { // NOSONAR
                if (this[i] === o) { // NOSONAR
                    return i;
                }
            }
            return -1;
        };
    }

    function daysInMonth(year, month) {
        if (isNaN(year) || isNaN(month)) { // NOSONAR
            return NaN;
        }
        let modMonth = mod(month, 12);
        year += (month - modMonth) / 12;
        return modMonth === 1 ? (isLeapYear(year) ? 29 : 28) : (31 - modMonth % 7 % 2); // NOSONAR // NESTED TERNARY
    }

    // FORMATTING

    addFormatToken('M', ['MM', 2], 'Mo', function () {
        return this.month() + 1;
    });

    addFormatToken('MMM', 0, 0, function (format) {
        return this.localeData().monthsShort(this, format);
    });

    addFormatToken('MMMM', 0, 0, function (format) {
        return this.localeData().months(this, format);
    });

    // ALIASES

    addUnitAlias('month', 'M');

    // PRIORITY

    addUnitPriority('month', 8);

    // PARSING

    addRegexToken('M', match1to2);
    addRegexToken('MM', match1to2, match2);
    addRegexToken('MMM', function (isStrict, locale) {
        return locale.monthsShortRegex(isStrict);
    });
    addRegexToken('MMMM', function (isStrict, locale) {
        return locale.monthsRegex(isStrict);
    });

    addParseToken(['M', 'MM'], function (input, array) {
        array[MONTH] = toInt(input) - 1;
    });

    addParseToken(['MMM', 'MMMM'], function (input, array, config, token) {
        let month = config._locale.monthsParse(input, token, config._strict); // NOSONAR
        // if we didn't find a month name, mark the date as invalid.
        if (month != null) { // NOSONAR
            array[MONTH] = month;
        } else {
            getParsingFlags(config).invalidMonth = input;
        }
    });

    // LOCALES

    let MONTHS_IN_FORMAT = /D[oD]?([[^\[\]]*\]|\s)+MMMM?/; // NOSONAR
    let defaultLocaleMonths = 'January_February_March_April_May_June_July_August_September_October_November_December'.split('_'); // NOSONAR
    function localeMonths(m, format) {
        if (!m) {
            return isArray(this._months) ? this._months : // NOSONAR
                this._months['standalone']; // NOSONAR // NESTED TERNARY
        }
        return isArray(this._months) ? this._months[m.month()] : // NOSONAR
            this._months[(this._months.isFormat || MONTHS_IN_FORMAT).test(format) ? 'format' : 'standalone'][m.month()]; // NOSONAR // NESTED TERNARY
    }

    let defaultLocaleMonthsShort = 'Jan_Feb_Mar_Apr_May_Jun_Jul_Aug_Sep_Oct_Nov_Dec'.split('_'); // NOSONAR
    function localeMonthsShort(m, format) {
        if (!m) {
            return isArray(this._monthsShort) ? this._monthsShort : // NOSONAR
                this._monthsShort['standalone']; // NOSONAR // NESTED TERNARY
        }
        return isArray(this._monthsShort) ? this._monthsShort[m.month()] : // NOSONAR
            this._monthsShort[MONTHS_IN_FORMAT.test(format) ? 'format' : 'standalone'][m.month()]; // NOSONAR // NESTED TERNARY
    }

    function handleStrictParse(monthName, format, strict) { // NOSONAR
        let i, ii, mom, llc = monthName.toLocaleLowerCase();
        if (!this._monthsParse) { // NOSONAR
            // this is not used
            this._monthsParse = [];
            this._longMonthsParse = [];
            this._shortMonthsParse = [];
            for (i = 0; i < 12; ++i) {
                mom = createUTC([2000, i]);
                this._shortMonthsParse[i] = this.monthsShort(mom, '').toLocaleLowerCase(); // NOSONAR
                this._longMonthsParse[i] = this.months(mom, '').toLocaleLowerCase(); // NOSONAR
            }
        }

        if (strict) {
            if (format === 'MMM') { // NOSONAR
                ii = indexOf.call(this._shortMonthsParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            } else {
                ii = indexOf.call(this._longMonthsParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            }
        } else {
            if (format === 'MMM') { // NOSONAR
                ii = indexOf.call(this._shortMonthsParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._longMonthsParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            } else {
                ii = indexOf.call(this._longMonthsParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._shortMonthsParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            }
        }
    }

    function localeMonthsParse(monthName, format, strict) { // NOSONAR
        let i, mom, regex;

        if (this._monthsParseExact) { // NOSONAR
            return handleStrictParse.call(this, monthName, format, strict);
        }

        if (!this._monthsParse) { // NOSONAR
            this._monthsParse = [];
            this._longMonthsParse = [];
            this._shortMonthsParse = [];
        }

        //   : add sorting
        // Sorting makes sure if one month (or abbr) is a prefix of another
        // see sorting in computeMonthsParse
        for (i = 0; i < 12; i++) {
            // make the regex if we don't have it already
            mom = createUTC([2000, i]);
            if (strict && !this._longMonthsParse[i]) { // NOSONAR
                this._longMonthsParse[i] = new RegExp('^' + this.months(mom, '').replace('.', '') + '$', 'i'); // NOSONAR
                this._shortMonthsParse[i] = new RegExp('^' + this.monthsShort(mom, '').replace('.', '') + '$', 'i'); // NOSONAR
            }
            if (!strict && !this._monthsParse[i]) { // NOSONAR
                regex = '^' + this.months(mom, '') + '|^' + this.monthsShort(mom, '');
                this._monthsParse[i] = new RegExp(regex.replace('.', ''), 'i'); // NOSONAR
            }
            // test the regex
            if (strict && format === 'MMMM' && this._longMonthsParse[i].test(monthName)) { // NOSONAR
                return i;
            } else if (strict && format === 'MMM' && this._shortMonthsParse[i].test(monthName)) { // NOSONAR
                return i;
            } else if (!strict && this._monthsParse[i].test(monthName)) { // NOSONAR
                return i;
            }
        }
    }

    // MOMENTS

    function setMonth(mom, value) {
        let dayOfMonth;

        if (!mom.isValid()) {
            // No op
            return mom;
        }

        if (typeof value === 'string') { // NOSONAR
            if (/^\d+$/.test(value)) { // NOSONAR
                value = toInt(value);
            } else {
                value = mom.localeData().monthsParse(value);
                //   : Another silent failure?
                if (!isNumber(value)) {
                    return mom;
                }
            }
        }

        dayOfMonth = Math.min(mom.date(), daysInMonth(mom.year(), value)); // NOSONAR
        mom._d['set' + (mom._isUTC ? 'UTC' : '') + 'Month'](value, dayOfMonth); // NOSONAR
        return mom;
    }

    function getSetMonth(value) {
        if (value != null) { // NOSONAR
            setMonth(this, value);
            hooks.updateOffset(this, true);
            return this;
        } else {
            return get(this, 'Month');
        }
    }

    function getDaysInMonth() {
        return daysInMonth(this.year(), this.month());
    }

    let defaultMonthsShortRegex = matchWord;
    function monthsShortRegex(isStrict) {
        if (this._monthsParseExact) { // NOSONAR
            if (!hasOwnProp(this, '_monthsRegex')) {
                computeMonthsParse.call(this);
            }
            if (isStrict) {
                return this._monthsShortStrictRegex;
            } else {
                return this._monthsShortRegex;
            }
        } else {
            if (!hasOwnProp(this, '_monthsShortRegex')) {
                this._monthsShortRegex = defaultMonthsShortRegex;
            }
            return this._monthsShortStrictRegex && isStrict ?
                this._monthsShortStrictRegex : this._monthsShortRegex; // NOSONAR // NESTED TERNARY
        }
    }

    let defaultMonthsRegex = matchWord;
    function monthsRegex(isStrict) {
        if (this._monthsParseExact) { // NOSONAR
            if (!hasOwnProp(this, '_monthsRegex')) {
                computeMonthsParse.call(this);
            }
            if (isStrict) {
                return this._monthsStrictRegex;
            } else {
                return this._monthsRegex;
            }
        } else {
            if (!hasOwnProp(this, '_monthsRegex')) {
                this._monthsRegex = defaultMonthsRegex;
            }
            return this._monthsStrictRegex && isStrict ?
                this._monthsStrictRegex : this._monthsRegex; // NOSONAR // NESTED TERNARY
        }
    }

    function computeMonthsParse() {
        function cmpLenRev(a, b) {
            return b.length - a.length;
        }

        let shortPieces = [], longPieces = [], mixedPieces = [],
            i, mom;
        for (i = 0; i < 12; i++) {
            // make the regex if we don't have it already
            mom = createUTC([2000, i]);
            shortPieces.push(this.monthsShort(mom, '')); // NOSONAR
            longPieces.push(this.months(mom, '')); // NOSONAR
            mixedPieces.push(this.months(mom, '')); // NOSONAR
            mixedPieces.push(this.monthsShort(mom, '')); // NOSONAR
        }
        // Sorting makes sure if one month (or abbr) is a prefix of another it
        // will match the longer piece.
        shortPieces.sort(cmpLenRev); // NOSONAR
        longPieces.sort(cmpLenRev); // NOSONAR
        mixedPieces.sort(cmpLenRev); // NOSONAR
        for (i = 0; i < 12; i++) {
            shortPieces[i] = regexEscape(shortPieces[i]);
            longPieces[i] = regexEscape(longPieces[i]);
        }
        for (i = 0; i < 24; i++) {
            mixedPieces[i] = regexEscape(mixedPieces[i]);
        }

        this._monthsRegex = new RegExp('^(' + mixedPieces.join('|') + ')', 'i'); // NOSONAR
        this._monthsShortRegex = this._monthsRegex;
        this._monthsStrictRegex = new RegExp('^(' + longPieces.join('|') + ')', 'i'); // NOSONAR
        this._monthsShortStrictRegex = new RegExp('^(' + shortPieces.join('|') + ')', 'i'); // NOSONAR
    }

    function createDate(y, m, d, h, M, s, ms) {
        // can't just apply() to create a date:
        // https://stackoverflow.com/q/181348
        let date = new Date(y, m, d, h, M, s, ms); // NOSONAR

        // the date constructor remaps years 0-99 to 1900-1999
        if (y < 100 && y >= 0 && isFinite(date.getFullYear())) { // NOSONAR
            date.setFullYear(y);
        }
        return date;
    }

    function createUTCDate(y) {
        let date = new Date(Date.UTC.apply(null, arguments)); // NOSONAR

        // the Date.UTC function remaps years 0-99 to 1900-1999
        if (y < 100 && y >= 0 && isFinite(date.getUTCFullYear())) { // NOSONAR
            date.setUTCFullYear(y);
        }
        return date;
    }

    // start-of-first-week - start-of-year
    function firstWeekOffset(year, dow, doy) {
        let // first-week day -- which january is always in the first week (4 for iso, 1 for other)
            fwd = 7 + dow - doy,
            // first-week day local weekday -- which local weekday is fwd
            fwdlw = (7 + createUTCDate(year, 0, fwd).getUTCDay() - dow) % 7;

        return -fwdlw + fwd - 1;
    }

    // https://en.wikipedia.org/wiki/ISO_week_date#Calculating_a_date_given_the_year.2C_week_number_and_weekday
    function dayOfYearFromWeeks(year, week, weekday, dow, doy) {
        let localWeekday = (7 + weekday - dow) % 7,
            weekOffset = firstWeekOffset(year, dow, doy),
            dayOfYear = 1 + 7 * (week - 1) + localWeekday + weekOffset,
            resYear, resDayOfYear;

        if (dayOfYear <= 0) {
            resYear = year - 1;
            resDayOfYear = daysInYear(resYear) + dayOfYear;
        } else if (dayOfYear > daysInYear(year)) {
            resYear = year + 1;
            resDayOfYear = dayOfYear - daysInYear(year);
        } else {
            resYear = year;
            resDayOfYear = dayOfYear;
        }

        return {
            year: resYear,
            dayOfYear: resDayOfYear
        };
    }

    function weekOfYear(mom, dow, doy) {
        let weekOffset = firstWeekOffset(mom.year(), dow, doy),
            week = Math.floor((mom.dayOfYear() - weekOffset - 1) / 7) + 1, // NOSONAR
            resWeek, resYear;

        if (week < 1) {
            resYear = mom.year() - 1;
            resWeek = week + weeksInYear(resYear, dow, doy);
        } else if (week > weeksInYear(mom.year(), dow, doy)) {
            resWeek = week - weeksInYear(mom.year(), dow, doy);
            resYear = mom.year() + 1;
        } else {
            resYear = mom.year();
            resWeek = week;
        }

        return {
            week: resWeek,
            year: resYear
        };
    }

    function weeksInYear(year, dow, doy) {
        let weekOffset = firstWeekOffset(year, dow, doy),
            weekOffsetNext = firstWeekOffset(year + 1, dow, doy);
        return (daysInYear(year) - weekOffset + weekOffsetNext) / 7;
    }

    // FORMATTING

    addFormatToken('w', ['ww', 2], 'wo', 'week');
    addFormatToken('W', ['WW', 2], 'Wo', 'isoWeek');

    // ALIASES

    addUnitAlias('week', 'w');
    addUnitAlias('isoWeek', 'W');

    // PRIORITIES

    addUnitPriority('week', 5);
    addUnitPriority('isoWeek', 5);

    // PARSING

    addRegexToken('w', match1to2);
    addRegexToken('ww', match1to2, match2);
    addRegexToken('W', match1to2);
    addRegexToken('WW', match1to2, match2);

    addWeekParseToken(['w', 'ww', 'W', 'WW'], function (input, week, config, token) {
        week[token.substr(0, 1)] = toInt(input); // NOSONAR
    });

    // HELPERS

    // LOCALES

    function localeWeek(mom) {
        return weekOfYear(mom, this._week.dow, this._week.doy).week; // NOSONAR
    }

    let defaultLocaleWeek = {
        dow: 0, // Sunday is the first day of the week.
        doy: 6  // The week that contains Jan 1st is the first week of the year.
    };

    function localeFirstDayOfWeek() {
        return this._week.dow;
    }

    function localeFirstDayOfYear() {
        return this._week.doy;
    }

    // MOMENTS

    function getSetWeek(input) {
        let week = this.localeData().week(this);
        return input == null ? week : this.add((input - week) * 7, 'd'); // NOSONAR
    }

    function getSetISOWeek(input) {
        let week = weekOfYear(this, 1, 4).week;
        return input == null ? week : this.add((input - week) * 7, 'd'); // NOSONAR
    }

    // FORMATTING

    addFormatToken('d', 0, 'do', 'day');

    addFormatToken('dd', 0, 0, function (format) {
        return this.localeData().weekdaysMin(this, format);
    });

    addFormatToken('ddd', 0, 0, function (format) {
        return this.localeData().weekdaysShort(this, format);
    });

    addFormatToken('dddd', 0, 0, function (format) {
        return this.localeData().weekdays(this, format);
    });

    addFormatToken('e', 0, 0, 'weekday');
    addFormatToken('E', 0, 0, 'isoWeekday');

    // ALIASES

    addUnitAlias('day', 'd');
    addUnitAlias('weekday', 'e');
    addUnitAlias('isoWeekday', 'E');

    // PRIORITY
    addUnitPriority('day', 11);
    addUnitPriority('weekday', 11);
    addUnitPriority('isoWeekday', 11);

    // PARSING

    addRegexToken('d', match1to2);
    addRegexToken('e', match1to2);
    addRegexToken('E', match1to2);
    addRegexToken('dd', function (isStrict, locale) {
        return locale.weekdaysMinRegex(isStrict);
    });
    addRegexToken('ddd', function (isStrict, locale) {
        return locale.weekdaysShortRegex(isStrict);
    });
    addRegexToken('dddd', function (isStrict, locale) {
        return locale.weekdaysRegex(isStrict);
    });

    addWeekParseToken(['dd', 'ddd', 'dddd'], function (input, week, config, token) {
        let weekday = config._locale.weekdaysParse(input, token, config._strict); // NOSONAR
        // if we didn't get a weekday name, mark the date as invalid
        if (weekday != null) { // NOSONAR
            week.d = weekday;
        } else {
            getParsingFlags(config).invalidWeekday = input;
        }
    });

    addWeekParseToken(['d', 'e', 'E'], function (input, week, config, token) {
        week[token] = toInt(input);
    });

    // HELPERS

    function parseWeekday(input, locale) {
        if (typeof input !== 'string') { // NOSONAR
            return input;
        }

        if (!isNaN(input)) {
            return parseInt(input, 10); // NOSONAR
        }

        input = locale.weekdaysParse(input);
        if (typeof input === 'number') { // NOSONAR
            return input;
        }

        return null;
    }

    function parseIsoWeekday(input, locale) {
        if (typeof input === 'string') { // NOSONAR
            return locale.weekdaysParse(input) % 7 || 7; // NOSONAR
        }
        return isNaN(input) ? null : input; // NOSONAR
    }

    // LOCALES

    let defaultLocaleWeekdays = 'Sunday_Monday_Tuesday_Wednesday_Thursday_Friday_Saturday'.split('_'); // NOSONAR
    function localeWeekdays(m, format) {
        if (!m) {
            return isArray(this._weekdays) ? this._weekdays : // NOSONAR
                this._weekdays['standalone']; // NOSONAR // NESTED TERNARY
        }
        return isArray(this._weekdays) ? this._weekdays[m.day()] : // NOSONAR
            this._weekdays[this._weekdays.isFormat.test(format) ? 'format' : 'standalone'][m.day()]; // NOSONAR // NESTED TERNARY
    }

    let defaultLocaleWeekdaysShort = 'Sun_Mon_Tue_Wed_Thu_Fri_Sat'.split('_'); // NOSONAR
    function localeWeekdaysShort(m) {
        return (m) ? this._weekdaysShort[m.day()] : this._weekdaysShort; // NOSONAR
    }

    let defaultLocaleWeekdaysMin = 'Su_Mo_Tu_We_Th_Fr_Sa'.split('_'); // NOSONAR
    function localeWeekdaysMin(m) {
        return (m) ? this._weekdaysMin[m.day()] : this._weekdaysMin; // NOSONAR
    }

    function handleStrictParse$1(weekdayName, format, strict) { // NOSONAR
        let i, ii, mom, llc = weekdayName.toLocaleLowerCase();
        if (!this._weekdaysParse) { // NOSONAR
            this._weekdaysParse = [];
            this._shortWeekdaysParse = [];
            this._minWeekdaysParse = [];

            for (i = 0; i < 7; ++i) {
                mom = createUTC([2000, 1]).day(i);
                this._minWeekdaysParse[i] = this.weekdaysMin(mom, '').toLocaleLowerCase(); // NOSONAR
                this._shortWeekdaysParse[i] = this.weekdaysShort(mom, '').toLocaleLowerCase(); // NOSONAR
                this._weekdaysParse[i] = this.weekdays(mom, '').toLocaleLowerCase(); // NOSONAR
            }
        }

        if (strict) {
            if (format === 'dddd') { // NOSONAR
                ii = indexOf.call(this._weekdaysParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            } else if (format === 'ddd') { // NOSONAR
                ii = indexOf.call(this._shortWeekdaysParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            } else {
                ii = indexOf.call(this._minWeekdaysParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            }
        } else {
            if (format === 'dddd') { // NOSONAR
                ii = indexOf.call(this._weekdaysParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._shortWeekdaysParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._minWeekdaysParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            } else if (format === 'ddd') { // NOSONAR
                ii = indexOf.call(this._shortWeekdaysParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._weekdaysParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._minWeekdaysParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            } else {
                ii = indexOf.call(this._minWeekdaysParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._weekdaysParse, llc); // NOSONAR
                if (ii !== -1) { // NOSONAR
                    return ii;
                }
                ii = indexOf.call(this._shortWeekdaysParse, llc); // NOSONAR
                return ii !== -1 ? ii : null; // NOSONAR
            }
        }
    }

    function localeWeekdaysParse(weekdayName, format, strict) { // NOSONAR
        let i, mom, regex;

        if (this._weekdaysParseExact) { // NOSONAR
            return handleStrictParse$1.call(this, weekdayName, format, strict);
        }

        if (!this._weekdaysParse) { // NOSONAR
            this._weekdaysParse = [];
            this._minWeekdaysParse = [];
            this._shortWeekdaysParse = [];
            this._fullWeekdaysParse = [];
        }

        for (i = 0; i < 7; i++) {
            // make the regex if we don't have it already

            mom = createUTC([2000, 1]).day(i);
            if (strict && !this._fullWeekdaysParse[i]) { // NOSONAR
                this._fullWeekdaysParse[i] = new RegExp('^' + this.weekdays(mom, '').replace('.', '.?') + '$', 'i'); // NOSONAR
                this._shortWeekdaysParse[i] = new RegExp('^' + this.weekdaysShort(mom, '').replace('.', '.?') + '$', 'i'); // NOSONAR
                this._minWeekdaysParse[i] = new RegExp('^' + this.weekdaysMin(mom, '').replace('.', '.?') + '$', 'i'); // NOSONAR
            }
            if (!this._weekdaysParse[i]) { // NOSONAR
                regex = '^' + this.weekdays(mom, '') + '|^' + this.weekdaysShort(mom, '') + '|^' + this.weekdaysMin(mom, ''); // NOSONAR
                this._weekdaysParse[i] = new RegExp(regex.replace('.', ''), 'i'); // NOSONAR
            }
            // test the regex
            if (strict && format === 'dddd' && this._fullWeekdaysParse[i].test(weekdayName)) { // NOSONAR
                return i;
            } else if (strict && format === 'ddd' && this._shortWeekdaysParse[i].test(weekdayName)) { // NOSONAR
                return i;
            } else if (strict && format === 'dd' && this._minWeekdaysParse[i].test(weekdayName)) { // NOSONAR
                return i;
            } else if (!strict && this._weekdaysParse[i].test(weekdayName)) { // NOSONAR
                return i;
            }
        }
    }

    // MOMENTS

    function getSetDayOfWeek(input) {
        if (!this.isValid()) {
            return input != null ? this : NaN; // NOSONAR
        }
        let day = this._isUTC ? this._d.getUTCDay() : this._d.getDay(); // NOSONAR
        if (input != null) { // NOSONAR
            input = parseWeekday(input, this.localeData());
            return this.add(input - day, 'd');
        } else {
            return day;
        }
    }

    function getSetLocaleDayOfWeek(input) {
        if (!this.isValid()) {
            return input != null ? this : NaN; // NOSONAR
        }
        let weekday = (this.day() + 7 - this.localeData()._week.dow) % 7; // NOSONAR
        return input == null ? weekday : this.add(input - weekday, 'd'); // NOSONAR
    }

    function getSetISODayOfWeek(input) {
        if (!this.isValid()) {
            return input != null ? this : NaN; // NOSONAR
        }

        // behaves the same as moment#day except
        // as a getter, returns 7 instead of 0 (1-7 range instead of 0-6)
        // as a setter, sunday should belong to the previous week.

        if (input != null) { // NOSONAR
            let weekday = parseIsoWeekday(input, this.localeData());
            return this.day(this.day() % 7 ? weekday : weekday - 7); // NOSONAR
        } else {
            return this.day() || 7; // NOSONAR
        }
    }

    let defaultWeekdaysRegex = matchWord;
    function weekdaysRegex(isStrict) {
        if (this._weekdaysParseExact) { // NOSONAR
            if (!hasOwnProp(this, '_weekdaysRegex')) {
                computeWeekdaysParse.call(this);
            }
            if (isStrict) {
                return this._weekdaysStrictRegex;
            } else {
                return this._weekdaysRegex;
            }
        } else {
            if (!hasOwnProp(this, '_weekdaysRegex')) {
                this._weekdaysRegex = defaultWeekdaysRegex;
            }
            return this._weekdaysStrictRegex && isStrict ?
                this._weekdaysStrictRegex : this._weekdaysRegex; // NOSONAR // NESTED TERNARY
        }
    }

    let defaultWeekdaysShortRegex = matchWord;
    function weekdaysShortRegex(isStrict) {
        if (this._weekdaysParseExact) { // NOSONAR
            if (!hasOwnProp(this, '_weekdaysRegex')) {
                computeWeekdaysParse.call(this);
            }
            if (isStrict) {
                return this._weekdaysShortStrictRegex;
            } else {
                return this._weekdaysShortRegex;
            }
        } else {
            if (!hasOwnProp(this, '_weekdaysShortRegex')) {
                this._weekdaysShortRegex = defaultWeekdaysShortRegex;
            }
            return this._weekdaysShortStrictRegex && isStrict ?
                this._weekdaysShortStrictRegex : this._weekdaysShortRegex; // NOSONAR // NESTED TERNARY
        }
    }

    let defaultWeekdaysMinRegex = matchWord;
    function weekdaysMinRegex(isStrict) {
        if (this._weekdaysParseExact) { // NOSONAR
            if (!hasOwnProp(this, '_weekdaysRegex')) {
                computeWeekdaysParse.call(this);
            }
            if (isStrict) {
                return this._weekdaysMinStrictRegex;
            } else {
                return this._weekdaysMinRegex;
            }
        } else {
            if (!hasOwnProp(this, '_weekdaysMinRegex')) {
                this._weekdaysMinRegex = defaultWeekdaysMinRegex;
            }
            return this._weekdaysMinStrictRegex && isStrict ?
                this._weekdaysMinStrictRegex : this._weekdaysMinRegex; // NOSONAR // NESTED TERNARY
        }
    }


    function computeWeekdaysParse() {
        function cmpLenRev(a, b) {
            return b.length - a.length;
        }

        let minPieces = [], shortPieces = [], longPieces = [], mixedPieces = [],
            i, mom, minp, shortp, longp;
        for (i = 0; i < 7; i++) {
            // make the regex if we don't have it already
            mom = createUTC([2000, 1]).day(i);
            minp = this.weekdaysMin(mom, '');
            shortp = this.weekdaysShort(mom, '');
            longp = this.weekdays(mom, '');
            minPieces.push(minp); // NOSONAR
            shortPieces.push(shortp); // NOSONAR
            longPieces.push(longp); // NOSONAR
            mixedPieces.push(minp); // NOSONAR
            mixedPieces.push(shortp); // NOSONAR
            mixedPieces.push(longp); // NOSONAR
        }
        // Sorting makes sure if one weekday (or abbr) is a prefix of another it
        // will match the longer piece.
        minPieces.sort(cmpLenRev); // NOSONAR
        shortPieces.sort(cmpLenRev); // NOSONAR
        longPieces.sort(cmpLenRev); // NOSONAR
        mixedPieces.sort(cmpLenRev); // NOSONAR
        for (i = 0; i < 7; i++) {
            shortPieces[i] = regexEscape(shortPieces[i]);
            longPieces[i] = regexEscape(longPieces[i]);
            mixedPieces[i] = regexEscape(mixedPieces[i]);
        }

        this._weekdaysRegex = new RegExp('^(' + mixedPieces.join('|') + ')', 'i'); // NOSONAR
        this._weekdaysShortRegex = this._weekdaysRegex;
        this._weekdaysMinRegex = this._weekdaysRegex;

        this._weekdaysStrictRegex = new RegExp('^(' + longPieces.join('|') + ')', 'i'); // NOSONAR
        this._weekdaysShortStrictRegex = new RegExp('^(' + shortPieces.join('|') + ')', 'i'); // NOSONAR
        this._weekdaysMinStrictRegex = new RegExp('^(' + minPieces.join('|') + ')', 'i'); // NOSONAR
    }

    // FORMATTING

    function hFormat() {
        return this.hours() % 12 || 12; // NOSONAR
    }

    function kFormat() {
        return this.hours() || 24; // NOSONAR
    }

    addFormatToken('H', ['HH', 2], 0, 'hour');
    addFormatToken('h', ['hh', 2], 0, hFormat);
    addFormatToken('k', ['kk', 2], 0, kFormat);

    addFormatToken('hmm', 0, 0, function () {
        return '' + hFormat.apply(this) + zeroFill(this.minutes(), 2);
    });

    addFormatToken('hmmss', 0, 0, function () {
        return '' + hFormat.apply(this) + zeroFill(this.minutes(), 2) +
            zeroFill(this.seconds(), 2);
    });

    addFormatToken('Hmm', 0, 0, function () {
        return '' + this.hours() + zeroFill(this.minutes(), 2);
    });

    addFormatToken('Hmmss', 0, 0, function () {
        return '' + this.hours() + zeroFill(this.minutes(), 2) +
            zeroFill(this.seconds(), 2);
    });

    function meridiem(token, lowercase) {
        addFormatToken(token, 0, 0, function () {
            return this.localeData().meridiem(this.hours(), this.minutes(), lowercase);
        });
    }

    meridiem('a', true);
    meridiem('A', false);

    // ALIASES

    addUnitAlias('hour', 'h');

    // PRIORITY
    addUnitPriority('hour', 13);

    // PARSING

    function matchMeridiem(isStrict, locale) {
        return locale._meridiemParse;
    }

    addRegexToken('a', matchMeridiem);
    addRegexToken('A', matchMeridiem);
    addRegexToken('H', match1to2);
    addRegexToken('h', match1to2);
    addRegexToken('k', match1to2);
    addRegexToken('HH', match1to2, match2);
    addRegexToken('hh', match1to2, match2);
    addRegexToken('kk', match1to2, match2);

    addRegexToken('hmm', match3to4);
    addRegexToken('hmmss', match5to6);
    addRegexToken('Hmm', match3to4);
    addRegexToken('Hmmss', match5to6);

    addParseToken(['H', 'HH'], HOUR);
    addParseToken(['k', 'kk'], function (input, array, config) {
        let kInput = toInt(input);
        array[HOUR] = kInput === 24 ? 0 : kInput; // NOSONAR
    });
    addParseToken(['a', 'A'], function (input, array, config) {
        config._isPm = config._locale.isPM(input); // NOSONAR
        config._meridiem = input;
    });
    addParseToken(['h', 'hh'], function (input, array, config) {
        array[HOUR] = toInt(input);
        getParsingFlags(config).bigHour = true;
    });
    addParseToken('hmm', function (input, array, config) {
        let pos = input.length - 2;
        array[HOUR] = toInt(input.substr(0, pos)); // NOSONAR
        array[MINUTE] = toInt(input.substr(pos)); // NOSONAR
        getParsingFlags(config).bigHour = true;
    });
    addParseToken('hmmss', function (input, array, config) {
        let pos1 = input.length - 4;
        let pos2 = input.length - 2;
        array[HOUR] = toInt(input.substr(0, pos1)); // NOSONAR
        array[MINUTE] = toInt(input.substr(pos1, 2)); // NOSONAR
        array[SECOND] = toInt(input.substr(pos2)); // NOSONAR
        getParsingFlags(config).bigHour = true;
    });
    addParseToken('Hmm', function (input, array, config) {
        let pos = input.length - 2;
        array[HOUR] = toInt(input.substr(0, pos)); // NOSONAR
        array[MINUTE] = toInt(input.substr(pos)); // NOSONAR
    });
    addParseToken('Hmmss', function (input, array, config) {
        let pos1 = input.length - 4;
        let pos2 = input.length - 2;
        array[HOUR] = toInt(input.substr(0, pos1)); // NOSONAR
        array[MINUTE] = toInt(input.substr(pos1, 2)); // NOSONAR
        array[SECOND] = toInt(input.substr(pos2)); // NOSONAR
    });

    // LOCALES

    function localeIsPM(input) {
        // IE8 Quirks Mode & IE7 Standards Mode do not allow accessing strings like arrays
        // Using charAt should be more compatible.
        return ((input + '').toLowerCase().charAt(0) === 'p'); // NOSONAR
    }

    let defaultLocaleMeridiemParse = /[ap]\.?m?\.?/i; // NOSONAR
    function localeMeridiem(hours, minutes, isLower) {
        if (hours > 11) {
            return isLower ? 'pm' : 'PM'; // NOSONAR
        } else {
            return isLower ? 'am' : 'AM'; // NOSONAR
        }
    }


    // MOMENTS

    // Setting the hour should keep the time, because the user explicitly
    // specified which hour he wants. So trying to maintain the same hour (in
    // a new timezone) makes sense. Adding/subtracting hours does not follow
    // this rule.
    let getSetHour = makeGetSet('Hours', true);

    // months
    // week
    // weekdays
    // meridiem
    let baseConfig = {
        calendar: defaultCalendar,
        longDateFormat: defaultLongDateFormat,
        invalidDate: defaultInvalidDate,
        ordinal: defaultOrdinal,
        dayOfMonthOrdinalParse: defaultDayOfMonthOrdinalParse,
        relativeTime: defaultRelativeTime,

        months: defaultLocaleMonths,
        monthsShort: defaultLocaleMonthsShort,

        week: defaultLocaleWeek,

        weekdays: defaultLocaleWeekdays,
        weekdaysMin: defaultLocaleWeekdaysMin,
        weekdaysShort: defaultLocaleWeekdaysShort,

        meridiemParse: defaultLocaleMeridiemParse
    };

    // internal storage for locale config files
    let locales = {};
    let localeFamilies = {};
    let globalLocale;

    function normalizeLocale(key) {
        return key ? key.toLowerCase().replace('_', '-') : key; // NOSONAR
    }

    // pick the locale from the array
    // try ['en-au', 'en-gb'] as 'en-au', 'en-gb', 'en', as in move through the list trying each
    // substring from most specific to least, but move to the next array item if it's a more specific variant than the current root // NOSONAR
    function chooseLocale(names) {
        let i = 0, j, next, locale, split;

        while (i < names.length) { // NOSONAR
            split = normalizeLocale(names[i]).split('-'); // NOSONAR
            j = split.length;
            next = normalizeLocale(names[i + 1]);
            next = next ? next.split('-') : null; // NOSONAR
            while (j > 0) {
                locale = loadLocale(split.slice(0, j).join('-')); // NOSONAR
                if (locale) {
                    return locale;
                }
                if (next && next.length >= j && compareArrays(split, next, true) >= j - 1) { // NOSONAR
                    //the next array item is better than a shallower substring of this one
                    break;
                }
                j--;
            }
            i++;
        }
        return null;
    }

    function loadLocale(name) {
        let oldLocale = null;
        //   : Find a better way to register and load all the locales in Node
        if (!locales[name] && (typeof module !== 'undefined') && // NOSONAR
            module && module.exports) {
            try {
                oldLocale = globalLocale._abbr;
                let aliasedRequire = require;
                aliasedRequire('./locale/' + name); // NOSONAR
                getSetGlobalLocale(oldLocale);
            } catch (e) { }
        }
        return locales[name];
    }

    // This function will load locale and then set the global locale.  If
    // no arguments are passed in, it will simply return the current global
    // locale key.
    function getSetGlobalLocale(key, values) {
        let data;
        if (key) {
            if (isUndefined(values)) {
                data = getLocale(key);
            }
            else {
                data = defineLocale(key, values);
            }

            if (data) {
                globalLocale = data;
            }
        }

        return globalLocale._abbr;
    }

    function defineLocale(name, config) {
        if (config !== null) { // NOSONAR
            let parentConfig = baseConfig;
            config.abbr = name;
            if (locales[name] != null) { // NOSONAR
                deprecateSimple('defineLocaleOverride',
                    'use moment.updateLocale(localeName, config) to change ' +
                    'an existing locale. moment.defineLocale(localeName, ' +
                    'config) should only be used for creating a new locale ' +
                    'See http://momentjs.com/guides/#/warnings/define-locale/ for more info.'); // NOSONAR
                parentConfig = locales[name]._config;
            } else if (config.parentLocale != null) { // NOSONAR
                if (locales[config.parentLocale] != null) { // NOSONAR
                    parentConfig = locales[config.parentLocale]._config;
                } else {
                    if (!localeFamilies[config.parentLocale]) {
                        localeFamilies[config.parentLocale] = [];
                    }
                    localeFamilies[config.parentLocale].push({
                        name: name,
                        config: config
                    });
                    return null;
                }
            }
            locales[name] = new Locale(mergeConfigs(parentConfig, config));

            if (localeFamilies[name]) {
                localeFamilies[name].forEach(function (x) { // NOSONAR
                    defineLocale(x.name, x.config);
                });
            }

            // backwards compat for now: also set the locale
            // make sure we set the locale AFTER all child locales have been
            // created, so we won't end up with the child locale set.
            getSetGlobalLocale(name);


            return locales[name];
        } else {
            // useful for testing
            delete locales[name];
            return null;
        }
    }

    function updateLocale(name, config) {
        if (config != null) { // NOSONAR
            let locale, tmpLocale, parentConfig = baseConfig;
            // MERGE
            tmpLocale = loadLocale(name);
            if (tmpLocale != null) { // NOSONAR
                parentConfig = tmpLocale._config;
            }
            config = mergeConfigs(parentConfig, config);
            locale = new Locale(config);
            locale.parentLocale = locales[name];
            locales[name] = locale;

            // backwards compat for now: also set the locale
            getSetGlobalLocale(name);
        } else {
            // pass null for config to unupdate, useful for tests
            if (locales[name] != null) { // NOSONAR
                if (locales[name].parentLocale != null) { // NOSONAR
                    locales[name] = locales[name].parentLocale;
                } else if (locales[name] != null) { // NOSONAR
                    delete locales[name];
                }
            }
        }
        return locales[name];
    }

    // returns locale data
    function getLocale(key) {
        let locale;

        if (key && key._locale && key._locale._abbr) { // NOSONAR
            key = key._locale._abbr;
        }

        if (!key) {
            return globalLocale;
        }

        if (!isArray(key)) {
            //short-circuit everything else
            locale = loadLocale(key);
            if (locale) {
                return locale;
            }
            key = [key];
        }

        return chooseLocale(key);
    }

    function listLocales() {
        return keys(locales);
    }

    function checkOverflow(m) { // NOSONAR
        let overflow;
        let a = m._a;

        if (a && getParsingFlags(m).overflow === -2) { // NOSONAR
            overflow =
                a[MONTH] < 0 || a[MONTH] > 11 ? MONTH : // NOSONAR // NESTED TERNARY
                    a[DATE] < 1 || a[DATE] > daysInMonth(a[YEAR], a[MONTH]) ? DATE : // NOSONAR // NESTED TERNARY
                        a[HOUR] < 0 || a[HOUR] > 24 || (a[HOUR] === 24 && (a[MINUTE] !== 0 || a[SECOND] !== 0 || a[MILLISECOND] !== 0)) ? HOUR : // NOSONAR // NESTED TERNARY
                            a[MINUTE] < 0 || a[MINUTE] > 59 ? MINUTE : // NOSONAR // NESTED TERNARY
                                a[SECOND] < 0 || a[SECOND] > 59 ? SECOND : // NOSONAR // NESTED TERNARY
                                    a[MILLISECOND] < 0 || a[MILLISECOND] > 999 ? MILLISECOND : // NOSONAR // NESTED TERNARY
                                        -1;

            if (getParsingFlags(m)._overflowDayOfYear && (overflow < YEAR || overflow > DATE)) { // NOSONAR
                overflow = DATE;
            }
            if (getParsingFlags(m)._overflowWeeks && overflow === -1) { // NOSONAR
                overflow = WEEK;
            }
            if (getParsingFlags(m)._overflowWeekday && overflow === -1) { // NOSONAR
                overflow = WEEKDAY;
            }

            getParsingFlags(m).overflow = overflow;
        }

        return m;
    }

    // Pick the first defined of two or three arguments.
    function defaults(a, b, c) {
        if (a != null) { // NOSONAR
            return a;
        }
        if (b != null) { // NOSONAR
            return b;
        }
        return c;
    }

    function currentDateArray(config) {
        // hooks is actually the exported moment object
        let nowValue = new Date(hooks.now()); // NOSONAR
        if (config._useUTC) { // NOSONAR
            return [nowValue.getUTCFullYear(), nowValue.getUTCMonth(), nowValue.getUTCDate()];
        }
        return [nowValue.getFullYear(), nowValue.getMonth(), nowValue.getDate()];
    }

    // convert an array to a date.
    // the array should mirror the parameters below
    // note: all values past the year are optional and will default to the lowest possible value.
    // [year, month, day , hour, minute, second, millisecond]
    function configFromArray(config) { // NOSONAR
        let i, date, input = [], currentDate, expectedWeekday, yearToUse;

        if (config._d) { // NOSONAR
            return;
        }

        currentDate = currentDateArray(config);

        //compute day of the year from weeks and weekdays
        if (config._w && config._a[DATE] == null && config._a[MONTH] == null) { // NOSONAR
            dayOfYearFromWeekInfo(config);
        }

        //if the day of the year is set, figure out what it is
        if (config._dayOfYear != null) { // NOSONAR
            yearToUse = defaults(config._a[YEAR], currentDate[YEAR]); // NOSONAR

            if (config._dayOfYear > daysInYear(yearToUse) || config._dayOfYear === 0) { // NOSONAR
                getParsingFlags(config)._overflowDayOfYear = true; // NOSONAR
            }

            date = createUTCDate(yearToUse, 0, config._dayOfYear); // NOSONAR
            config._a[MONTH] = date.getUTCMonth(); // NOSONAR
            config._a[DATE] = date.getUTCDate(); // NOSONAR
        }

        // Default to current date.
        // * if no year, month, day of month are given, default to today
        // * if day of month is given, default month and year
        // * if month is given, default only year
        // * if year is given, don't default anything
        for (i = 0; i < 3 && config._a[i] == null; ++i) { // NOSONAR
            config._a[i] = input[i] = currentDate[i];
        }

        // Zero out whatever was not defaulted, including time
        for (; i < 7; i++) {
            config._a[i] = input[i] = (config._a[i] == null) ? (i === 2 ? 1 : 0) : config._a[i]; // NOSONAR // NESTED TERNARY
        }

        // Check for 24:00:00.000
        if (config._a[HOUR] === 24 &&
            config._a[MINUTE] === 0 &&
            config._a[SECOND] === 0 &&
            config._a[MILLISECOND] === 0) {
            config._nextDay = true;
            config._a[HOUR] = 0;
        }

        config._d = (config._useUTC ? createUTCDate : createDate).apply(null, input); // NOSONAR
        expectedWeekday = config._useUTC ? config._d.getUTCDay() : config._d.getDay(); // NOSONAR

        // Apply timezone offset from input. The actual utcOffset can be changed
        // with parseZone.
        if (config._tzm != null) { // NOSONAR
            config._d.setUTCMinutes(config._d.getUTCMinutes() - config._tzm); // NOSONAR
        }

        if (config._nextDay) { // NOSONAR
            config._a[HOUR] = 24;
        }

        // check for mismatching day of week
        if (config._w && typeof config._w.d !== 'undefined' && config._w.d !== expectedWeekday) { // NOSONAR
            getParsingFlags(config).weekdayMismatch = true;
        }
    }

    function dayOfYearFromWeekInfo(config) { // NOSONAR
        let w, weekYear, week, weekday, dow, doy, temp, weekdayOverflow;

        w = config._w;
        if (w.GG != null || w.W != null || w.E != null) { // NOSONAR
            dow = 1;
            doy = 4;

            //   : We need to take the current isoWeekYear, but that depends on
            // how we interpret now (local, utc, fixed offset). So create
            // a now version of current config (take local/utc/offset flags, and
            // create now).
            weekYear = defaults(w.GG, config._a[YEAR], weekOfYear(createLocal(), 1, 4).year); // NOSONAR
            week = defaults(w.W, 1);
            weekday = defaults(w.E, 1);
            if (weekday < 1 || weekday > 7) { // NOSONAR
                weekdayOverflow = true;
            }
        } else {
            dow = config._locale._week.dow;
            doy = config._locale._week.doy;

            let curWeek = weekOfYear(createLocal(), dow, doy);

            weekYear = defaults(w.gg, config._a[YEAR], curWeek.year); // NOSONAR

            // Default to current week.
            week = defaults(w.w, curWeek.week);

            if (w.d != null) { // NOSONAR
                // weekday -- low day numbers are considered next week
                weekday = w.d;
                if (weekday < 0 || weekday > 6) { // NOSONAR
                    weekdayOverflow = true;
                }
            } else if (w.e != null) { // NOSONAR
                // local weekday -- counting starts from begining of week
                weekday = w.e + dow;
                if (w.e < 0 || w.e > 6) { // NOSONAR
                    weekdayOverflow = true;
                }
            } else {
                // default to begining of week
                weekday = dow;
            }
        }
        if (week < 1 || week > weeksInYear(weekYear, dow, doy)) { // NOSONAR
            getParsingFlags(config)._overflowWeeks = true; // NOSONAR
        } else if (weekdayOverflow != null) { // NOSONAR
            getParsingFlags(config)._overflowWeekday = true; // NOSONAR
        } else {
            temp = dayOfYearFromWeeks(weekYear, week, weekday, dow, doy);
            config._a[YEAR] = temp.year;
            config._dayOfYear = temp.dayOfYear;
        }
    }

    // iso 8601 regex
    // 0000-00-00 0000-W00 or 0000-W00-0 + T + 00 or 00:00 or 00:00:00 or 00:00:00.000 + +00:00 or +0000 or +00)
    let extendedIsoRegex = /^\s*((?:[+-]\d{6}|\d{4})-(?:\d\d-\d\d|W\d\d-\d|W\d\d|\d\d\d|\d\d))(?:(T| )(\d\d(?::\d\d(?::\d\d(?:[.,]\d+)?)?)?)([\+\-]\d\d(?::?\d\d)?|\s*Z)?)?$/; // NOSONAR
    let basicIsoRegex = /^\s*((?:[+-]\d{6}|\d{4})(?:\d\d\d\d|W\d\d\d|W\d\d|\d\d\d|\d\d))(?:(T| )(\d\d(?:\d\d(?:\d\d(?:[.,]\d+)?)?)?)([\+\-]\d\d(?::?\d\d)?|\s*Z)?)?$/; // NOSONAR

    let tzRegex = /Z|[+-]\d\d(?::?\d\d)?/; // NOSONAR // NESTED TERNARY

    let isoDates = [
        ['YYYYYY-MM-DD', /[+-]\d{6}-\d\d-\d\d/], // NOSONAR
        ['YYYY-MM-DD', /\d{4}-\d\d-\d\d/], // NOSONAR
        ['GGGG-[W]WW-E', /\d{4}-W\d\d-\d/], // NOSONAR
        ['GGGG-[W]WW', /\d{4}-W\d\d/, false], // NOSONAR
        ['YYYY-DDD', /\d{4}-\d{3}/], // NOSONAR
        ['YYYY-MM', /\d{4}-\d\d/, false], // NOSONAR
        ['YYYYYYMMDD', /[+-]\d{10}/], // NOSONAR
        ['YYYYMMDD', /\d{8}/], // NOSONAR
        // YYYYMM is NOT allowed by the standard
        ['GGGG[W]WWE', /\d{4}W\d{3}/], // NOSONAR
        ['GGGG[W]WW', /\d{4}W\d{2}/, false], // NOSONAR
        ['YYYYDDD', /\d{7}/] // NOSONAR
    ];

    // iso time formats and regexes
    let isoTimes = [
        ['HH:mm:ss.SSSS', /\d\d:\d\d:\d\d\.\d+/], // NOSONAR
        ['HH:mm:ss,SSSS', /\d\d:\d\d:\d\d,\d+/], // NOSONAR
        ['HH:mm:ss', /\d\d:\d\d:\d\d/], // NOSONAR
        ['HH:mm', /\d\d:\d\d/], // NOSONAR
        ['HHmmss.SSSS', /\d\d\d\d\d\d\.\d+/], // NOSONAR
        ['HHmmss,SSSS', /\d\d\d\d\d\d,\d+/], // NOSONAR
        ['HHmmss', /\d\d\d\d\d\d/], // NOSONAR
        ['HHmm', /\d\d\d\d/], // NOSONAR
        ['HH', /\d\d/] // NOSONAR
    ];

    let aspNetJsonRegex = /^\/?Date\((-?\d+)/i; // NOSONAR

    // date from iso format
    function configFromISO(config) { // NOSONAR
        let i, l,
            string = config._i,
            match = extendedIsoRegex.exec(string) || basicIsoRegex.exec(string), // NOSONAR
            allowTime, dateFormat, timeFormat, tzFormat;

        if (match) {
            getParsingFlags(config).iso = true;

            for (i = 0, l = isoDates.length; i < l; i++) { // NOSONAR
                if (isoDates[i][1].exec(match[1])) { // NOSONAR
                    dateFormat = isoDates[i][0];
                    allowTime = isoDates[i][2] !== false;
                    break;
                }
            }
            if (dateFormat == null) { // NOSONAR
                config._isValid = false;
                return;
            }
            if (match[3]) {
                for (i = 0, l = isoTimes.length; i < l; i++) { // NOSONAR
                    if (isoTimes[i][1].exec(match[3])) { // NOSONAR
                        // match[2] should be 'T' or space
                        timeFormat = (match[2] || ' ') + isoTimes[i][0]; // NOSONAR
                        break;
                    }
                }
                if (timeFormat == null) { // NOSONAR
                    config._isValid = false;
                    return;
                }
            }
            if (!allowTime && timeFormat != null) { // NOSONAR
                config._isValid = false;
                return;
            }
            if (match[4]) {
                if (tzRegex.exec(match[4])) { // NOSONAR
                    tzFormat = 'Z';
                } else {
                    config._isValid = false;
                    return;
                }
            }
            config._f = dateFormat + (timeFormat || '') + (tzFormat || ''); // NOSONAR
            configFromStringAndFormat(config);
        } else {
            config._isValid = false;
        }
    }

    // RFC 2822 regex: For details see https://tools.ietf.org/html/rfc2822#section-3.3
    let rfc2822 = /^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s)?(\d{1,2})\s(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s(\d{2,4})\s(\d\d):(\d\d)(?::(\d\d))?\s(?:(UT|GMT|[ECMP][SD]T)|([Zz])|([+-]\d{4}))$/; // NOSONAR // NESTED TERNARY

    function extractFromRFC2822Strings(yearStr, monthStr, dayStr, hourStr, minuteStr, secondStr) {
        let result = [
            untruncateYear(yearStr),
            defaultLocaleMonthsShort.indexOf(monthStr), // NOSONAR
            parseInt(dayStr, 10), // NOSONAR
            parseInt(hourStr, 10), // NOSONAR
            parseInt(minuteStr, 10) // NOSONAR
        ];

        if (secondStr) {
            result.push(parseInt(secondStr, 10)); // NOSONAR
        }

        return result;
    }

    function untruncateYear(yearStr) {
        let year = parseInt(yearStr, 10); // NOSONAR
        if (year <= 49) {
            return 2000 + year;
        } else if (year <= 999) {
            return 1900 + year;
        }
        return year;
    }

    function preprocessRFC2822(s) {
        // Remove comments and folding whitespace and replace multiple-spaces with a single space
        return s.replace(/\([^)]*\)|[\n\t]/g, ' ').replace(/(\s\s+)/g, ' ').trim(); // NOSONAR // NESTED TERNARY
    }

    function checkWeekday(weekdayStr, parsedInput, config) {
        if (weekdayStr) {
            //   : Replace the vanilla JS Date object with an indepentent day-of-week check.
            let weekdayProvided = defaultLocaleWeekdaysShort.indexOf(weekdayStr), // NOSONAR
                weekdayActual = new Date(parsedInput[0], parsedInput[1], parsedInput[2]).getDay(); // NOSONAR
            if (weekdayProvided !== weekdayActual) { // NOSONAR
                getParsingFlags(config).weekdayMismatch = true;
                config._isValid = false;
                return false;
            }
        }
        return true;
    }

    let obsOffsets = {
        UT: 0,
        GMT: 0,
        EDT: -4 * 60,
        EST: -5 * 60,
        CDT: -5 * 60,
        CST: -6 * 60,
        MDT: -6 * 60,
        MST: -7 * 60,
        PDT: -7 * 60,
        PST: -8 * 60
    };

    function calculateOffset(obsOffset, militaryOffset, numOffset) {
        if (obsOffset) {
            return obsOffsets[obsOffset];
        } else if (militaryOffset) {
            // the only allowed military tz is Z
            return 0;
        } else {
            let hm = parseInt(numOffset, 10); // NOSONAR
            let m = hm % 100, h = (hm - m) / 100;
            return h * 60 + m;
        }
    }

    // date and time from ref 2822 format
    function configFromRFC2822(config) {
        let match = rfc2822.exec(preprocessRFC2822(config._i)); // NOSONAR
        if (match) {
            let parsedArray = extractFromRFC2822Strings(match[4], match[3], match[2], match[5], match[6], match[7]);
            if (!checkWeekday(match[1], parsedArray, config)) {
                return;
            }

            config._a = parsedArray;
            config._tzm = calculateOffset(match[8], match[9], match[10]); // NOSONAR

            config._d = createUTCDate.apply(null, config._a); // NOSONAR
            config._d.setUTCMinutes(config._d.getUTCMinutes() - config._tzm); // NOSONAR

            getParsingFlags(config).rfc2822 = true;
        } else {
            config._isValid = false;
        }
    }

    // date from iso format or fallback
    function configFromString(config) {
        let matched = aspNetJsonRegex.exec(config._i); // NOSONAR

        if (matched !== null) { // NOSONAR
            config._d = new Date(+matched[1]); // NOSONAR
            return;
        }

        configFromISO(config);
        if (config._isValid === false) { // NOSONAR
            delete config._isValid;
        } else {
            return;
        }

        configFromRFC2822(config);
        if (config._isValid === false) { // NOSONAR
            delete config._isValid;
        } else {
            return;
        }

        // Final attempt, use Input Fallback
        hooks.createFromInputFallback(config);
    }

    hooks.createFromInputFallback = deprecate(
        'value provided is not in a recognized RFC2822 or ISO format. moment construction falls back to js Date(), ' +
        'which is not reliable across all browsers and versions. Non RFC2822/ISO date formats are ' +
        'discouraged and will be removed in an upcoming major release. Please refer to ' +
        'http://momentjs.com/guides/#/warnings/js-date/ for more info.', // NOSONAR
        function (config) {
            config._d = new Date(config._i + (config._useUTC ? ' UTC' : '')); // NOSONAR
        }
    );

    // constant that refers to the ISO standard
    hooks.ISO_8601 = function () { };

    // constant that refers to the RFC 2822 form
    hooks.RFC_2822 = function () { };

    // date from string and format string
    function configFromStringAndFormat(config) { // NOSONAR
        //   : Move this to another part of the creation flow to prevent circular deps
        if (config._f === hooks.ISO_8601) { // NOSONAR
            configFromISO(config);
            return;
        }
        if (config._f === hooks.RFC_2822) { // NOSONAR
            configFromRFC2822(config);
            return;
        }
        config._a = [];
        getParsingFlags(config).empty = true;

        // This array is used to make a Date, either with `new Date` or `Date.UTC`
        let string = '' + config._i,
            i, parsedInput, tokens, token, skipped,
            stringLength = string.length,
            totalParsedInputLength = 0;

        tokens = expandFormat(config._f, config._locale).match(formattingTokens) || []; // NOSONAR

        for (i = 0; i < tokens.length; i++) { // NOSONAR
            token = tokens[i];
            parsedInput = (string.match(getParseRegexForToken(token, config)) || [])[0]; // NOSONAR

            if (parsedInput) {
                skipped = string.substr(0, string.indexOf(parsedInput)); // NOSONAR
                if (skipped.length > 0) { // NOSONAR
                    getParsingFlags(config).unusedInput.push(skipped); // NOSONAR
                }
                string = string.slice(string.indexOf(parsedInput) + parsedInput.length); // NOSONAR
                totalParsedInputLength += parsedInput.length;
            }
            // don't parse if it's not a known token
            if (formatTokenFunctions[token]) {
                if (parsedInput) {
                    getParsingFlags(config).empty = false;
                }
                else {
                    getParsingFlags(config).unusedTokens.push(token); // NOSONAR
                }
                addTimeToArrayFromToken(token, parsedInput, config);
            }
            else if (config._strict && !parsedInput) { // NOSONAR
                getParsingFlags(config).unusedTokens.push(token); // NOSONAR
            }
        }

        // add remaining unparsed input length to the string
        getParsingFlags(config).charsLeftOver = stringLength - totalParsedInputLength;
        if (string.length > 0) { // NOSONAR
            getParsingFlags(config).unusedInput.push(string); // NOSONAR
        }

        // clear _12h flag if hour is <= 12
        if (config._a[HOUR] <= 12 &&
            getParsingFlags(config).bigHour === true && // NOSONAR
            config._a[HOUR] > 0) {
            getParsingFlags(config).bigHour = undefined;
        }

        getParsingFlags(config).parsedDateParts = config._a.slice(0); // NOSONAR
        getParsingFlags(config).meridiem = config._meridiem; // NOSONAR
        // handle meridiem
        config._a[HOUR] = meridiemFixWrap(config._locale, config._a[HOUR], config._meridiem); // NOSONAR

        configFromArray(config);
        checkOverflow(config);
    }


    function meridiemFixWrap(locale, hour, meridiem) {
        let isPm;

        if (meridiem == null) { // NOSONAR
            // nothing to do
            return hour;
        }
        if (locale.meridiemHour != null) { // NOSONAR
            return locale.meridiemHour(hour, meridiem);
        } else if (locale.isPM != null) { // NOSONAR
            // Fallback
            isPm = locale.isPM(meridiem);
            if (isPm && hour < 12) { // NOSONAR
                hour += 12;
            }
            if (!isPm && hour === 12) { // NOSONAR
                hour = 0;
            }
            return hour;
        } else {
            // this is not supposed to happen
            return hour;
        }
    }

    // date from string and array of format strings
    function configFromStringAndArray(config) {
        let tempConfig,
            bestMoment,

            scoreToBeat,
            i,
            currentScore;

        if (config._f.length === 0) { // NOSONAR
            getParsingFlags(config).invalidFormat = true;
            config._d = new Date(NaN); // NOSONAR
            return;
        }

        for (i = 0; i < config._f.length; i++) { // NOSONAR
            currentScore = 0;
            tempConfig = copyConfig({}, config);
            if (config._useUTC != null) { // NOSONAR
                tempConfig._useUTC = config._useUTC;
            }
            tempConfig._f = config._f[i];
            configFromStringAndFormat(tempConfig);

            if (!isValid(tempConfig)) {
                continue;
            }

            // if there is any input that was not parsed add a penalty for that format
            currentScore += getParsingFlags(tempConfig).charsLeftOver;

            //or tokens
            currentScore += getParsingFlags(tempConfig).unusedTokens.length * 10; // NOSONAR

            getParsingFlags(tempConfig).score = currentScore;

            if (scoreToBeat == null || currentScore < scoreToBeat) { // NOSONAR
                scoreToBeat = currentScore;
                bestMoment = tempConfig;
            }
        }

        extend(config, bestMoment || tempConfig); // NOSONAR
    }

    function configFromObject(config) {
        if (config._d) { // NOSONAR
            return;
        }

        let i = normalizeObjectUnits(config._i); // NOSONAR
        config._a = map([i.year, i.month, i.day || i.date, i.hour, i.minute, i.second, i.millisecond], function (obj) { // NOSONAR
            return obj && parseInt(obj, 10); // NOSONAR
        });

        configFromArray(config);
    }

    function createFromConfig(config) {
        let res = new Moment(checkOverflow(prepareConfig(config)));
        if (res._nextDay) { // NOSONAR
            // Adding is smart enough around DST
            res.add(1, 'd');
            res._nextDay = undefined;
        }

        return res;
    }

    function prepareConfig(config) {
        let input = config._i,
            format = config._f;

        config._locale = config._locale || getLocale(config._l); // NOSONAR

        if (input === null || (format === undefined && input === '')) { // NOSONAR
            return createInvalid({ nullInput: true });
        }

        if (typeof input === 'string') { // NOSONAR
            config._i = input = config._locale.preparse(input); // NOSONAR
        }

        if (isMoment(input)) {
            return new Moment(checkOverflow(input));
        } else if (isDate(input)) {
            config._d = input;
        } else if (isArray(format)) {
            configFromStringAndArray(config);
        } else if (format) {
            configFromStringAndFormat(config);
        } else {
            configFromInput(config);
        }

        if (!isValid(config)) {
            config._d = null;
        }

        return config;
    }

    function configFromInput(config) {
        let input = config._i;
        if (isUndefined(input)) {
            config._d = new Date(hooks.now()); // NOSONAR
        } else if (isDate(input)) {
            config._d = new Date(input.valueOf()); // NOSONAR
        } else if (typeof input === 'string') { // NOSONAR
            configFromString(config);
        } else if (isArray(input)) {
            config._a = map(input.slice(0), function (obj) { // NOSONAR
                return parseInt(obj, 10); // NOSONAR
            });
            configFromArray(config);
        } else if (isObject(input)) {
            configFromObject(config);
        } else if (isNumber(input)) {
            // from milliseconds
            config._d = new Date(input); // NOSONAR
        } else {
            hooks.createFromInputFallback(config);
        }
    }

    function createLocalOrUTC(input, format, locale, strict, isUTC) {
        let c = {};

        if (locale === true || locale === false) { // NOSONAR
            strict = locale;
            locale = undefined;
        }

        if ((isObject(input) && isObjectEmpty(input)) || // NOSONAR
            (isArray(input) && input.length === 0)) { // NOSONAR
            input = undefined;
        }
        // object construction must be done this way.
        // https://github.com/moment/moment/issues/1423
        c._isAMomentObject = true;
        c._useUTC = c._isUTC = isUTC;
        c._l = locale;
        c._i = input;
        c._f = format;
        c._strict = strict;

        return createFromConfig(c);
    }

    function createLocal(input, format, locale, strict) {
        return createLocalOrUTC(input, format, locale, strict, false);
    }

    let prototypeMin = deprecate(
        'moment().min is deprecated, use moment.max instead. http://momentjs.com/guides/#/warnings/min-max/', // NOSONAR
        function () {
            let other = createLocal.apply(null, arguments); // NOSONAR
            if (this.isValid() && other.isValid()) { // NOSONAR
                return other < this ? this : other; // NOSONAR
            } else {
                return createInvalid();
            }
        }
    );

    let prototypeMax = deprecate(
        'moment().max is deprecated, use moment.min instead. http://momentjs.com/guides/#/warnings/min-max/', // NOSONAR
        function () {
            let other = createLocal.apply(null, arguments); // NOSONAR
            if (this.isValid() && other.isValid()) { // NOSONAR
                return other > this ? this : other; // NOSONAR
            } else {
                return createInvalid();
            }
        }
    );

    // Pick a moment m from moments so that m[fn](other) is true for all
    // other. This relies on the function fn to be transitive.
    //
    // moments should either be an array of moment objects or an array, whose
    // first element is an array of moment objects.
    function pickBy(fn, moments) {
        let res, i;
        if (moments.length === 1 && isArray(moments[0])) { // NOSONAR
            moments = moments[0];
        }
        if (!moments.length) { // NOSONAR
            return createLocal();
        }
        res = moments[0];
        for (i = 1; i < moments.length; ++i) { // NOSONAR
            if (!moments[i].isValid() || moments[i][fn](res)) { // NOSONAR
                res = moments[i];
            }
        }
        return res;
    }

    //   : Use [].sort instead?
    function min() {
        let args = [].slice.call(arguments, 0); // NOSONAR

        return pickBy('isBefore', args);
    }

    function max() {
        let args = [].slice.call(arguments, 0); // NOSONAR

        return pickBy('isAfter', args);
    }

    let now = function () {
        return Date.now ? Date.now() : +(new Date()); // NOSONAR
    };

    let ordering = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second', 'millisecond'];

    function isDurationValid(m) {
        for (let key in m) { // NOSONAR
            if (!(indexOf.call(ordering, key) !== -1 && (m[key] == null || !isNaN(m[key])))) { // NOSONAR
                return false;
            }
        }

        let unitHasDecimal = false;
        for (let i = 0; i < ordering.length; ++i) { // NOSONAR
            if (m[ordering[i]]) { // NOSONAR
                if (unitHasDecimal) { // NOSONAR
                    return false; // only allow non-integers for smallest unit
                }
                if (parseFloat(m[ordering[i]]) !== toInt(m[ordering[i]])) { // NOSONAR
                    unitHasDecimal = true; // NOSONAR
                }
            }
        }

        return true;
    }

    function isValid$1() {
        return this._isValid;
    }

    function createInvalid$1() {
        return createDuration(NaN);
    }

    function Duration(duration) {
        let normalizedInput = normalizeObjectUnits(duration),
            years = normalizedInput.year || 0,
            quarters = normalizedInput.quarter || 0,
            months = normalizedInput.month || 0,
            weeks = normalizedInput.week || 0,
            days = normalizedInput.day || 0,
            hours = normalizedInput.hour || 0,
            minutes = normalizedInput.minute || 0,
            seconds = normalizedInput.second || 0,
            milliseconds = normalizedInput.millisecond || 0;

        this._isValid = isDurationValid(normalizedInput); // NOSONAR

        // representation for dateAddRemove
        this._milliseconds = +milliseconds +
            seconds * 1e3 + // 1000
            minutes * 6e4 + // 1000 * 60
            hours * 1000 * 60 * 60; //using 1000 * 60 * 60 instead of 36e5 to avoid floating point rounding errors https://github.com/moment/moment/issues/2978 // NOSONAR
        // Because of dateAddRemove treats 24 hours as different from a
        // day when working around DST, we need to store them separately
        this._days = +days +
            weeks * 7;
        // It is impossible to translate months into days without knowing
        // which months you are are talking about, so we have to store
        // it separately.
        this._months = +months +
            quarters * 3 +
            years * 12;

        this._data = {};

        this._locale = getLocale(); // NOSONAR

        this._bubble(); // NOSONAR
    }

    function isDuration(obj) {
        return obj instanceof Duration;
    }

    function absRound(number) {
        if (number < 0) {
            return Math.round(-1 * number) * -1; // NOSONAR
        } else {
            return Math.round(number); // NOSONAR
        }
    }

    // FORMATTING

    function offset(token, separator) {
        addFormatToken(token, 0, 0, function () {
            let offset = this.utcOffset();
            let sign = '+';
            if (offset < 0) {
                offset = -offset;
                sign = '-';
            }
            return sign + zeroFill(~~(offset / 60), 2) + separator + zeroFill(~~(offset) % 60, 2);
        });
    }

    offset('Z', ':');
    offset('ZZ', '');

    // PARSING

    addRegexToken('Z', matchShortOffset);
    addRegexToken('ZZ', matchShortOffset);
    addParseToken(['Z', 'ZZ'], function (input, array, config) {
        config._useUTC = true;
        config._tzm = offsetFromString(matchShortOffset, input); // NOSONAR
    });

    // HELPERS

    // timezone chunker
    // '+10:00' > ['10',  '00']
    // '-1530'  > ['-15', '30']
    let chunkOffset = /([+-]|\d\d)/gi; // NOSONAR

    function offsetFromString(matcher, string) {
        let matches = (string || '').match(matcher); // NOSONAR

        if (matches === null) { // NOSONAR
            return null;
        }

        let chunk = matches[matches.length - 1] || [];
        let parts = (chunk + '').match(chunkOffset) || ['-', 0, 0]; // NOSONAR
        let minutes = +(parts[1] * 60) + toInt(parts[2]);

        return minutes === 0 ?
            0 :
            parts[0] === '+' ? minutes : -minutes; // NOSONAR // NESTED TERNARY
    }

    // Return a moment from input, that is local/utc/zone equivalent to model.
    function cloneWithOffset(input, model) {
        let res, diff;
        if (model._isUTC) { // NOSONAR
            res = model.clone();
            diff = (isMoment(input) || isDate(input) ? input.valueOf() : createLocal(input).valueOf()) - res.valueOf(); // NOSONAR
            // Use low-level api, because this fn is low-level api.
            res._d.setTime(res._d.valueOf() + diff); // NOSONAR
            hooks.updateOffset(res, false);
            return res;
        } else {
            return createLocal(input).local();
        }
    }

    function getDateOffset(m) {
        // On Firefox.24 Date#getTimezoneOffset returns a floating point.
        // https://github.com/moment/moment/pull/1871
        return -Math.round(m._d.getTimezoneOffset() / 15) * 15; // NOSONAR
    }

    // HOOKS

    // This function will be called whenever a moment is mutated.
    // It is intended to keep the offset in sync with the timezone.
    hooks.updateOffset = function () { };

    // MOMENTS

    // keepLocalTime = true means only change the timezone, without
    // affecting the local hour. So 5:31:26 +0300 --[utcOffset(2, true)]-->
    // 5:31:26 +0200 It is possible that 5:31:26 doesn't exist with offset
    // +0200, so we adjust the time as needed, to be valid.
    //
    // Keeping the time actually adds/subtracts (one hour)
    // from the actual represented time. That is why we call updateOffset
    // a second time. In case it wants us to change the offset again
    // _changeInProgress == true case, then we have to adjust, because
    // there is no such time in the given timezone.
    function getSetOffset(input, keepLocalTime, keepMinutes) { // NOSONAR
        let offset = this._offset || 0,
            localAdjust;
        if (!this.isValid()) {
            return input != null ? this : NaN; // NOSONAR
        }
        if (input != null) { // NOSONAR
            if (typeof input === 'string') { // NOSONAR
                input = offsetFromString(matchShortOffset, input);
                if (input === null) { // NOSONAR
                    return this;
                }
            } else if (Math.abs(input) < 16 && !keepMinutes) { // NOSONAR
                input = input * 60;
            }
            if (!this._isUTC && keepLocalTime) { // NOSONAR
                localAdjust = getDateOffset(this);
            }
            this._offset = input;
            this._isUTC = true;
            if (localAdjust != null) { // NOSONAR
                this.add(localAdjust, 'm');
            }
            if (offset !== input) { // NOSONAR
                if (!keepLocalTime || this._changeInProgress) { // NOSONAR
                    addSubtract(this, createDuration(input - offset, 'm'), 1, false);
                } else if (!this._changeInProgress) { // NOSONAR
                    this._changeInProgress = true;
                    hooks.updateOffset(this, true);
                    this._changeInProgress = null;
                }
            }
            return this;
        } else {
            return this._isUTC ? offset : getDateOffset(this); // NOSONAR
        }
    }

    function getSetZone(input, keepLocalTime) {
        if (input != null) { // NOSONAR
            if (typeof input !== 'string') { // NOSONAR
                input = -input;
            }

            this.utcOffset(input, keepLocalTime);

            return this;
        } else {
            return -this.utcOffset();
        }
    }

    function setOffsetToUTC(keepLocalTime) {
        return this.utcOffset(0, keepLocalTime);
    }

    function setOffsetToLocal(keepLocalTime) {
        if (this._isUTC) { // NOSONAR
            this.utcOffset(0, keepLocalTime);
            this._isUTC = false;

            if (keepLocalTime) {
                this.subtract(getDateOffset(this), 'm');
            }
        }
        return this;
    }

    function setOffsetToParsedOffset() {
        if (this._tzm != null) { // NOSONAR
            this.utcOffset(this._tzm, false, true); // NOSONAR
        } else if (typeof this._i === 'string') { // NOSONAR
            let tZone = offsetFromString(matchOffset, this._i); // NOSONAR
            if (tZone != null) { // NOSONAR
                this.utcOffset(tZone);
            }
            else {
                this.utcOffset(0, true);
            }
        }
        return this;
    }

    function hasAlignedHourOffset(input) {
        if (!this.isValid()) {
            return false;
        }
        input = input ? createLocal(input).utcOffset() : 0;

        return (this.utcOffset() - input) % 60 === 0; // NOSONAR
    }

    function isDaylightSavingTime() {
        return (
            this.utcOffset() > this.clone().month(0).utcOffset() ||
            this.utcOffset() > this.clone().month(5).utcOffset()
        );
    }

    function isDaylightSavingTimeShifted() {
        if (!isUndefined(this._isDSTShifted)) { // NOSONAR
            return this._isDSTShifted;
        }

        let c = {};

        copyConfig(c, this);
        c = prepareConfig(c);

        if (c._a) { // NOSONAR
            let other = c._isUTC ? createUTC(c._a) : createLocal(c._a); // NOSONAR
            this._isDSTShifted = this.isValid() && // NOSONAR
                compareArrays(c._a, other.toArray()) > 0; // NOSONAR
        } else {
            this._isDSTShifted = false;
        }

        return this._isDSTShifted;
    }

    function isLocal() {
        return this.isValid() ? !this._isUTC : false; // NOSONAR
    }

    function isUtcOffset() {
        return this.isValid() ? this._isUTC : false; // NOSONAR
    }

    function isUtc() {
        return this.isValid() ? this._isUTC && this._offset === 0 : false; // NOSONAR

    }

    // ASP.NET json date format regex
    let aspNetRegex = /^(-|\+)?(?:(\d*)[. ])?(\d+):(\d+)(?::(\d+)(\.\d*)?)?$/; // NOSONAR // NESTED TERNARY

    // from http://docs.closure-library.googlecode.com/git/closure_goog_date_date.js.source.html
    // somewhat more in line with 4.4.3.2 2004 spec, but allows decimal anywhere
    // and further modified to allow for strings containing both week and day
    let isoRegex = /^(-|\+)?P(?:([-+]?[0-9,.]*)Y)?(?:([-+]?[0-9,.]*)M)?(?:([-+]?[0-9,.]*)W)?(?:([-+]?[0-9,.]*)D)?(?:T(?:([-+]?[0-9,.]*)H)?(?:([-+]?[0-9,.]*)M)?(?:([-+]?[0-9,.]*)S)?)?$/; // NOSONAR // NESTED TERNARY

    function createDuration(input, key) { // NOSONAR
        let duration = input,
            // matching against regexp is expensive, do it on demand
            match = null,
            sign,
            ret,
            diffRes;

        if (isDuration(input)) {
            duration = {
                ms: input._milliseconds,
                d: input._days,
                M: input._months
            };
        } else if (isNumber(input)) {
            duration = {};
            if (key) {
                duration[key] = input;
            } else {
                duration.milliseconds = input;
            }
        } else if (!!(match = aspNetRegex.exec(input))) { // NOSONAR
            sign = (match[1] === '-') ? -1 : 1; // NOSONAR
            duration = {
                y: 0,
                d: toInt(match[DATE]) * sign,
                h: toInt(match[HOUR]) * sign,
                m: toInt(match[MINUTE]) * sign,
                s: toInt(match[SECOND]) * sign,
                ms: toInt(absRound(match[MILLISECOND] * 1000)) * sign // the millisecond decimal point is included in the match // NOSONAR
            };
        } else if (!!(match = isoRegex.exec(input))) { // NOSONAR
            sign = (match[1] === '-') ? -1 : (match[1] === '+') ? 1 : 1; // NOSONAR // NESTED TERNARY
            duration = {
                y: parseIso(match[2], sign),
                M: parseIso(match[3], sign),
                w: parseIso(match[4], sign),
                d: parseIso(match[5], sign),
                h: parseIso(match[6], sign),
                m: parseIso(match[7], sign),
                s: parseIso(match[8], sign)
            };
        } else if (duration == null) {// checks for null or undefined // NOSONAR
            duration = {};
        } else if (typeof duration === 'object' && ('from' in duration || 'to' in duration)) { // NOSONAR
            diffRes = momentsDifference(createLocal(duration.from), createLocal(duration.to));

            duration = {};
            duration.ms = diffRes.milliseconds;
            duration.M = diffRes.months;
        }

        ret = new Duration(duration);

        if (isDuration(input) && hasOwnProp(input, '_locale')) { // NOSONAR
            ret._locale = input._locale;
        }

        return ret;
    }

    createDuration.fn = Duration.prototype;
    createDuration.invalid = createInvalid$1;

    function parseIso(inp, sign) {
        // We'd normally use ~~inp for this, but unfortunately it also
        // converts floats to ints.
        // inp may be undefined, so careful calling replace on it.
        let res = inp && parseFloat(inp.replace(',', '.')); // NOSONAR
        // apply sign while we're at it
        return (isNaN(res) ? 0 : res) * sign; // NOSONAR
    }

    function positiveMomentsDifference(base, other) {
        let res = { milliseconds: 0, months: 0 };

        res.months = other.month() - base.month() +
            (other.year() - base.year()) * 12;
        if (base.clone().add(res.months, 'M').isAfter(other)) {
            --res.months;
        }

        res.milliseconds = +other - +(base.clone().add(res.months, 'M'));

        return res;
    }

    function momentsDifference(base, other) {
        let res;
        if (!(base.isValid() && other.isValid())) { // NOSONAR
            return { milliseconds: 0, months: 0 };
        }

        other = cloneWithOffset(other, base);
        if (base.isBefore(other)) {
            res = positiveMomentsDifference(base, other);
        } else {
            res = positiveMomentsDifference(other, base);
            res.milliseconds = -res.milliseconds;
            res.months = -res.months;
        }

        return res;
    }

    //   : remove 'name' arg after deprecation is removed
    function createAdder(direction, name) {
        return function (val, period) {
            let dur, tmp;
            //invert the arguments, but complain about it
            if (period !== null && !isNaN(+period)) { // NOSONAR
                deprecateSimple(name, 'moment().' + name + '(period, number) is deprecated. Please use moment().' + name + '(number, period). ' + // NOSONAR
                    'See http://momentjs.com/guides/#/warnings/add-inverted-param/ for more info.'); // NOSONAR
                tmp = val; val = period; period = tmp;
            }

            val = typeof val === 'string' ? +val : val; // NOSONAR
            dur = createDuration(val, period);
            addSubtract(this, dur, direction);
            return this;
        };
    }

    function addSubtract(mom, duration, isAdding, updateOffset) {
        let milliseconds = duration._milliseconds,
            days = absRound(duration._days), // NOSONAR
            months = absRound(duration._months); // NOSONAR

        if (!mom.isValid()) {
            // No op
            return;
        }

        updateOffset = updateOffset == null ? true : updateOffset; // NOSONAR

        if (months) {
            setMonth(mom, get(mom, 'Month') + months * isAdding);
        }
        if (days) {
            set$1(mom, 'Date', get(mom, 'Date') + days * isAdding);
        }
        if (milliseconds) {
            mom._d.setTime(mom._d.valueOf() + milliseconds * isAdding); // NOSONAR
        }
        if (updateOffset) {
            hooks.updateOffset(mom, days || months); // NOSONAR
        }
    }

    let add = createAdder(1, 'add');
    let subtract = createAdder(-1, 'subtract');

    function getCalendarFormat(myMoment, now) { // NOSONAR
        let diff = myMoment.diff(now, 'days', true);
        return diff < -6 ? 'sameElse' : // NOSONAR // NESTED TERNARY
            diff < -1 ? 'lastWeek' : // NOSONAR // NESTED TERNARY
                diff < 0 ? 'lastDay' : // NOSONAR // NESTED TERNARY
                    diff < 1 ? 'sameDay' : // NOSONAR // NESTED TERNARY
                        diff < 2 ? 'nextDay' : // NOSONAR // NESTED TERNARY
                            diff < 7 ? 'nextWeek' : 'sameElse'; // NOSONAR // NESTED TERNARY
    }

    function calendar$1(time, formats) {
        // We want to compare the start of today, vs this.
        // Getting start-of-today depends on whether we're local/utc/offset or not.
        let now = time || createLocal(), // NOSONAR
            sod = cloneWithOffset(now, this).startOf('day'),
            format = hooks.calendarFormat(this, sod) || 'sameElse'; // NOSONAR

        let output = formats && (isFunction(formats[format]) ? formats[format].call(this, now) : formats[format]); // NOSONAR

        return this.format(output || this.localeData().calendar(format, this, createLocal(now))); // NOSONAR
    }

    function clone() {
        return new Moment(this);
    }

    function isAfter(input, units) {
        let localInput = isMoment(input) ? input : createLocal(input);
        if (!(this.isValid() && localInput.isValid())) { // NOSONAR
            return false;
        }
        units = normalizeUnits(!isUndefined(units) ? units : 'millisecond');
        if (units === 'millisecond') { // NOSONAR
            return this.valueOf() > localInput.valueOf(); // NOSONAR
        } else {
            return localInput.valueOf() < this.clone().startOf(units).valueOf(); // NOSONAR
        }
    }

    function isBefore(input, units) {
        let localInput = isMoment(input) ? input : createLocal(input);
        if (!(this.isValid() && localInput.isValid())) { // NOSONAR
            return false;
        }
        units = normalizeUnits(!isUndefined(units) ? units : 'millisecond');
        if (units === 'millisecond') { // NOSONAR
            return this.valueOf() < localInput.valueOf(); // NOSONAR
        } else {
            return this.clone().endOf(units).valueOf() < localInput.valueOf(); // NOSONAR
        }
    }

    function isBetween(from, to, units, inclusivity) {
        inclusivity = inclusivity || '()'; // NOSONAR
        return (inclusivity[0] === '(' ? this.isAfter(from, units) : !this.isBefore(from, units)) && // NOSONAR
            (inclusivity[1] === ')' ? this.isBefore(to, units) : !this.isAfter(to, units)); // NOSONAR
    }

    function isSame(input, units) {
        let localInput = isMoment(input) ? input : createLocal(input),
            inputMs;
        if (!(this.isValid() && localInput.isValid())) { // NOSONAR
            return false;
        }
        units = normalizeUnits(units || 'millisecond'); // NOSONAR
        if (units === 'millisecond') { // NOSONAR
            return this.valueOf() === localInput.valueOf(); // NOSONAR
        } else {
            inputMs = localInput.valueOf(); // NOSONAR
            return this.clone().startOf(units).valueOf() <= inputMs && inputMs <= this.clone().endOf(units).valueOf(); // NOSONAR
        }
    }

    function isSameOrAfter(input, units) {
        return this.isSame(input, units) || this.isAfter(input, units); // NOSONAR
    }

    function isSameOrBefore(input, units) {
        return this.isSame(input, units) || this.isBefore(input, units); // NOSONAR
    }

    function diff(input, units, asFloat) {
        let that,
            zoneDelta,
            delta, output; // NOSONAR

        if (!this.isValid()) {
            return NaN;
        }

        that = cloneWithOffset(input, this);

        if (!that.isValid()) {
            return NaN;
        }

        zoneDelta = (that.utcOffset() - this.utcOffset()) * 6e4;

        units = normalizeUnits(units);

        switch (units) { // NOSONAR
            case 'year': output = monthDiff(this, that) / 12; break; // NOSONAR
            case 'month': output = monthDiff(this, that); break; // NOSONAR
            case 'quarter': output = monthDiff(this, that) / 3; break; // NOSONAR
            case 'second': output = (this - that) / 1e3; break; // 1000 // NOSONAR
            case 'minute': output = (this - that) / 6e4; break; // 1000 * 60 // NOSONAR
            case 'hour': output = (this - that) / 36e5; break; // 1000 * 60 * 60 // NOSONAR
            case 'day': output = (this - that - zoneDelta) / 864e5; break; // 1000 * 60 * 60 * 24, negate dst // NOSONAR
            case 'week': output = (this - that - zoneDelta) / 6048e5; break; // 1000 * 60 * 60 * 24 * 7, negate dst // NOSONAR
            default: output = this - that;
        }

        return asFloat ? output : absFloor(output); // NOSONAR
    }

    function monthDiff(a, b) {
        // difference in months
        let wholeMonthDiff = ((b.year() - a.year()) * 12) + (b.month() - a.month()),
            // b is in (anchor - 1 month, anchor + 1 month)
            anchor = a.clone().add(wholeMonthDiff, 'months'),
            anchor2, adjust;

        if (b - anchor < 0) {
            anchor2 = a.clone().add(wholeMonthDiff - 1, 'months');
            // linear across the month
            adjust = (b - anchor) / (anchor - anchor2);
        } else {
            anchor2 = a.clone().add(wholeMonthDiff + 1, 'months');
            // linear across the month
            adjust = (b - anchor) / (anchor2 - anchor);
        }

        //check for negative zero, return zero if negative zero
        return -(wholeMonthDiff + adjust) || 0; // NOSONAR
    }

    hooks.defaultFormat = 'YYYY-MM-DDTHH:mm:ssZ';
    hooks.defaultFormatUtc = 'YYYY-MM-DDTHH:mm:ss[Z]';

    function toString() {
        return this.clone().locale('en').format('ddd MMM DD YYYY HH:mm:ss [GMT]ZZ');
    }

    function toISOString(keepOffset) {
        if (!this.isValid()) {
            return null;
        }
        let utc = keepOffset !== true;
        let m = utc ? this.clone().utc() : this;
        if (m.year() < 0 || m.year() > 9999) { // NOSONAR
            return formatMoment(m, utc ? 'YYYYYY-MM-DD[T]HH:mm:ss.SSS[Z]' : 'YYYYYY-MM-DD[T]HH:mm:ss.SSSZ'); // NOSONAR
        }
        if (isFunction(Date.prototype.toISOString)) { // NOSONAR
            // native implementation is ~50x faster, use it when we can
            if (utc) {
                return this.toDate().toISOString();
            } else {
                return new Date(this._d.valueOf()).toISOString().replace('Z', formatMoment(m, 'Z')); // NOSONAR
            }
        }
        return formatMoment(m, utc ? 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]' : 'YYYY-MM-DD[T]HH:mm:ss.SSSZ'); // NOSONAR
    }

    /**
     * Return a human readable representation of a moment that can
     * also be evaluated to get a new moment which is the same
     *
     * @link https://nodejs.org/dist/latest/docs/api/util.html#util_custom_inspect_function_on_objects // NOSONAR
     */
    function inspect() {
        if (!this.isValid()) {
            return 'moment.invalid(/* ' + this._i + ' */)'; // NOSONAR
        }
        let func = 'moment';
        let zone = '';
        if (!this.isLocal()) {
            func = this.utcOffset() === 0 ? 'moment.utc' : 'moment.parseZone'; // NOSONAR
            zone = 'Z';
        }
        let prefix = '[' + func + '("]';
        let year = (0 <= this.year() && this.year() <= 9999) ? 'YYYY' : 'YYYYYY'; // NOSONAR
        let datetime = '-MM-DD[T]HH:mm:ss.SSS';
        let suffix = zone + '[")]';

        return this.format(prefix + year + datetime + suffix);
    }

    function format(inputString) {
        if (!inputString) {
            inputString = this.isUtc() ? hooks.defaultFormatUtc : hooks.defaultFormat;
        }
        let output = formatMoment(this, inputString);
        return this.localeData().postformat(output);
    }

    function from(time, withoutSuffix) {
        if (this.isValid() &&
            ((isMoment(time) && time.isValid()) || // NOSONAR
                createLocal(time).isValid())) {
            return createDuration({ to: this, from: time }).locale(this.locale()).humanize(!withoutSuffix);
        } else {
            return this.localeData().invalidDate();
        }
    }

    function fromNow(withoutSuffix) {
        return this.from(createLocal(), withoutSuffix);
    }

    function to(time, withoutSuffix) {
        if (this.isValid() &&
            ((isMoment(time) && time.isValid()) || // NOSONAR
                createLocal(time).isValid())) {
            return createDuration({ from: this, to: time }).locale(this.locale()).humanize(!withoutSuffix);
        } else {
            return this.localeData().invalidDate();
        }
    }

    function toNow(withoutSuffix) {
        return this.to(createLocal(), withoutSuffix);
    }

    // If passed a locale key, it will set the locale for this
    // instance.  Otherwise, it will return the locale configuration
    // variables for this instance.
    function locale(key) {
        let newLocaleData;

        if (key === undefined) { // NOSONAR
            return this._locale._abbr;
        } else {
            newLocaleData = getLocale(key);
            if (newLocaleData != null) { // NOSONAR
                this._locale = newLocaleData;
            }
            return this;
        }
    }

    let lang = deprecate(
        'moment().lang() is deprecated. Instead, use moment().localeData() to get the language configuration. Use moment().locale() to change languages.', // NOSONAR
        function (key) {
            if (key === undefined) { // NOSONAR
                return this.localeData();
            } else {
                return this.locale(key);
            }
        }
    );

    function localeData() {
        return this._locale;
    }

    function startOf(units) {
        units = normalizeUnits(units);
        // the following switch intentionally omits break keywords
        // to utilize falling through the cases.
        switch (units) { // NOSONAR
            case 'year':
                this.month(0);
            /* falls through */ // NOSONAR
            case 'quarter':
            case 'month':
                this.date(1);
            /* falls through */ // NOSONAR
            case 'week':
            case 'isoWeek':
            case 'day':
            case 'date':
                this.hours(0);
            /* falls through */ // NOSONAR
            case 'hour':
                this.minutes(0);
            /* falls through */ // NOSONAR
            case 'minute':
                this.seconds(0);
            /* falls through */ // NOSONAR
            case 'second':
                this.milliseconds(0);
        }

        // weeks are a special case
        if (units === 'week') { // NOSONAR
            this.weekday(0);
        }
        if (units === 'isoWeek') { // NOSONAR
            this.isoWeekday(1);
        }

        // quarters are also special
        if (units === 'quarter') { // NOSONAR
            this.month(Math.floor(this.month() / 3) * 3); // NOSONAR
        }

        return this;
    }

    function endOf(units) {
        units = normalizeUnits(units);
        if (units === undefined || units === 'millisecond') { // NOSONAR
            return this;
        }

        // 'date' is an alias for 'day', so it should be considered as such.
        if (units === 'date') { // NOSONAR
            units = 'day';
        }

        return this.startOf(units).add(1, (units === 'isoWeek' ? 'week' : units)).subtract(1, 'ms'); // NOSONAR
    }

    function valueOf() {
        return this._d.valueOf() - ((this._offset || 0) * 60000); // NOSONAR
    }

    function unix() {
        return Math.floor(this.valueOf() / 1000); // NOSONAR
    }

    function toDate() {
        return new Date(this.valueOf()); // NOSONAR
    }

    function toArray() {
        let m = this;
        return [m.year(), m.month(), m.date(), m.hour(), m.minute(), m.second(), m.millisecond()];
    }

    function toObject() {
        let m = this;
        return {
            years: m.year(),
            months: m.month(),
            date: m.date(),
            hours: m.hours(),
            minutes: m.minutes(),
            seconds: m.seconds(),
            milliseconds: m.milliseconds()
        };
    }

    function toJSON() {
        // new Date(NaN).toJSON() === null // NOSONAR
        return this.isValid() ? this.toISOString() : null; // NOSONAR
    }

    function isValid$2() {
        return isValid(this);
    }

    function parsingFlags() {
        return extend({}, getParsingFlags(this));
    }

    function invalidAt() {
        return getParsingFlags(this).overflow;
    }

    function creationData() {
        return {
            input: this._i,
            format: this._f,
            locale: this._locale,
            isUTC: this._isUTC,
            strict: this._strict
        };
    }

    // FORMATTING

    addFormatToken(0, ['gg', 2], 0, function () {
        return this.weekYear() % 100;
    });

    addFormatToken(0, ['GG', 2], 0, function () {
        return this.isoWeekYear() % 100;
    });

    function addWeekYearFormatToken(token, getter) {
        addFormatToken(0, [token, token.length], 0, getter); // NOSONAR
    }

    addWeekYearFormatToken('gggg', 'weekYear');
    addWeekYearFormatToken('ggggg', 'weekYear');
    addWeekYearFormatToken('GGGG', 'isoWeekYear');
    addWeekYearFormatToken('GGGGG', 'isoWeekYear');

    // ALIASES

    addUnitAlias('weekYear', 'gg');
    addUnitAlias('isoWeekYear', 'GG');

    // PRIORITY

    addUnitPriority('weekYear', 1);
    addUnitPriority('isoWeekYear', 1);


    // PARSING

    addRegexToken('G', matchSigned);
    addRegexToken('g', matchSigned);
    addRegexToken('GG', match1to2, match2);
    addRegexToken('gg', match1to2, match2);
    addRegexToken('GGGG', match1to4, match4);
    addRegexToken('gggg', match1to4, match4);
    addRegexToken('GGGGG', match1to6, match6);
    addRegexToken('ggggg', match1to6, match6);

    addWeekParseToken(['gggg', 'ggggg', 'GGGG', 'GGGGG'], function (input, week, config, token) {
        week[token.substr(0, 2)] = toInt(input); // NOSONAR
    });

    addWeekParseToken(['gg', 'GG'], function (input, week, config, token) {
        week[token] = hooks.parseTwoDigitYear(input);
    });

    // MOMENTS

    function getSetWeekYear(input) {
        return getSetWeekYearHelper.call(this,
            input,
            this.week(),
            this.weekday(),
            this.localeData()._week.dow, // NOSONAR
            this.localeData()._week.doy); // NOSONAR
    }

    function getSetISOWeekYear(input) {
        return getSetWeekYearHelper.call(this,
            input, this.isoWeek(), this.isoWeekday(), 1, 4);
    }

    function getISOWeeksInYear() {
        return weeksInYear(this.year(), 1, 4);
    }

    function getWeeksInYear() {
        let weekInfo = this.localeData()._week; // NOSONAR
        return weeksInYear(this.year(), weekInfo.dow, weekInfo.doy);
    }

    function getSetWeekYearHelper(input, week, weekday, dow, doy) {
        let weeksTarget;
        if (input == null) { // NOSONAR
            return weekOfYear(this, dow, doy).year;
        } else {
            weeksTarget = weeksInYear(input, dow, doy);
            if (week > weeksTarget) {
                week = weeksTarget;
            }
            return setWeekAll.call(this, input, week, weekday, dow, doy);
        }
    }

    function setWeekAll(weekYear, week, weekday, dow, doy) {
        let dayOfYearData = dayOfYearFromWeeks(weekYear, week, weekday, dow, doy),
            date = createUTCDate(dayOfYearData.year, 0, dayOfYearData.dayOfYear);

        this.year(date.getUTCFullYear());
        this.month(date.getUTCMonth());
        this.date(date.getUTCDate());
        return this;
    }

    // FORMATTING

    addFormatToken('Q', 0, 'Qo', 'quarter');

    // ALIASES

    addUnitAlias('quarter', 'Q');

    // PRIORITY

    addUnitPriority('quarter', 7);

    // PARSING

    addRegexToken('Q', match1);
    addParseToken('Q', function (input, array) {
        array[MONTH] = (toInt(input) - 1) * 3;
    });

    // MOMENTS

    function getSetQuarter(input) {
        return input == null ? Math.ceil((this.month() + 1) / 3) : this.month((input - 1) * 3 + this.month() % 3); // NOSONAR
    }

    // FORMATTING

    addFormatToken('D', ['DD', 2], 'Do', 'date');

    // ALIASES

    addUnitAlias('date', 'D');

    // PRIOROITY
    addUnitPriority('date', 9);

    // PARSING

    addRegexToken('D', match1to2);
    addRegexToken('DD', match1to2, match2);
    addRegexToken('Do', function (isStrict, locale) {
        //   : Remove "ordinalParse" fallback in next major release.
        return isStrict ?
            (locale._dayOfMonthOrdinalParse || locale._ordinalParse) : // NOSONAR
            locale._dayOfMonthOrdinalParseLenient;
    });

    addParseToken(['D', 'DD'], DATE);
    addParseToken('Do', function (input, array) {
        array[DATE] = toInt(input.match(match1to2)[0]); // NOSONAR
    });

    // MOMENTS

    let getSetDayOfMonth = makeGetSet('Date', true);

    // FORMATTING

    addFormatToken('DDD', ['DDDD', 3], 'DDDo', 'dayOfYear');

    // ALIASES

    addUnitAlias('dayOfYear', 'DDD');

    // PRIORITY
    addUnitPriority('dayOfYear', 4);

    // PARSING

    addRegexToken('DDD', match1to3);
    addRegexToken('DDDD', match3);
    addParseToken(['DDD', 'DDDD'], function (input, array, config) {
        config._dayOfYear = toInt(input); // NOSONAR
    });

    // HELPERS

    // MOMENTS

    function getSetDayOfYear(input) {
        let dayOfYear = Math.round((this.clone().startOf('day') - this.clone().startOf('year')) / 864e5) + 1; // NOSONAR
        return input == null ? dayOfYear : this.add((input - dayOfYear), 'd'); // NOSONAR
    }

    // FORMATTING

    addFormatToken('m', ['mm', 2], 0, 'minute');

    // ALIASES

    addUnitAlias('minute', 'm');

    // PRIORITY

    addUnitPriority('minute', 14);

    // PARSING

    addRegexToken('m', match1to2);
    addRegexToken('mm', match1to2, match2);
    addParseToken(['m', 'mm'], MINUTE);

    // MOMENTS

    let getSetMinute = makeGetSet('Minutes', false);

    // FORMATTING

    addFormatToken('s', ['ss', 2], 0, 'second');

    // ALIASES

    addUnitAlias('second', 's');

    // PRIORITY

    addUnitPriority('second', 15);

    // PARSING

    addRegexToken('s', match1to2);
    addRegexToken('ss', match1to2, match2);
    addParseToken(['s', 'ss'], SECOND);

    // MOMENTS

    let getSetSecond = makeGetSet('Seconds', false);

    // FORMATTING

    addFormatToken('S', 0, 0, function () {
        return ~~(this.millisecond() / 100);
    });

    addFormatToken(0, ['SS', 2], 0, function () {
        return ~~(this.millisecond() / 10);
    });

    addFormatToken(0, ['SSS', 3], 0, 'millisecond');
    addFormatToken(0, ['SSSS', 4], 0, function () {
        return this.millisecond() * 10;
    });
    addFormatToken(0, ['SSSSS', 5], 0, function () {
        return this.millisecond() * 100;
    });
    addFormatToken(0, ['SSSSSS', 6], 0, function () {
        return this.millisecond() * 1000;
    });
    addFormatToken(0, ['SSSSSSS', 7], 0, function () {
        return this.millisecond() * 10000;
    });
    addFormatToken(0, ['SSSSSSSS', 8], 0, function () {
        return this.millisecond() * 100000;
    });
    addFormatToken(0, ['SSSSSSSSS', 9], 0, function () {
        return this.millisecond() * 1000000;
    });


    // ALIASES

    addUnitAlias('millisecond', 'ms');

    // PRIORITY

    addUnitPriority('millisecond', 16);

    // PARSING

    addRegexToken('S', match1to3, match1);
    addRegexToken('SS', match1to3, match2);
    addRegexToken('SSS', match1to3, match3);

    let token;
    for (token = 'SSSS'; token.length <= 9; token += 'S') { // NOSONAR
        addRegexToken(token, matchUnsigned);
    }

    function parseMs(input, array) {
        array[MILLISECOND] = toInt(('0.' + input) * 1000);
    }

    for (token = 'S'; token.length <= 9; token += 'S') { // NOSONAR
        addParseToken(token, parseMs);
    }
    // MOMENTS

    let getSetMillisecond = makeGetSet('Milliseconds', false);

    // FORMATTING

    addFormatToken('z', 0, 0, 'zoneAbbr');
    addFormatToken('zz', 0, 0, 'zoneName');

    // MOMENTS

    function getZoneAbbr() {
        return this._isUTC ? 'UTC' : ''; // NOSONAR
    }

    function getZoneName() {
        return this._isUTC ? 'Coordinated Universal Time' : ''; // NOSONAR
    }

    let proto = Moment.prototype;

    proto.add = add;
    proto.calendar = calendar$1;
    proto.clone = clone;
    proto.diff = diff;
    proto.endOf = endOf;
    proto.format = format;
    proto.from = from;
    proto.fromNow = fromNow;
    proto.to = to;
    proto.toNow = toNow;
    proto.get = stringGet;
    proto.invalidAt = invalidAt;
    proto.isAfter = isAfter;
    proto.isBefore = isBefore;
    proto.isBetween = isBetween;
    proto.isSame = isSame;
    proto.isSameOrAfter = isSameOrAfter;
    proto.isSameOrBefore = isSameOrBefore;
    proto.isValid = isValid$2;
    proto.lang = lang;
    proto.locale = locale;
    proto.localeData = localeData;
    proto.max = prototypeMax;
    proto.min = prototypeMin;
    proto.parsingFlags = parsingFlags;
    proto.set = stringSet;
    proto.startOf = startOf;
    proto.subtract = subtract;
    proto.toArray = toArray;
    proto.toObject = toObject;
    proto.toDate = toDate;
    proto.toISOString = toISOString;
    proto.inspect = inspect;
    proto.toJSON = toJSON;
    proto.toString = toString;
    proto.unix = unix;
    proto.valueOf = valueOf;
    proto.creationData = creationData;

    // Year
    proto.year = getSetYear;
    proto.isLeapYear = getIsLeapYear;

    // Week Year
    proto.weekYear = getSetWeekYear;
    proto.isoWeekYear = getSetISOWeekYear;

    // Quarter
    proto.quarter = proto.quarters = getSetQuarter;

    // Month
    proto.month = getSetMonth;
    proto.daysInMonth = getDaysInMonth;

    // Week
    proto.week = proto.weeks = getSetWeek;
    proto.isoWeek = proto.isoWeeks = getSetISOWeek;
    proto.weeksInYear = getWeeksInYear;
    proto.isoWeeksInYear = getISOWeeksInYear;

    // Day
    proto.date = getSetDayOfMonth;
    proto.day = proto.days = getSetDayOfWeek;
    proto.weekday = getSetLocaleDayOfWeek;
    proto.isoWeekday = getSetISODayOfWeek;
    proto.dayOfYear = getSetDayOfYear;

    // Hour
    proto.hour = proto.hours = getSetHour;

    // Minute
    proto.minute = proto.minutes = getSetMinute;

    // Second
    proto.second = proto.seconds = getSetSecond;

    // Millisecond
    proto.millisecond = proto.milliseconds = getSetMillisecond;

    // Offset
    proto.utcOffset = getSetOffset;
    proto.utc = setOffsetToUTC;
    proto.local = setOffsetToLocal;
    proto.parseZone = setOffsetToParsedOffset;
    proto.hasAlignedHourOffset = hasAlignedHourOffset;
    proto.isDST = isDaylightSavingTime;
    proto.isLocal = isLocal;
    proto.isUtcOffset = isUtcOffset;
    proto.isUtc = isUtc;
    proto.isUTC = isUtc;

    // Timezone
    proto.zoneAbbr = getZoneAbbr;
    proto.zoneName = getZoneName;

    // Deprecations
    proto.dates = deprecate('dates accessor is deprecated. Use date instead.', getSetDayOfMonth);
    proto.months = deprecate('months accessor is deprecated. Use month instead', getSetMonth);
    proto.years = deprecate('years accessor is deprecated. Use year instead', getSetYear);
    proto.zone = deprecate('moment().zone is deprecated, use moment().utcOffset instead. http://momentjs.com/guides/#/warnings/zone/', getSetZone); // NOSONAR
    proto.isDSTShifted = deprecate('isDSTShifted is deprecated. See http://momentjs.com/guides/#/warnings/dst-shifted/ for more information', isDaylightSavingTimeShifted); // NOSONAR

    function createUnix(input) {
        return createLocal(input * 1000);
    }

    function createInZone() {
        return createLocal.apply(null, arguments).parseZone(); // NOSONAR
    }

    function preParsePostFormat(string) {
        return string;
    }

    let proto$1 = Locale.prototype;

    proto$1.calendar = calendar;
    proto$1.longDateFormat = longDateFormat;
    proto$1.invalidDate = invalidDate;
    proto$1.ordinal = ordinal;
    proto$1.preparse = preParsePostFormat;
    proto$1.postformat = preParsePostFormat;
    proto$1.relativeTime = relativeTime;
    proto$1.pastFuture = pastFuture;
    proto$1.set = set;

    // Month
    proto$1.months = localeMonths;
    proto$1.monthsShort = localeMonthsShort;
    proto$1.monthsParse = localeMonthsParse;
    proto$1.monthsRegex = monthsRegex;
    proto$1.monthsShortRegex = monthsShortRegex;

    // Week
    proto$1.week = localeWeek;
    proto$1.firstDayOfYear = localeFirstDayOfYear;
    proto$1.firstDayOfWeek = localeFirstDayOfWeek;

    // Day of Week
    proto$1.weekdays = localeWeekdays;
    proto$1.weekdaysMin = localeWeekdaysMin;
    proto$1.weekdaysShort = localeWeekdaysShort;
    proto$1.weekdaysParse = localeWeekdaysParse;

    proto$1.weekdaysRegex = weekdaysRegex;
    proto$1.weekdaysShortRegex = weekdaysShortRegex;
    proto$1.weekdaysMinRegex = weekdaysMinRegex;

    // Hours
    proto$1.isPM = localeIsPM;
    proto$1.meridiem = localeMeridiem;

    function get$1(format, index, field, setter) {
        let locale = getLocale();
        let utc = createUTC().set(setter, index);
        return locale[field](utc, format);
    }

    function listMonthsImpl(format, index, field) {
        if (isNumber(format)) {
            index = format;
            format = undefined;
        }

        format = format || '';

        if (index != null) { // NOSONAR
            return get$1(format, index, field, 'month');
        }

        let i;
        let out = [];
        for (i = 0; i < 12; i++) {
            out[i] = get$1(format, i, field, 'month');
        }
        return out;
    }

    // ()
    // (5)
    // (fmt, 5)
    // (fmt)
    // (true)
    // (true, 5)
    // (true, fmt, 5)
    // (true, fmt)
    function listWeekdaysImpl(localeSorted, format, index, field) {
        if (typeof localeSorted === 'boolean') { // NOSONAR
            if (isNumber(format)) {
                index = format;
                format = undefined;
            }

            format = format || '';
        } else {
            format = localeSorted;
            index = format;
            localeSorted = false;

            if (isNumber(format)) {
                index = format;
                format = undefined;
            }

            format = format || '';
        }

        let locale = getLocale(),
            shift = localeSorted ? locale._week.dow : 0; // NOSONAR

        if (index != null) { // NOSONAR
            return get$1(format, (index + shift) % 7, field, 'day');
        }

        let i;
        let out = [];
        for (i = 0; i < 7; i++) {
            out[i] = get$1(format, (i + shift) % 7, field, 'day');
        }
        return out;
    }

    function listMonths(format, index) {
        return listMonthsImpl(format, index, 'months');
    }

    function listMonthsShort(format, index) {
        return listMonthsImpl(format, index, 'monthsShort');
    }

    function listWeekdays(localeSorted, format, index) {
        return listWeekdaysImpl(localeSorted, format, index, 'weekdays');
    }

    function listWeekdaysShort(localeSorted, format, index) {
        return listWeekdaysImpl(localeSorted, format, index, 'weekdaysShort');
    }

    function listWeekdaysMin(localeSorted, format, index) {
        return listWeekdaysImpl(localeSorted, format, index, 'weekdaysMin');
    }

    getSetGlobalLocale('en', {
        dayOfMonthOrdinalParse: /\d{1,2}(th|st|nd|rd)/, // NOSONAR
        ordinal: function (number) {
            let b = number % 10,
                output = (toInt(number % 100 / 10) === 1) ? 'th' : // NOSONAR // NESTED TERNARY
                    (b === 1) ? 'st' : // NOSONAR // NESTED TERNARY
                        (b === 2) ? 'nd' : // NOSONAR // NESTED TERNARY
                            (b === 3) ? 'rd' : 'th'; // NOSONAR // NESTED TERNARY
            return number + output;
        }
    });

    // Side effect imports
    hooks.lang = deprecate('moment.lang is deprecated. Use moment.locale instead.', getSetGlobalLocale);
    hooks.langData = deprecate('moment.langData is deprecated. Use moment.localeData instead.', getLocale);

    let mathAbs = Math.abs;

    function abs() {
        let data = this._data;

        this._milliseconds = mathAbs(this._milliseconds); // NOSONAR
        this._days = mathAbs(this._days); // NOSONAR
        this._months = mathAbs(this._months); // NOSONAR

        data.milliseconds = mathAbs(data.milliseconds);
        data.seconds = mathAbs(data.seconds);
        data.minutes = mathAbs(data.minutes);
        data.hours = mathAbs(data.hours);
        data.months = mathAbs(data.months);
        data.years = mathAbs(data.years);

        return this;
    }

    function addSubtract$1(duration, input, value, direction) {
        let other = createDuration(input, value);

        duration._milliseconds += direction * other._milliseconds;
        duration._days += direction * other._days;
        duration._months += direction * other._months;

        return duration._bubble(); // NOSONAR
    }

    // supports only 2.0-style add(1, 's') or add(duration)
    function add$1(input, value) {
        return addSubtract$1(this, input, value, 1);
    }

    // supports only 2.0-style subtract(1, 's') or subtract(duration)
    function subtract$1(input, value) {
        return addSubtract$1(this, input, value, -1);
    }

    function absCeil(number) {
        if (number < 0) {
            return Math.floor(number); // NOSONAR
        } else {
            return Math.ceil(number); // NOSONAR
        }
    }

    function bubble() {
        let milliseconds = this._milliseconds;
        let days = this._days;
        let months = this._months;
        let data = this._data;
        let seconds, minutes, hours, years, monthsFromDays;

        // if we have a mix of positive and negative values, bubble down first
        // check: https://github.com/moment/moment/issues/2166
        if (!((milliseconds >= 0 && days >= 0 && months >= 0) || // NOSONAR
            (milliseconds <= 0 && days <= 0 && months <= 0))) { // NOSONAR
            milliseconds += absCeil(monthsToDays(months) + days) * 864e5;
            days = 0;
            months = 0;
        }

        // The following code bubbles up values, see the tests for
        // examples of what that means.
        data.milliseconds = milliseconds % 1000;

        seconds = absFloor(milliseconds / 1000);
        data.seconds = seconds % 60;

        minutes = absFloor(seconds / 60);
        data.minutes = minutes % 60;

        hours = absFloor(minutes / 60);
        data.hours = hours % 24;

        days += absFloor(hours / 24);

        // convert days to months
        monthsFromDays = absFloor(daysToMonths(days));
        months += monthsFromDays;
        days -= absCeil(monthsToDays(monthsFromDays));

        // 12 months -> 1 year
        years = absFloor(months / 12);
        months %= 12;

        data.days = days;
        data.months = months;
        data.years = years;

        return this;
    }

    function daysToMonths(days) {
        // 400 years have 146097 days (taking into account leap year rules)
        // 400 years have 12 months === 4800
        return days * 4800 / 146097;
    }

    function monthsToDays(months) {
        // the reverse of daysToMonths
        return months * 146097 / 4800;
    }

    function as(units) {
        if (!this.isValid()) {
            return NaN;
        }
        let days;
        let months;
        let milliseconds = this._milliseconds;

        units = normalizeUnits(units);

        if (units === 'month' || units === 'year') { // NOSONAR
            days = this._days + milliseconds / 864e5;
            months = this._months + daysToMonths(days); // NOSONAR
            return units === 'month' ? months : months / 12; // NOSONAR
        } else {
            // handle milliseconds separately because of floating point math errors (issue #1867)
            days = this._days + Math.round(monthsToDays(this._months)); // NOSONAR
            switch (units) { // NOSONAR
                case 'week': return days / 7 + milliseconds / 6048e5; // NOSONAR
                case 'day': return days + milliseconds / 864e5;
                case 'hour': return days * 24 + milliseconds / 36e5;
                case 'minute': return days * 1440 + milliseconds / 6e4;
                case 'second': return days * 86400 + milliseconds / 1000;
                // Math.floor prevents floating point math errors here
                case 'millisecond': return Math.floor(days * 864e5) + milliseconds; // NOSONAR
                default: throw new Error('Unknown unit ' + units); // NOSONAR
            }
        }
    }

    //   : Use this.as('ms')?
    function valueOf$1() {
        if (!this.isValid()) {
            return NaN;
        }
        return (
            this._milliseconds +
            this._days * 864e5 +
            (this._months % 12) * 2592e6 + // NOSONAR
            toInt(this._months / 12) * 31536e6 // NOSONAR
        );
    }

    function makeAs(alias) {
        return function () {
            return this.as(alias);
        };
    }

    let asMilliseconds = makeAs('ms');
    let asSeconds = makeAs('s');
    let asMinutes = makeAs('m');
    let asHours = makeAs('h');
    let asDays = makeAs('d');
    let asWeeks = makeAs('w');
    let asMonths = makeAs('M');
    let asYears = makeAs('y');

    function clone$1() {
        return createDuration(this);
    }

    function get$2(units) {
        units = normalizeUnits(units);
        return this.isValid() ? this[units + 's']() : NaN; // NOSONAR
    }

    function makeGetter(name) {
        return function () {
            return this.isValid() ? this._data[name] : NaN; // NOSONAR
        };
    }

    let milliseconds = makeGetter('milliseconds');
    let seconds = makeGetter('seconds');
    let minutes = makeGetter('minutes');
    let hours = makeGetter('hours');
    let days = makeGetter('days');
    let months = makeGetter('months');
    let years = makeGetter('years');

    function weeks() {
        return absFloor(this.days() / 7);
    }

    let round = Math.round;
    let thresholds = {
        ss: 44,         // a few seconds to seconds
        s: 45,         // seconds to minute
        m: 45,         // minutes to hour
        h: 22,         // hours to day
        d: 26,         // days to month
        M: 11          // months to year
    };

    // helper function for moment.fn.from, moment.fn.fromNow, and moment.duration.fn.humanize
    function substituteTimeAgo(string, number, withoutSuffix, isFuture, locale) {
        return locale.relativeTime(number || 1, !!withoutSuffix, string, isFuture); // NOSONAR
    }

    function relativeTime$1(posNegDuration, withoutSuffix, locale) {
        let duration = createDuration(posNegDuration).abs();
        let seconds = round(duration.as('s'));
        let minutes = round(duration.as('m'));
        let hours = round(duration.as('h'));
        let days = round(duration.as('d'));
        let months = round(duration.as('M'));
        let years = round(duration.as('y'));

        let a = seconds <= thresholds.ss && ['s', seconds] ||
            seconds < thresholds.s && ['ss', seconds] ||
            minutes <= 1 && ['m'] ||
            minutes < thresholds.m && ['mm', minutes] ||
            hours <= 1 && ['h'] ||
            hours < thresholds.h && ['hh', hours] ||
            days <= 1 && ['d'] ||
            days < thresholds.d && ['dd', days] ||
            months <= 1 && ['M'] ||
            months < thresholds.M && ['MM', months] ||
            years <= 1 && ['y'] || ['yy', years];

        a[2] = withoutSuffix;
        a[3] = +posNegDuration > 0;
        a[4] = locale;
        return substituteTimeAgo.apply(null, a); // NOSONAR
    }

    // This function allows you to set the rounding function for relative time strings
    function getSetRelativeTimeRounding(roundingFunction) {
        if (roundingFunction === undefined) { // NOSONAR
            return round;
        }
        if (typeof (roundingFunction) === 'function') { // NOSONAR
            round = roundingFunction;
            return true;
        }
        return false;
    }

    // This function allows you to set a threshold for relative time strings
    function getSetRelativeTimeThreshold(threshold, limit) {
        if (thresholds[threshold] === undefined) { // NOSONAR
            return false;
        }
        if (limit === undefined) { // NOSONAR
            return thresholds[threshold];
        }
        thresholds[threshold] = limit;
        if (threshold === 's') { // NOSONAR
            thresholds.ss = limit - 1;
        }
        return true;
    }

    function humanize(withSuffix) {
        if (!this.isValid()) {
            return this.localeData().invalidDate();
        }

        let locale = this.localeData();
        let output = relativeTime$1(this, !withSuffix, locale);

        if (withSuffix) {
            output = locale.pastFuture(+this, output);
        }

        return locale.postformat(output);
    }

    let abs$1 = Math.abs;

    function sign(x) {
        return ((x > 0) - (x < 0)) || +x; // NOSONAR
    }

    function toISOString$1() {
        // for ISO strings we do not use the normal bubbling rules:
        //  * milliseconds bubble up until they become hours
        //  * days do not bubble at all
        //  * months bubble up until they become years
        // This is because there is no context-free conversion between hours and days
        // (think of clock changes)
        // and also not between days and months (28-31 days per month)
        if (!this.isValid()) {
            return this.localeData().invalidDate();
        }

        let seconds = abs$1(this._milliseconds) / 1000; // NOSONAR
        let days = abs$1(this._days); // NOSONAR
        let months = abs$1(this._months); // NOSONAR
        let minutes, hours, years;

        // 3600 seconds -> 60 minutes -> 1 hour
        minutes = absFloor(seconds / 60);
        hours = absFloor(minutes / 60);
        seconds %= 60;
        minutes %= 60;

        // 12 months -> 1 year
        years = absFloor(months / 12);
        months %= 12;


        // inspired by https://github.com/dordille/moment-isoduration/blob/master/moment.isoduration.js
        let Y = years;
        let M = months;
        let D = days;
        let h = hours;
        let m = minutes;
        let s = seconds ? seconds.toFixed(3).replace(/\.?0+$/, '') : ''; // NOSONAR // NESTED TERNARY
        let total = this.asSeconds();

        if (!total) {
            // this is the same as C#'s (Noda) and python (isodate)...
            // but not other JS (goog.date)
            return 'P0D';
        }

        let totalSign = total < 0 ? '-' : '';
        let ymSign = sign(this._months) !== sign(total) ? '-' : ''; // NOSONAR
        let daysSign = sign(this._days) !== sign(total) ? '-' : ''; // NOSONAR
        let hmsSign = sign(this._milliseconds) !== sign(total) ? '-' : ''; // NOSONAR

        return totalSign + 'P' +
            (Y ? ymSign + Y + 'Y' : '') +
            (M ? ymSign + M + 'M' : '') +
            (D ? daysSign + D + 'D' : '') +
            ((h || m || s) ? 'T' : '') + // NOSONAR
            (h ? hmsSign + h + 'H' : '') +
            (m ? hmsSign + m + 'M' : '') +
            (s ? hmsSign + s + 'S' : '');
    }

    let proto$2 = Duration.prototype;

    proto$2.isValid = isValid$1;
    proto$2.abs = abs;
    proto$2.add = add$1;
    proto$2.subtract = subtract$1;
    proto$2.as = as;
    proto$2.asMilliseconds = asMilliseconds;
    proto$2.asSeconds = asSeconds;
    proto$2.asMinutes = asMinutes;
    proto$2.asHours = asHours;
    proto$2.asDays = asDays;
    proto$2.asWeeks = asWeeks;
    proto$2.asMonths = asMonths;
    proto$2.asYears = asYears;
    proto$2.valueOf = valueOf$1;
    proto$2._bubble = bubble;
    proto$2.clone = clone$1;
    proto$2.get = get$2;
    proto$2.milliseconds = milliseconds;
    proto$2.seconds = seconds;
    proto$2.minutes = minutes;
    proto$2.hours = hours;
    proto$2.days = days;
    proto$2.weeks = weeks;
    proto$2.months = months;
    proto$2.years = years;
    proto$2.humanize = humanize;
    proto$2.toISOString = toISOString$1;
    proto$2.toString = toISOString$1;
    proto$2.toJSON = toISOString$1;
    proto$2.locale = locale;
    proto$2.localeData = localeData;

    // Deprecations
    proto$2.toIsoString = deprecate('toIsoString() is deprecated. Please use toISOString() instead (notice the capitals)', toISOString$1); // NOSONAR
    proto$2.lang = lang;

    // Side effect imports

    // FORMATTING

    addFormatToken('X', 0, 0, 'unix');
    addFormatToken('x', 0, 0, 'valueOf');

    // PARSING

    addRegexToken('x', matchSigned);
    addRegexToken('X', matchTimestamp);
    addParseToken('X', function (input, array, config) {
        config._d = new Date(parseFloat(input, 10) * 1000); // NOSONAR
    });
    addParseToken('x', function (input, array, config) {
        config._d = new Date(toInt(input)); // NOSONAR
    });

    // Side effect imports


    hooks.version = '2.20.1';

    setHookCallback(createLocal);

    hooks.fn = proto;
    hooks.min = min;
    hooks.max = max;
    hooks.now = now;
    hooks.utc = createUTC;
    hooks.unix = createUnix;
    hooks.months = listMonths;
    hooks.isDate = isDate;
    hooks.locale = getSetGlobalLocale;
    hooks.invalid = createInvalid;
    hooks.duration = createDuration;
    hooks.isMoment = isMoment;
    hooks.weekdays = listWeekdays;
    hooks.parseZone = createInZone;
    hooks.localeData = getLocale;
    hooks.isDuration = isDuration;
    hooks.monthsShort = listMonthsShort;
    hooks.weekdaysMin = listWeekdaysMin;
    hooks.defineLocale = defineLocale;
    hooks.updateLocale = updateLocale;
    hooks.locales = listLocales;
    hooks.weekdaysShort = listWeekdaysShort;
    hooks.normalizeUnits = normalizeUnits;
    hooks.relativeTimeRounding = getSetRelativeTimeRounding;
    hooks.relativeTimeThreshold = getSetRelativeTimeThreshold;
    hooks.calendarFormat = getCalendarFormat;
    hooks.prototype = proto;

    // currently HTML5 input type only supports 24-hour formats
    hooks.HTML5_FMT = {
        DATETIME_LOCAL: 'YYYY-MM-DDTHH:mm',             // <input type="datetime-local" /> // NOSONAR
        DATETIME_LOCAL_SECONDS: 'YYYY-MM-DDTHH:mm:ss',  // <input type="datetime-local" step="1" /> // NOSONAR
        DATETIME_LOCAL_MS: 'YYYY-MM-DDTHH:mm:ss.SSS',   // <input type="datetime-local" step="0.001" /> // NOSONAR
        DATE: 'YYYY-MM-DD',                             // <input type="date" /> // NOSONAR
        TIME: 'HH:mm',                                  // <input type="time" /> // NOSONAR
        TIME_SECONDS: 'HH:mm:ss',                       // <input type="time" step="1" /> // NOSONAR
        TIME_MS: 'HH:mm:ss.SSS',                        // <input type="time" step="0.001" /> // NOSONAR
        WEEK: 'YYYY-[W]WW',                             // <input type="week" /> // NOSONAR
        MONTH: 'YYYY-MM'                                // <input type="month" /> // NOSONAR
    };

    return hooks;

})));





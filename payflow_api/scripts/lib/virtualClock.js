/**
 * A process-wide virtual clock for the seed script.
 *
 * The seed creates two weeks of history THROUGH the real services, and those services stamp their
 * records with `new Date()` / `Date.now()` (Mongoose timestamps, ledger postings, metric buckets,
 * job run times, webhook attempts ...). Replacing the global Date with a version that runs behind
 * the real clock by an adjustable offset makes every one of those timestamps land at the simulated
 * moment, consistently across all collections.
 *
 * Safe because nothing time-critical depends on the JS wall clock:
 *  - the MongoDB driver measures timeouts with performance.now(),
 *  - lock leases use the database clock ($$NOW),
 *  - timers (setTimeout / setInterval) are not affected.
 *
 * Rules: install() before anything else runs, only move forward (advanceTo), never past the real
 * time, and uninstall() when done.
 */
const RealDate = global.Date;

let offsetMs = 0;
let installed = false;

/** Drop-in replacement of the Date constructor: `new Date()` / `Date.now()` see the virtual time. */
function VirtualDate(...args) {
	if (!new.target) return new RealDate(RealDate.now() - offsetMs).toString();
	return args.length === 0 ? new RealDate(RealDate.now() - offsetMs) : new RealDate(...args);
}
VirtualDate.prototype = RealDate.prototype;
VirtualDate.now = () => RealDate.now() - offsetMs;
VirtualDate.parse = RealDate.parse;
VirtualDate.UTC = RealDate.UTC;

/** Replaces the global Date. Idempotent. */
function install() {
	if (installed) return;
	global.Date = VirtualDate;
	installed = true;
}

/** Puts the real Date back and the clock at the real time. */
function uninstall() {
	global.Date = RealDate;
	offsetMs = 0;
	installed = false;
}

/** @returns {number} the virtual time in ms */
function now() {
	return RealDate.now() - offsetMs;
}

/** @returns {number} the real time in ms */
function realNow() {
	return RealDate.now();
}

/**
 * Moves the virtual clock forward to `target` (never backwards, never beyond the real time).
 * @param {Date|number} target
 * @returns {number} the virtual time after the move
 */
function advanceTo(target) {
	const targetMs = target instanceof RealDate ? target.getTime() : Number(target);
	const bounded = Math.min(targetMs, RealDate.now());
	if (bounded > now()) offsetMs = RealDate.now() - bounded;
	return now();
}

/**
 * Sets the virtual clock to `target` (backwards allowed - only for the very first positioning).
 * @param {Date|number} target a moment in the past
 */
function setTo(target) {
	const targetMs = target instanceof RealDate ? target.getTime() : Number(target);
	offsetMs = Math.max(0, RealDate.now() - targetMs);
}

module.exports = { install, uninstall, now, realNow, advanceTo, setTo, RealDate };

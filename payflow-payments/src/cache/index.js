/**
 * type CacheEntry<T> = {
	value: T;
	expiresAt: number;
};
 */

const cache = new Map();

const setCache = (key, value, ttlInSeconds) => {
	const expiresAt = Date.now() + ttlInSeconds * 1000;
	cache.set(key, { value, expiresAt });
};

const getCache = (key) => {
	const entry = cache.get(key);
	if (!entry) {
		return null;
	}

	if (Date.now() > entry.expiresAt) {
		cache.delete(key); // Expired
		return null;
	}

	return entry.value;
};

const deleteCache = (key) => {
	cache.delete(key);
};

const clearCache = () => {
	cache.clear();
};

setInterval(() => {
	const now = Date.now();
	for (const [key, entry] of cache) {
		if (entry.expiresAt < now) {
			cache.delete(key);
		}
	}
}, 60 * 500000); // Note: 60 * 500000 ms is a very long interval (approx 8.3 hours).

module.exports = {
	setCache,
	getCache,
	deleteCache,
	clearCache,
};

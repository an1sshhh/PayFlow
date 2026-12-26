const fs = require('fs');
const path = require('path');

const ApiError = require('./ApiError.js');

// Every `ApiError.x(...)` in the codebase must name a factory that actually
// exists. `ApiError.unprocessable(...)` was called from 7 places and does not
// exist — the class only defines `unprocessableEntity`. Each of those threw
// `TypeError: ApiError.unprocessable is not a function`, which the global handler
// turned into a 500, so every "refund amount exceeds actual amount" and declined
// refund answered 500 instead of 422. A typo in a factory name is invisible until
// that error path is hit in production, which is exactly when it must work.
const SRC = path.join(__dirname, '..');

/** Every .js file under src/, excluding tests. */
function collectSources(dir, out = []) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== 'node_modules') {
				collectSources(full, out);
			}
		} else if (entry.name.endsWith('.js') && !/\.(test|pbt)\.js$/.test(entry.name)) {
			out.push(full);
		}
	}
	return out;
}

describe('ApiError factory usage', () => {
	const files = collectSources(SRC);

	it('finds source files to scan', () => {
		expect(files.length).toBeGreaterThan(50);
	});

	it('only calls factories that exist on ApiError', () => {
		const offenders = [];
		for (const file of files) {
			const text = fs.readFileSync(file, 'utf8');
			for (const match of text.matchAll(/\bApiError\.([A-Za-z_$][\w$]*)\s*\(/g)) {
				const method = match[1];
				if (typeof ApiError[method] !== 'function') {
					const line = text.slice(0, match.index).split('\n').length;
					offenders.push(`${path.relative(SRC, file)}:${line} -> ApiError.${method}()`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});

	it('maps the refund rejection factory to 422', () => {
		// The specific status this was all about: an acquirer refusing a well-formed
		// refund is a business outcome, not a server fault.
		expect(ApiError.unprocessableEntity('x').statusCode).toBe(422);
	});
});

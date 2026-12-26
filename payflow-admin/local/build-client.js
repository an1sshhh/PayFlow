/**
 * Builds the Angular panel with our keys into server/dist, which the admin server serves on its own port.
 * Same build as "npm run build", from a copy of the source with our keys and the PayFlow brand (see brand.js).
 *
 *   node local/build-client.js
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { prepare } = require('./brand');

const root = path.join(__dirname, '..');
const client = path.join(__dirname, 'client');
const dist = path.join(root, 'server', 'dist');

if (!fs.existsSync(path.join(client, 'view_service.local.ts'))) {
	process.stderr.write('Run "node local/setup-env.js" first.\n');
	process.exit(1);
}

const work = prepare();
const ng = path.join(root, 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
const build = spawnSync(process.execPath, [ng, 'build', '--configuration', 'production'], {
	cwd: work,
	stdio: 'inherit',
	env: { ...process.env, NG_CLI_ANALYTICS: 'false' },
});
if (build.status !== 0) process.exit(build.status ?? 1);

// Angular refuses asset folders outside the workspace, so copy the two that angular.json lists.
fs.cpSync(path.join(work, 'public'), dist, { recursive: true });
fs.cpSync(path.join(work, 'src', 'assets'), path.join(dist, 'assets'), { recursive: true });
process.stdout.write(`Panel ready in ${path.relative(root, dist)}\n`);

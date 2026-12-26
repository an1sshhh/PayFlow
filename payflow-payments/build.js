const esbuild = require('esbuild');

esbuild
	.build({
		entryPoints: ['./src/index.js'], // Entry point of your application
		outfile: './dist/index.js', // Output file
		bundle: true, // Bundle all dependencies into one file
		platform: 'node', // Target Node.js environment
		format: 'cjs', // Output format (CommonJS)
		target: 'node22', // Target Node.js version
		sourcemap: true, // Generate source maps for debugging
	})
	.catch(() => process.exit(1));

/** @type {import("eslint").Linter.Config} */
module.exports = {
	root: true,

	parserOptions: {
		ecmaVersion: 2020,
		sourceType: 'module',
	},

	env: {
		node: true,
		es2021: true,
		browser: true,
	},

	plugins: ['import', 'prettier'],

	extends: [
		'eslint:recommended',
		'plugin:import/recommended',
		'plugin:prettier/recommended', // shows prettier issues as ESLint errors
	],

	rules: {
		// 🧹 Code Style
		'prettier/prettier': 'error',
		indent: ['error', 'tab', { SwitchCase: 1 }],
		quotes: ['warn', 'single', { avoidEscape: true }],
		semi: ['error', 'always'],
		'no-mixed-spaces-and-tabs': ['error', 'smart-tabs'],
		'no-tabs': 'off',

		// 🧠 Code Quality
		'no-unused-vars': 'off',

		// ✅ Safer coding practices
		'no-debugger': process.env.NODE_ENV === 'production' ? 'error' : 'warn',
		'no-console': process.env.NODE_ENV === 'production' ? 'warn' : 'off',

		// 📦 Import Rules
		'import/order': [
			'error',
			{
				groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index'], 'object', 'type'],
				'newlines-between': 'always',
				alphabetize: { order: 'asc', caseInsensitive: true },
			},
		],
		'import/no-duplicates': 'error',
		'import/no-self-import': 'error',
		'import/no-cycle': 'warn',
		'import/no-absolute-path': 'error',
		'import/no-useless-path-segments': 'error',
		'import/default': 'error',
		'import/export': 'error',
		'import/no-deprecated': 'warn',
		'import/extensions': 'off',
		'import/no-unresolved': 'off',

		// 🧪 Optional relaxations
		'arrow-parens': 'off',
		'space-before-function-paren': 'off',
		'comma-dangle': 'off',
		camelcase: 'off',
		'new-cap': 'off',
		'one-var': 'off',
		'prefer-promise-reject-errors': 'off',
		'generator-star-spacing': 'off',
		'multiline-ternary': 'off',
	},

	globals: {
		process: 'readonly',
		chrome: 'readonly',
		RequestInit: 'readonly',
		Capacitor: 'readonly',
	},

	overrides: [
		{
			files: ['*.json'],
			rules: {
				quotes: ['error', 'double'],
			},
		},
	],

	// ignorePatterns: ['**/*.ejs', 'node_modules/', 'dist/', 'build/'],
};

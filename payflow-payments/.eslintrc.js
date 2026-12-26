/** @type {import('eslint').Linter.Config} */
module.exports = {
	root: true,

	parserOptions: {
		ecmaVersion: 2022,
		sourceType: 'commonjs',
	},

	env: {
		node: true,
		es2022: true,
		jest: true,
	},

	extends: [
		'eslint:recommended',
		'plugin:import/recommended',
		'plugin:jest/recommended',
		'plugin:prettier/recommended',
	],

	plugins: ['import', 'prettier', 'jest'],

	rules: {
		// Code Style
		indent: ['error', 'tab', { SwitchCase: 1 }],
		quotes: ['warn', 'single', { avoidEscape: true }],
		semi: ['error', 'always'],
		'no-mixed-spaces-and-tabs': ['error', 'smart-tabs'],
		'no-tabs': 'off',
		'prettier/prettier': 'error',

		// Code Quality
		'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
		'no-debugger': process.env.NODE_ENV === 'production' ? 'error' : 'warn',
		'no-console': process.env.NODE_ENV === 'production' ? 'warn' : 'off',

		// Import Rules
		'import/order': [
			'error',
			{
				groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index']],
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
};

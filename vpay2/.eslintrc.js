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
		// Code style
		indent: 'off', // Prettier owns indentation (tabs)
		quotes: ['warn', 'single', { avoidEscape: true }],
		semi: ['error', 'always'],
		'no-mixed-spaces-and-tabs': ['error', 'smart-tabs'],
		'no-tabs': 'off',
		'prettier/prettier': 'error',

		// Code quality
		'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
		'no-debugger': 'error',
		// App logging goes through AppLogger (Winston). console.* is reserved for scripts/.
		'no-console': 'error',
		'no-var': 'error',
		'prefer-const': 'error',
		eqeqeq: ['error', 'always', { null: 'ignore' }],

		// Imports: builtin -> external -> internal, alphabetised, blank line between groups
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
		'import/no-absolute-path': 'error',
		'import/no-useless-path-segments': 'error',
		'import/extensions': 'off',
		'import/no-unresolved': 'off',
		'import/no-named-as-default-member': 'off',

		// Jest
		'jest/expect-expect': ['warn', { assertFunctionNames: ['expect', 'expect*', 'request.**.expect', 'fc.assert'] }],
		'jest/no-conditional-expect': 'off',
	},

	overrides: [
		{
			// Command line tools print to the terminal.
			files: ['scripts/**/*.js'],
			rules: { 'no-console': 'off' },
		},
	],
};

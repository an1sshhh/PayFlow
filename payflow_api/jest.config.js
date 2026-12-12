/** @type {import('jest').Config} */
module.exports = {
	testEnvironment: 'node',
	roots: ['<rootDir>/src', '<rootDir>/tests'],
	// Colocated module tests (src/**/x.test.js) and cross-module flows (tests/**/x.test.js).
	testMatch: ['**/*.test.js'],
	// Sets NODE_ENV=test and safe defaults BEFORE src/config.js is first required.
	setupFiles: ['<rootDir>/tests/helpers/jest.env.js'],
	testTimeout: 30000,
	// Every test file owns a throwaway database, so files run in parallel workers.
	maxWorkers: '50%',
	clearMocks: true,
	restoreMocks: true,
};

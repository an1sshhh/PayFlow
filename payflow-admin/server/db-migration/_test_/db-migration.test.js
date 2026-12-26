const fs = require('fs');
const path = require('path');

const request = require('supertest');

const app = require('../../../app.js');

describe('DB Migration API', () => {
	const testFilePath = path.join(__dirname, '../../../../sample-migration-data.json');

	beforeAll(() => {
		// Ensure test file exists
		if (!fs.existsSync(testFilePath)) {
			throw new Error('Test file not found: sample-migration-data.json');
		}
	});

	afterAll(() => {
		// Clean up uploaded test files
		const uploadDir = path.join(__dirname, '../../../db_migration_data');
		if (fs.existsSync(uploadDir)) {
			const files = fs.readdirSync(uploadDir);
			files.forEach((file) => {
				if (file.includes('sample-migration-data')) {
					fs.unlinkSync(path.join(uploadDir, file));
				}
			});
		}
	});

	describe('POST /db-migrations/', () => {
		it('should successfully upload a JSON file with valid credentials', async () => {
			const response = await request(app)
				.post('/db-migrations/')
				.set('x-migration-id', 'sandesh-db-role')
				.set('x-migration-password', 'Admin@123')
				.field('description', 'Test migration upload')
				.attach('migrationFile', testFilePath)
				.expect(200);

			expect(response.body.success).toBe(true);
			expect(response.body.message).toBe('File uploaded successfully');
			expect(response.body.data).toHaveProperty('uploadId');
			expect(response.body.data).toHaveProperty('fileName');
			expect(response.body.data.originalName).toBe('sample-migration-data.json');
			expect(response.body.data.validationResult.isValid).toBe(true);
			expect(response.body.data.validationResult.fileType).toBe('json');
		});

		it('should reject upload with invalid credentials', async () => {
			const response = await request(app)
				.post('/db-migrations/')
				.set('x-migration-id', 'wrong-id')
				.set('x-migration-password', 'wrong-password')
				.attach('migrationFile', testFilePath)
				.expect(401);

			expect(response.body.success).toBe(false);
		});

		it('should reject upload without credentials', async () => {
			const response = await request(app).post('/db-migrations/').attach('migrationFile', testFilePath).expect(401);

			expect(response.body.success).toBe(false);
		});

		it('should reject upload without file', async () => {
			const response = await request(app)
				.post('/db-migrations/')
				.set('x-migration-id', 'sandesh-db-role')
				.set('x-migration-password', 'Admin@123')
				.expect(400);

			expect(response.body.success).toBe(false);
		});
	});
});

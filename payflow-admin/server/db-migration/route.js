const fs = require('fs');
const path = require('path');

const { Router } = require('express');
const multer = require('multer');

const {
	uploadMigrationFile,
	listMigrationFiles,
	downloadMigrationFile,
	runMigration,
	refundMigration,
	deleteMigrationFile
} = require('./controller.js');
const { authenticateDbMigration } = require('./middleware.js');

const router = Router();

// const storage = multer.diskStorage({
// 	destination: (req, file, cb) => {
// 		const folderName = req.query.folderName || 'default';

// 		const uploadDir = path.join(__dirname, '../../db_migration_data', folderName);

// 		if (!fs.existsSync(uploadDir)) {
// 			fs.mkdirSync(uploadDir, { recursive: true });
// 		}

// 		req.folderName = folderName;

// 		cb(null, uploadDir);
// 	},

// 	filename: (req, file, cb) => {
// 		const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
// 		const extension = path.extname(file.originalname);
// 		const baseName = path.basename(file.originalname, extension);
// 		cb(null, `${baseName}_${timestamp}${extension}`);
// 	},
// });

// const fileFilter = (req, file, cb) => {
// 	const allowedTypes = ['.json', '.csv'];
// 	const fileExtension = path.extname(file.originalname).toLowerCase();

// 	if (allowedTypes.includes(fileExtension)) {
// 		cb(null, true);
// 	} else {
// 		cb(new Error('Only JSON and CSV files are allowed'), false);
// 	}
// };

// const upload = multer({
// 	storage,
// 	fileFilter,
// 	limits: {
// 		fileSize: 10 * 1024 * 1024, // 10MB
// 	},
// });

// // Add error handling middleware for multer
// const handleMulterError = (error, req, res, next) => {
//     if (error instanceof multer.MulterError) {
//         if (error.code === 'LIMIT_FILE_SIZE') {
//             return res.status(400).json({ error: 'File too large. Maximum size is 10MB.' });
//         }
//         if (error.code === 'LIMIT_UNEXPECTED_FILE') {
//             return res.status(400).json({ error: 'Unexpected field name.' });
//         }
//     }
    
//     if (error.message === 'Only JSON and CSV files are allowed') {
//         return res.status(400).json({ error: error.message });
//     }
    
//     // Handle "Unexpected end of form" and other busboy errors
//     if (error.message.includes('Unexpected end of form') || error.code === 'LIMIT_PART_COUNT') {
//         return res.status(400).json({ 
//             error: 'Invalid form data. Please ensure the file is properly attached and the request is complete.' 
//         });
//     }
    
//     next(error);
// };

// router.post('/', authenticateDbMigration, upload.single('migrationFile'), (req, res, next) => {
// 	 if (error) {
//             return handleMulterError(error, req, res, next);
//         }
        
//         // Check if file was actually uploaded
//         if (!req.file) {
//             return res.status(400).json({ error: 'No file uploaded. Please attach a migration file.' });
//         }
        
//         console.log('+++++++++++++++++++++++++++++in route+++++++++++++++++++++++++++++++');
//         uploadMigrationFile(req, res, next);
// });

// Helper function to validate file type
const validateFileType = (filename) => {
    const allowedTypes = ['.json', '.csv'];
    const fileExtension = path.extname(filename).toLowerCase();
    return allowedTypes.includes(fileExtension);
};

// Helper function to create upload directory.
// folderName is user-supplied; strip path separators/traversal and assert the
// resolved directory stays inside the migration base dir.
const MIGRATION_BASE_DIR = path.resolve(__dirname, '../../db_migration_data');
const ensureUploadDir = (folderName) => {
    const safeFolder = path.basename(folderName || 'default');
    const uploadDir = path.resolve(MIGRATION_BASE_DIR, safeFolder);
    if (uploadDir !== MIGRATION_BASE_DIR && !uploadDir.startsWith(MIGRATION_BASE_DIR + path.sep)) {
        throw new Error('Invalid folder: path traversal detected');
    }
    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }
    return uploadDir;
};

router.post('/', authenticateDbMigration, (req, res, next) => {
    try {
        // Check if files were uploaded
        if (!req.files || !req.files.migrationFile) {
            return res.status(400).json({ error: 'No file uploaded. Please attach a migration file.' });
        }

        const uploadedFile = req.files.migrationFile;
        const folderName = req.query.folderName || 'default';

        // Validate file type
        if (!validateFileType(uploadedFile.name)) {
            return res.status(400).json({ error: 'Only JSON and CSV files are allowed' });
        }

        // Check file size (500MB limit)
        const maxSize = 500 * 1024 * 1024; // 500MB
        if (uploadedFile.size > maxSize) {
            return res.status(400).json({ error: 'File too large. Maximum size is 500MB.' });
        }

        // Create upload directory
        const uploadDir = ensureUploadDir(folderName);

        // Generate filename with timestamp
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const extension = path.extname(uploadedFile.name);
        const baseName = path.basename(uploadedFile.name, extension);
        const filename = `${baseName}_${timestamp}${extension}`;
        const filepath = path.join(uploadDir, filename);

        // Move file to destination
        uploadedFile.mv(filepath, (err) => {
            if (err) {
                console.error('File upload error:', err);
                return res.status(500).json({ error: 'Failed to save file' });
            }

            // Add file info to request object for controller
            req.file = {
                filename: filename,
                path: filepath,
                originalname: uploadedFile.name,
                mimetype: uploadedFile.mimetype,
                size: uploadedFile.size
            };
            req.folderName = folderName;

            console.log('+++++++++++++++++++++++++++++in route+++++++++++++++++++++++++++++++');
            uploadMigrationFile(req, res, next);
        });

    } catch (error) {
        console.error('Upload route error:', error);
        res.status(500).json({ error: 'Internal server error during file upload' });
    }
});

// Run migration on uploaded files
router.post('/run', authenticateDbMigration, runMigration);

// List all files in db_migration_data directory
router.get('/files', authenticateDbMigration, listMigrationFiles);

// Download a specific file by filename
router.post('/download', authenticateDbMigration, downloadMigrationFile);

router.post('/refund', authenticateDbMigration, refundMigration);

router.delete('/delete', authenticateDbMigration, deleteMigrationFile);

module.exports = router;

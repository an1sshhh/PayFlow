const mongoose = require('mongoose');

const securityConfigSchema = new mongoose.Schema(
	{
		configName: {
			type: String,
			required: true,
			unique: true,
			default: 'active', // Identifier for the currently active configuration
		},
		allowedOrigins: {
			type: [String],
			default: [
				'http://localhost:3000', // Sensible default
				'http://localhost:3001', // Sensible default
			],
		},
		csp: {
			scriptSrc: {
				type: [String],
				default: ["'self'", 'https://code.jquery.com'],
			},
			styleSrc: {
				type: [String],
				default: ["'self'", 'https://fonts.googleapis.com'],
			},
			imgSrc: {
				type: [String],
				default: ["'self'", 'data:'],
			},
			fontSrc: {
				type: [String],
				default: ["'self'", 'https://fonts.gstatic.com'],
			},
			connectSrc: {
				type: [String],
				default: ["'self'"],
			},
			// Add other CSP directives here if needed, e.g., frameSrc, mediaSrc
		},
		// You can add other security-related configurations here
		// For example: rateLimitOptions, hppOptions etc.
	},
	{ timestamps: true }
);

module.exports = mongoose.model('SecurityConfig', securityConfigSchema);

const fs = require('fs');
const path = require('path');

const express = require('express');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');

const BASE_FILE = path.join(__dirname, 'openapi.yaml');
const PATHS_DIR = path.join(__dirname, 'paths');

const COMPONENT_SECTIONS = ['schemas', 'parameters', 'responses', 'requestBodies', 'headers', 'examples'];

function mergeSection(target, source, label, file) {
	for (const [name, value] of Object.entries(source || {})) {
		if (Object.prototype.hasOwnProperty.call(target, name)) {
			throw new Error(`OpenAPI: duplicate ${label} "${name}" in ${file}`);
		}
		target[name] = value;
	}
}

/**
 * Builds the OpenAPI document: src/docs/openapi.yaml (base: info, security schemes, shared
 * envelope schemas) merged with every src/docs/paths/<module>.yaml.
 *
 * A module file may contain:
 *   tags:        [{ name, description }]
 *   paths:       { '/core/payments': { get: ... } }        full paths, including the mount
 *   components:  { schemas | parameters | responses | requestBodies | headers | examples }
 *
 * A path or component name that is defined twice is an error (the boot fails) - prefix component
 * names with the module's resource (PaymentCreateRequest, RoutingRule ...).
 *
 * @returns {object} the merged OpenAPI document
 */
function buildOpenApiDocument() {
	const document = YAML.parse(fs.readFileSync(BASE_FILE, 'utf8'));
	document.paths = document.paths || {};
	document.tags = document.tags || [];
	document.components = document.components || {};

	const files = fs.existsSync(PATHS_DIR)
		? fs
				.readdirSync(PATHS_DIR)
				.filter((file) => file.endsWith('.yaml') || file.endsWith('.yml'))
				.sort()
		: [];

	for (const file of files) {
		const fragment = YAML.parse(fs.readFileSync(path.join(PATHS_DIR, file), 'utf8')) || {};
		mergeSection(document.paths, fragment.paths, 'path', file);
		for (const tag of fragment.tags || []) {
			if (!document.tags.some((existing) => existing.name === tag.name)) document.tags.push(tag);
		}
		for (const section of COMPONENT_SECTIONS) {
			if (!fragment.components?.[section]) continue;
			document.components[section] = document.components[section] || {};
			mergeSection(document.components[section], fragment.components[section], `components.${section}`, file);
		}
	}
	return document;
}

/**
 * Router serving the API documentation:
 *   GET /docs               Swagger UI
 *   GET /docs/openapi.json  the merged OpenAPI document
 * The document is built once, when the app is created.
 */
function createDocsRouter() {
	const document = buildOpenApiDocument();
	const router = express.Router();
	router.get('/openapi.json', (req, res) => res.json(document));
	router.use(
		'/',
		swaggerUi.serve,
		swaggerUi.setup(document, { customSiteTitle: 'PayFlow API', swaggerOptions: { persistAuthorization: true } })
	);
	return router;
}

module.exports = { buildOpenApiDocument, createDocsRouter };

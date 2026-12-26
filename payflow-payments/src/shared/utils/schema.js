
function formatZodErrors(error) {
	return {
		status: false,
		message: 'Invalid request',
		errors: error.errors.map((issue) => {
			const baseError = {
				message: issue.message,
				path: issue.path,
				type: issue.code,
			};

			// Add context based on the error type
			if (issue.code === 'invalid_type') {
				baseError.context = {
					label: issue.path.join('.'),
					value: issue.received,
					key: issue.path[issue.path.length - 1] || issue.path.join('.'),
				};
			} else {
				baseError.context = {
					label: issue.path.join('.'),
					key: issue.path[issue.path.length - 1] || issue.path.join('.'),
				};
			}

			return baseError;
		}),
	};
}

module.exports = { formatZodErrors };

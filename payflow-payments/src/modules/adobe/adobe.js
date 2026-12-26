module.exports.deepMergeObject = async function (targetObject = {}, sourceObject = {}) {
	// clone the source and target objects to avoid the mutation
	const copyTargetObject = JSON.parse(JSON.stringify(targetObject));
	const copySourceObject = JSON.parse(JSON.stringify(sourceObject));

	// Iterating through all the keys of source object
	Object.keys(copySourceObject).forEach((key) => {
		if (typeof copySourceObject[key] === 'object' && !Array.isArray(copySourceObject[key])) {
			// If property has nested object, call the function recursively
			copyTargetObject[key] = deepMergeObjectRec(copyTargetObject[key], copySourceObject[key]);
		} else {
			// else merge the object source to target
			copyTargetObject[key] = copySourceObject[key];
		}
	});

	return copyTargetObject;
};

function deepMergeObjectRec(targetObject = {}, sourceObject = {}) {
	// clone the source and target objects to avoid the mutation
	const copyTargetObject = JSON.parse(JSON.stringify(targetObject));
	const copySourceObject = JSON.parse(JSON.stringify(sourceObject));

	// Iterating through all the keys of source object
	Object.keys(copySourceObject).forEach((key) => {
		if (typeof copySourceObject[key] === 'object' && !Array.isArray(copySourceObject[key])) {
			// If property has nested object, call the function recursively
			copyTargetObject[key] = deepMergeObjectRec(copyTargetObject[key], copySourceObject[key]);
		} else {
			// else merge the object source to target
			copyTargetObject[key] = copySourceObject[key];
		}
	});

	return copyTargetObject;
}

module.exports.pageInteractions = async function (pageInfo, eventInfo, userInfo, errorInfo) {
	try {
		let data = {
			page: {
				pageInfo: {
					pageName: pageInfo.pageName,
					siteSection: pageInfo.siteSection,
					language: pageInfo.language,
					projectName: 'Hotel',
					journeyFlow: pageInfo.journeyFlow,
				},
				eventInfo: {
					outboundLinkName: eventInfo.outboundLinkName,
					outboundLinkURL: eventInfo.outboundLinkURL,
				},
			},
		};
		if (errorInfo) {
			data.page.error = {
				id: errorInfo?.id || '',
				type: errorInfo?.type || '',
				url: errorInfo?.url || '',
				source: errorInfo?.source || '',
				message: errorInfo?.message || '',
				statusMessage: errorInfo?.statusMessage || '',
				statusCode: errorInfo?.statusCode || '',
			};
		}
		return data;
	} catch (error) {
		console.log('adobe err:', error);
	}
};

module.exports.errorPopUp = async function (errorInfo) {
	try {
		let data = {
			interactionType: 'Pop Up shown',
			page: {
				eventInfo: {
					// interactionType:errorInfo.interactionType,
					name: errorInfo.name,
					position: errorInfo.position,
					component: errorInfo?.component || '',
				},
			},
		};
		return data;
	} catch (error) {
		console.log('adobe err:', error);
	}
};

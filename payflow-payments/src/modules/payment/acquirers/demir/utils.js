const crypto = require('crypto');

const HASH_ALGORITHMS = {
	SHA_1: 'SHA-1',
	SHA_256: 'SHA-256',
	SHA_512: 'SHA-512',
};

const VERSIONS = {
	ver1: 'ver1',
	ver2: 'ver2',
	ver3: 'ver3',
};

const REQUIREMENTS = {
	ver1: {
		algorithm: HASH_ALGORITHMS.SHA_1,
		filter: {
			type: 'include',
			list: [
				'merchantid',
				'clientid',
				'oid',
				'orderid',
				'ordernumber',
				'amount',
				'total',
				'okurl',
				'failurl',
				'islemtipi',
				'type',
				'trantype',
				'taksit',
				'instalment',
				'installment',
				'rnd',
				'merchantsafeauthtype',
				'merchantsafekey',
				'callbackurl',
			],
		},
	},
	ver2: {
		algorithm: HASH_ALGORITHMS.SHA_512,
		filter: {
			type: 'include',
			list: [
				'merchantid',
				'clientid',
				'oid',
				'orderid',
				'ordernumber',
				'amount',
				'total',
				'okurl',
				'failurl',
				'islemtipi',
				'type',
				'trantype',
				'taksit',
				'instalment',
				'installment',
				'rnd',
				'merchantsafeauthtype',
				'merchantsafekey',
				'callbackurl',
				'currency',
			],
		},
	},
	ver3: {
		algorithm: HASH_ALGORITHMS.SHA_512,
		filter: {
			type: 'exclude',
			list: ['hash', 'encoding', '_'],
		},
	},
};

async function init(data) {
	const selectedVersion = VERSIONS.ver3;
	const versionRequirements = REQUIREMENTS[selectedVersion];
	// Convert the input object to an array of [key, value] pairs
	let formDataArray = Object.entries(data);
	let filteredData = getFilteredData(formDataArray, selectedVersion);
	let keyword = createKeyword(filteredData, selectedVersion);
	const shaHash = await createHash(keyword, versionRequirements.algorithm);
	const hashBase64 = hexToBase64(shaHash);
	data.hash = hashBase64;
	// Sort all keys in alphabetical order and return the sorted object
	const sortedData = Object.keys(data)
		.sort((a, b) => a.localeCompare(b))
		.reduce((obj, key) => {
			obj[key] = data[key];
			return obj;
		}, {});
	return sortedData;
	// return data;
}

function getFilteredData(data, version) {
	let filteredData;
	if (version === VERSIONS.ver3) {
		filteredData = data.filter(filterFormFields).sort(sortFilter);
	} else {
		filteredData = sortWithRequirementsList(data, version);
	}
	// Find 'storeKey' (with capital K) in the original data array
	const storeKeyEntry = data.find(([key]) => key === 'storeKey');
	if (storeKeyEntry) {
		// Push as ['storekey', value] (with small k) to the end of filteredData
		filteredData.push(['storekey', storeKeyEntry[1]]);
	}
	return filteredData;
}

function filterFormFields([fieldName, _]) {
	const selectedVersion = VERSIONS.ver3;

	const filterValue = REQUIREMENTS[selectedVersion].filter.list.indexOf(fieldName.toLowerCase());
	switch (REQUIREMENTS[selectedVersion].filter.type) {
		case 'include':
			return filterValue > -1;
		case 'exclude':
			return filterValue == -1;
		default:
			return true;
	}
}

function sortFilter(after, before) {
	if (after[0].toUpperCase() < before[0].toUpperCase()) {
		return -1;
	}
	if (after[0].toUpperCase() > before[0].toUpperCase()) {
		return 1;
	}
	return 0;
}

function sortWithRequirementsList(data, version) {
	const filterList = REQUIREMENTS[version].filter.list;
	let arr = [];
	for (const item of filterList) {
		const filteredItem = data.filter((x) => x[0].toLowerCase() == item.toLowerCase());
		if (filteredItem.length) {
			arr.push(data[data.indexOf(filteredItem[0])]);
		}
	}
	return arr;
}

function createKeyword(filteredData, version) {
	if (version === VERSIONS.ver1) {
		return filteredData.map(([_, value]) => value).join('');
	}
	return filteredData
		.map(([_, value]) => {
			return fixInputValue(value);
		})
		.join('|');
}

function fixInputValue(value) {
	let clearedStr = '';
	let rawValue = String.raw`${value}`;
	for (const char of rawValue) {
		if (char.charCodeAt() == 124) {
			// pipe operator -> |
			clearedStr += String.fromCharCode(92, 124);
		} else if (char.charCodeAt() == 92) {
			// backslash operator -> \
			clearedStr += String.fromCharCode(92, 92);
		} else clearedStr += char;
	}
	return clearedStr;
}

async function createHash(keyword, encryptAlgoritm = HASH_ALGORITHMS.SHA_1) {
	// Map Web Crypto algorithm names to Node.js crypto names
	const algoMap = {
		'SHA-1': 'sha1',
		'SHA-256': 'sha256',
		'SHA-512': 'sha512',
	};
	const algo = algoMap[encryptAlgoritm] || 'sha1';
	const hash = crypto.createHash(algo).update(keyword, 'utf8').digest('hex');
	return hash;
}

function hexToBase64(hexstring) {
	const bytes = hexstring.match(/\w{2}/g).map(function (a) {
		return parseInt(a, 16);
	});
	return Buffer.from(bytes).toString('base64');
}

module.exports = {
	init,
};

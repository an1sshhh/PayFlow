let exec = require('child_process').exec;
let fs = require('fs');
let net = require('net');
let path = require('path');

fs.existsSync = fs.existsSync || path.existsSync;

let async = require('async');

let fsWatcher = require('./fsWatcher');
let utils = require('./utils');

let watcherName = 'dataWatcher';

let geodatadir;

if (typeof global.geodatadir === 'undefined') {
	// The data sits at geoip/data when running from source, but the production
	// build bundles this file into dist/index.js, where __dirname is dist/ and the
	// data is copied to dist/geoip/data (see copy-assets in package.json).
	const candidates = [
		path.join(__dirname, '/../data/'),
		path.join(__dirname, 'geoip', 'data'),
		path.join(process.cwd(), 'geoip', 'data'),
	];
	geodatadir = candidates.find((dir) => fs.existsSync(path.join(dir, 'geoip-country.dat'))) || candidates[0];
} else {
	geodatadir = global.geodatadir;
}

let dataFiles = {
	city: path.join(geodatadir, 'geoip-city.dat'),
	city6: path.join(geodatadir, 'geoip-city6.dat'),
	cityNames: path.join(geodatadir, 'geoip-city-names.dat'),
	country: path.join(geodatadir, 'geoip-country.dat'),
	country6: path.join(geodatadir, 'geoip-country6.dat'),
};
let privateRange4 = [
	[utils.aton4('10.0.0.0'), utils.aton4('10.255.255.255')], //NOSONAR
	[utils.aton4('172.16.0.0'), utils.aton4('172.31.255.255')], //NOSONAR
	[utils.aton4('192.168.0.0'), utils.aton4('192.168.255.255')], //NOSONAR
];

let cache4 = {
	firstIP: null,
	lastIP: null,
	lastLine: 0,
	locationBuffer: null,
	locationRecordSize: 64,
	mainBuffer: null,
	recordSize: 12,
};

let cache6 = {
	firstIP: null,
	lastIP: null,
	lastLine: 0,
	mainBuffer: null,
	recordSize: 58,
};

let RECORD_SIZE = 10;
let RECORD_SIZE6 = 34;

function isPrivateIP(ip) {
	for (const range of privateRange4) {
		if (ip >= range[0] && ip <= range[1]) {
			return true;
		}
	}
	return false;
}

function lookup4(ip) {
	let fline = 0;
	let floor = cache4.lastIP;
	let cline = cache4.lastLine;
	let ceil = cache4.firstIP; //NOSONAR
	let line;

	let buffer = cache4.mainBuffer;
	let recordSize = cache4.recordSize;

	let geodata = {
		range: '',
		country: '',
	};

	// outside IPv4 range
	if (ip > cache4.lastIP || ip < cache4.firstIP) {
		return null;
	}

	// private IP
	if (isPrivateIP(ip)) {
		return null;
	}

	do {
		line = Math.round((cline - fline) / 2) + fline;
		floor = buffer.readUInt32BE(line * recordSize);
		ceil = buffer.readUInt32BE(line * recordSize + 4);

		if (floor <= ip && ceil >= ip) {
			geodata.range = [floor, ceil];
			geodata.country = buffer.toString('utf8', line * recordSize + 8, line * recordSize + 10);
			return geodata;
		} else if (fline === cline) {
			return null;
		} else if (fline === cline - 1) {
			if (line === fline) {
				fline = cline;
			} else {
				cline = fline;
			}
		} else if (floor > ip) {
			cline = line;
		} else if (ceil < ip) {
			fline = line;
		}
	} while (1);
}

function lookup6(ip) {
	let buffer = cache6.mainBuffer;
	let recordSize = cache6.recordSize;

	let geodata = {
		range: '',
		country: '',
	};

	// XXX We only use the first 8 bytes of an IPv6 address
	// This identifies the network, but not the host within
	// the network.  Unless at some point of time we have a
	// global peace treaty and single subnets span multiple
	// countries, this should not be a problem.
	function readip(line, offset) {
		let ip = [];

		for (let ii = 0; ii < 2; ii++) {
			ip.push(buffer.readUInt32BE(line * recordSize + offset * 16 + ii * 4));
		}

		return ip;
	}

	cache6.lastIP = readip(cache6.lastLine, 1);
	cache6.firstIP = readip(0, 0);

	let fline = 0;
	let floor = cache6.lastIP;
	let cline = cache6.lastLine;
	let ceil = cache6.firstIP; //NOSONAR
	let line;

	if (utils.cmp6(ip, cache6.lastIP) > 0 || utils.cmp6(ip, cache6.firstIP) < 0) {
		return null;
	}

	do {
		line = Math.round((cline - fline) / 2) + fline;
		floor = readip(line, 0);
		ceil = readip(line, 1);

		if (utils.cmp6(floor, ip) <= 0 && utils.cmp6(ceil, ip) >= 0) {
			geodata.range = [floor, ceil];
			geodata.country = buffer.toString('utf8', line * recordSize + 32, line * recordSize + 34).replace(/\x00.*/, ''); //NOSONAR

			// We do not currently have detailed region/city info for IPv6, but finally have coords
			return geodata;
		} else if (fline === cline) {
			return null;
		} else if (fline === cline - 1) {
			if (line === fline) {
				fline = cline;
			} else {
				cline = fline;
			}
		} else if (utils.cmp6(floor, ip) > 0) {
			cline = line;
		} else if (utils.cmp6(ceil, ip) < 0) {
			fline = line;
		}
	} while (1);
}

function get4mapped(ip) {
	let ipv6 = ip.toUpperCase();
	let v6prefixes = ['0:0:0:0:0:FFFF:', '::FFFF:'];
	for (const v6prefix of v6prefixes) {
		if (ipv6.indexOf(v6prefix) === 0) {
			return ipv6.substring(v6prefix.length);
		}
	}
	return null;
}

function openCountryFile(asyncCache, callback) {
	fs.open(dataFiles.country, 'r', function (err, file) {
		if (err) {
			return callback(err);
		}

		fs.fstat(file, function (err, stats) {
			if (err) {
				return callback(err);
			}

			asyncCache.recordSize = RECORD_SIZE;
			callback(null, file, stats.size);
		});
	});
}

function openCountryFile6(asyncCache6, callback) {
	fs.open(dataFiles.country6, 'r', function (err, file) {
		if (err) {
			return callback(err);
		}

		fs.fstat(file, function (err, stats) {
			if (err) {
				return callback(err);
			}

			asyncCache6.recordSize = RECORD_SIZE6;
			callback(null, file, stats.size);
		});
	});
}

function preload(callback) {
	let datFile;
	let datSize;
	let asyncCache = {
		firstIP: null,
		lastIP: null,
		lastLine: 0,
		locationBuffer: null,
		locationRecordSize: 64,
		mainBuffer: null,
		recordSize: 12,
	};

	//when the preload function receives a callback, do the task asynchronously
	if (typeof arguments[0] === 'function') {
		async.series([
			function (cb) {
				async.series(
					[
						function (cb2) {
							fs.open(dataFiles.cityNames, 'r', function (err, file) {
								datFile = file;
								cb2(err);
							});
						},
						function (cb2) {
							fs.fstat(datFile, function (err, stats) {
								datSize = stats.size;
								asyncCache.locationBuffer = Buffer.alloc(datSize);
								cb2(err);
							});
						},
						function (cb2) {
							fs.read(datFile, asyncCache.locationBuffer, 0, datSize, 0, cb2);
						},
						function (cb2) {
							fs.close(datFile, cb2);
						},
						function (cb2) {
							fs.open(dataFiles.city, 'r', function (err, file) {
								datFile = file;
								cb2(err);
							});
						},
						function (cb2) {
							fs.fstat(datFile, function (err, stats) {
								datSize = stats.size;
								cb2(err);
							});
						},
					],
					function (err) {
						if (err) {
							if (err.code !== 'ENOENT' && err.code !== 'EBADF') {
								throw err;
							}

							openCountryFile(asyncCache, function (err, file, size) {
								if (err) {
									return cb(err);
								}
								datFile = file;
								datSize = size;
								cb();
							});
						} else {
							cb();
						}
					}
				);
			},
			function () {
				asyncCache.mainBuffer = Buffer.alloc ? Buffer.alloc(datSize) : Buffer.from(new ArrayBuffer(datSize));

				async.series(
					[
						function (cb2) {
							fs.read(datFile, asyncCache.mainBuffer, 0, datSize, 0, cb2);
						},
						function (cb2) {
							fs.close(datFile, cb2);
						},
					],
					function (err) {
						if (err) {
							//keep old cache
						} else {
							asyncCache.lastLine = datSize / asyncCache.recordSize - 1;
							asyncCache.lastIP = asyncCache.mainBuffer.readUInt32BE(asyncCache.lastLine * asyncCache.recordSize + 4);
							cache4 = asyncCache;
						}
						callback(err);
					}
				);
			},
		]);
	} else {
		datFile = fs.openSync(dataFiles.country, 'r');
		datSize = fs.fstatSync(datFile).size;
		cache4.recordSize = RECORD_SIZE;

		cache4.mainBuffer = Buffer.alloc(datSize);
		fs.readSync(datFile, cache4.mainBuffer, 0, datSize, 0);

		fs.closeSync(datFile);

		cache4.lastLine = datSize / cache4.recordSize - 1;
		cache4.lastIP = cache4.mainBuffer.readUInt32BE(cache4.lastLine * cache4.recordSize + 4);
		cache4.firstIP = cache4.mainBuffer.readUInt32BE(0);
	}
}

function preload6(callback) {
	let datFile;
	let datSize;
	let asyncCache6 = {
		firstIP: null,
		lastIP: null,
		lastLine: 0,
		mainBuffer: null,
		recordSize: 58,
	};

	//when the preload function receives a callback, do the task asynchronously
	if (typeof arguments[0] === 'function') {
		async.series([
			function (cb) {
				async.series(
					[
						function (cb2) {
							fs.open(dataFiles.city6, 'r', function (err, file) {
								datFile = file;
								cb2(err);
							});
						},
						function (cb2) {
							fs.fstat(datFile, function (err, stats) {
								datSize = stats.size;
								cb2(err);
							});
						},
					],
					function (err) {
						if (err) {
							if (err.code !== 'ENOENT' && err.code !== 'EBADF') {
								throw err;
							}

							openCountryFile6(asyncCache6, function (err, file, size) {
								if (err) {
									return cb(err);
								}
								datFile = file;
								datSize = size;
								cb();
							});
						} else {
							cb();
						}
					}
				);
			},
			function () {
				asyncCache6.mainBuffer = Buffer.alloc ? Buffer.alloc(datSize) : Buffer.from(new ArrayBuffer(datSize));

				async.series(
					[
						function (cb2) {
							fs.read(datFile, asyncCache6.mainBuffer, 0, datSize, 0, cb2);
						},
						function (cb2) {
							fs.close(datFile, cb2);
						},
					],
					function (err) {
						if (err) {
							//keep old cache
						} else {
							asyncCache6.lastLine = datSize / asyncCache6.recordSize - 1;
							cache6 = asyncCache6;
						}
						callback(err);
					}
				);
			},
		]);
	} else {
		datFile = fs.openSync(dataFiles.country6, 'r');
		datSize = fs.fstatSync(datFile).size;
		cache6.recordSize = RECORD_SIZE6;

		cache6.mainBuffer = Buffer.alloc(datSize);
		fs.readSync(datFile, cache6.mainBuffer, 0, datSize, 0);

		fs.closeSync(datFile);

		cache6.lastLine = datSize / cache6.recordSize - 1;
	}
}

module.exports = {
	cmp: utils.cmp,

	lookup: function (ip) {
		if (!ip) {
			return null;
		} else if (typeof ip === 'number') {
			return lookup4(ip);
		} else if (net.isIP(ip) === 4) {
			return lookup4(utils.aton4(ip));
		} else if (net.isIP(ip) === 6) {
			let ipv4 = get4mapped(ip);
			if (ipv4) {
				return lookup4(utils.aton4(ipv4));
			} else {
				return lookup6(utils.aton6(ip));
			}
		}

		return null;
	},

	pretty: function (n) {
		if (typeof n === 'string') {
			return n;
		} else if (typeof n === 'number') {
			return utils.ntoa4(n);
		} else if (n instanceof Array) {
			return utils.ntoa6(n);
		}

		return n;
	},

	/**
	 * @param {string} [license_key]
	 * 		Without license_key, you need to set GEOLITE2_LICENSE_KEY as environmental variable
	 * @param {function} [callback]
	 */
	updateDatabase(license_key, callback) {
		const { execFile } = require('child_process');
		let scriptPath = path.join(__dirname, '..', 'scripts', 'updatedb.js');
		let options = { encoding: 'utf-8' };

		if (typeof license_key === 'function') {
			callback = license_key;
			license_key = null;
		}

		// Validate and sanitize license_key if provided
		if (license_key) {
			// License keys typically contain only alphanumeric characters and underscores
			// Add validation to prevent command injection
			if (typeof license_key !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(license_key)) {
				const error = new Error('Invalid license key format');
				if (callback) {
					return callback(error);
				}
				throw error;
			}
			options.env = { ...process.env, GEOLITE2_LICENSE_KEY: license_key };
		}

		if (!callback) {
			callback = function () { };
		}

		// Use execFile instead of exec to prevent command injection
		execFile(process.execPath, [scriptPath], options, function (error, stdout, stderr) {
			if (error) {
				return callback(error, stdout, stderr);
			}
			//Reload data
			async.series(
				[
					function (cb) {
						preload(cb);
					},
					function (cb) {
						preload6(cb);
					},
				],
				callback
			);
		});
	},

	// Start watching for data updates. The watcher waits one minute for file transfer to
	// completete before triggering the callback.
	startWatchingDataUpdate: function (callback) {
		fsWatcher.makeFsWatchFilter(watcherName, geodatadir, 60 * 1000, function () {
			//Reload data
			async.series(
				[
					function (cb) {
						preload(cb);
					},
					function (cb) {
						preload6(cb);
					},
				],
				callback
			);
		});
	},

	// Stop watching for data updates.
	stopWatchingDataUpdate: function () {
		fsWatcher.stopWatching(watcherName);
	},
};

// Load the country data once at startup. Without it every lookup() returns null
// and every IP-country check (Block User Country, Issuer Country, risk score)
// silently allows the request.
try {
	preload();
	preload6();
} catch (err) {
	console.error(`[geoip] country data not loaded from ${geodatadir}: ${err.message}`);
}

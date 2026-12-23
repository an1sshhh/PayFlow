/**
 * ISO-3166-1 alpha-2 country codes (officially assigned), used to validate the `country` of a BIN
 * range. COUNTRY_NAME_ALIASES maps common English country names (lower-case, as written in a BIN
 * CSV upload) to their code; anything else must be the two-letter code itself.
 */
const COUNTRY_CODES = Object.freeze(
	(
		'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
		'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
		'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
		'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
		'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
		'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
		'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
	).split(' ')
);

const COUNTRY_CODE_SET = new Set(COUNTRY_CODES);

const COUNTRY_NAME_ALIASES = Object.freeze({
	india: 'IN',
	'united arab emirates': 'AE',
	uae: 'AE',
	'saudi arabia': 'SA',
	'kingdom of saudi arabia': 'SA',
	ksa: 'SA',
	qatar: 'QA',
	oman: 'OM',
	kuwait: 'KW',
	bahrain: 'BH',
	jordan: 'JO',
	egypt: 'EG',
	singapore: 'SG',
	malaysia: 'MY',
	indonesia: 'ID',
	thailand: 'TH',
	philippines: 'PH',
	vietnam: 'VN',
	'viet nam': 'VN',
	'sri lanka': 'LK',
	bangladesh: 'BD',
	nepal: 'NP',
	bhutan: 'BT',
	maldives: 'MV',
	pakistan: 'PK',
	china: 'CN',
	'hong kong': 'HK',
	japan: 'JP',
	'south korea': 'KR',
	korea: 'KR',
	'republic of korea': 'KR',
	taiwan: 'TW',
	australia: 'AU',
	'new zealand': 'NZ',
	'united states': 'US',
	'united states of america': 'US',
	usa: 'US',
	us: 'US',
	canada: 'CA',
	mexico: 'MX',
	brazil: 'BR',
	'united kingdom': 'GB',
	uk: 'GB',
	'great britain': 'GB',
	ireland: 'IE',
	germany: 'DE',
	france: 'FR',
	italy: 'IT',
	spain: 'ES',
	portugal: 'PT',
	netherlands: 'NL',
	belgium: 'BE',
	switzerland: 'CH',
	austria: 'AT',
	sweden: 'SE',
	norway: 'NO',
	denmark: 'DK',
	finland: 'FI',
	poland: 'PL',
	russia: 'RU',
	'russian federation': 'RU',
	turkey: 'TR',
	turkiye: 'TR',
	israel: 'IL',
	'south africa': 'ZA',
	kenya: 'KE',
	nigeria: 'NG',
	morocco: 'MA',
});

/**
 * @param {string} value a two-letter code (any case) or a common English country name
 * @returns {string|null} the ISO-3166 alpha-2 code, or null when the value is neither
 */
function toCountryCode(value) {
	const trimmed = String(value ?? '')
		.trim()
		.replace(/\s+/g, ' ');
	if (trimmed === '') return null;
	if (/^[A-Za-z]{2}$/.test(trimmed) && COUNTRY_CODE_SET.has(trimmed.toUpperCase())) return trimmed.toUpperCase();
	return COUNTRY_NAME_ALIASES[trimmed.toLowerCase()] ?? null;
}

/** @returns {boolean} true for an assigned ISO-3166 alpha-2 code (upper-case) */
function isCountryCode(value) {
	return COUNTRY_CODE_SET.has(value);
}

module.exports = { COUNTRY_CODES, COUNTRY_NAME_ALIASES, toCountryCode, isCountryCode };

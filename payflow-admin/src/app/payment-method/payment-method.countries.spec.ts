import { COUNTRY_OPTIONS } from './payment-method.countries';

/**
 * A copy of the API's ISO 3166-1 alpha-2 list (payflow-server/src/types/countries.js COUNTRY_CODES, sorted).
 * The BIN form must offer exactly what the API accepts: a code only the panel lists is always
 * refused (400 on country), and a code only the API accepts shows an empty select on edit.
 * Update both lists together.
 */
const API_COUNTRY_CODES = `
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
  BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS
  BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN
  CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE
  EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF
  GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM
  HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM
  JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC
  LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK
  ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA
  NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG
  PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
  SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS
  ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO
  TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI
  VN VU WF WS YE YT ZA ZM ZW
`
  .trim()
  .split(/\s+/);

describe('COUNTRY_OPTIONS', () => {
  it('offers exactly the country codes the API accepts', () => {
    const panel = COUNTRY_OPTIONS.map((option) => option.value);
    expect(API_COUNTRY_CODES).toHaveLength(249);
    expect([...panel].sort()).toEqual(API_COUNTRY_CODES);
  });

  it('lists every code once, with a name', () => {
    const panel = COUNTRY_OPTIONS.map((option) => option.value);
    expect(new Set(panel).size).toBe(panel.length);
    expect(COUNTRY_OPTIONS.every((option) => option.label.trim().length > 0)).toBe(true);
  });
});

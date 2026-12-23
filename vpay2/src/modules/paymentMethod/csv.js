/**
 * A small RFC 4180 CSV reader for the BIN upload: comma separated, fields may be quoted with `"`
 * (a quote inside a quoted field is written `""`; quoted fields may hold commas and line breaks),
 * records end with LF or CRLF, a leading UTF-8 byte order mark is ignored. Blank lines are skipped.
 *
 * It only READS: nothing PayFlow stores from a CSV is ever written back to a spreadsheet, so cells
 * are not escaped against formula injection here. Whoever adds a CSV EXPORT of BIN ranges must
 * prefix cells that start with = + - @ TAB or CR (docs/CONTRACT.md 13.21).
 */

/**
 * @param {string} text the whole file
 * @returns {{ rows: { line: number, cells: string[] }[], error: string|null }} rows in file order
 *          with the line each one starts on; `error` names a malformed file (an unterminated quote,
 *          text right after a closing quote)
 */
function parseCsv(text) {
	const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	const rows = [];
	let cells = [];
	let cell = '';
	let quoted = false; // inside a quoted field
	let afterQuote = false; // a quoted field just closed: only a comma or a line break may follow
	let line = 1;
	let rowLine = 1;

	const endCell = () => {
		cells.push(cell);
		cell = '';
		afterQuote = false;
	};
	const endRow = () => {
		endCell();
		if (!(cells.length === 1 && cells[0].trim() === '')) rows.push({ line: rowLine, cells });
		cells = [];
	};

	for (let i = 0; i < input.length; i++) {
		const char = input[i];
		if (quoted) {
			if (char === '"') {
				if (input[i + 1] === '"') {
					cell += '"';
					i++;
				} else {
					quoted = false;
					afterQuote = true;
				}
			} else {
				if (char === '\n') line++;
				cell += char;
			}
			continue;
		}
		if (char === ',') {
			endCell();
		} else if (char === '\n' || char === '\r') {
			if (char === '\r' && input[i + 1] === '\n') i++;
			endRow();
			line++;
			rowLine = line;
		} else if (afterQuote) {
			if (char !== ' ' && char !== '\t') {
				return { rows: [], error: `line ${line}: unexpected text after a closing quote` };
			}
		} else if (char === '"' && cell.trim() === '') {
			cell = '';
			quoted = true;
		} else {
			cell += char;
		}
	}
	if (quoted) return { rows: [], error: `line ${rowLine}: a quoted field is not closed` };
	if (cell !== '' || cells.length > 0) endRow();
	return { rows, error: null };
}

module.exports = { parseCsv };

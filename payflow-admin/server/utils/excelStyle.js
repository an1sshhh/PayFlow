'use strict';

/**
 * Look of the Excel exports: a purple header row and Arial cells. Values and number formats are not touched.
 *
 * The style objects are shared on purpose: ExcelJS looks a style up by object identity, so a
 * streamed export of many rows does not build one style per cell. Dates have their own object
 * because ExcelJS picks the default date format the first time it sees a style.
 */

const ARIAL = { name: 'Arial', size: 10 };
const BODY = { font: ARIAL };
const DATE_BODY = { font: ARIAL };
const HEADER = {
    font: { ...ARIAL, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF59176B' } },
};

/** Call right after `sheet.columns` is set. */
function styleHeader(sheet) {
    sheet.getRow(1).eachCell((cell) => { cell.style = HEADER; });
}

/** Returns the row, so a streamed one can be committed in the same statement. */
function styleRow(row) {
    row.eachCell((cell) => { cell.style = cell.value instanceof Date ? DATE_BODY : BODY; });
    return row;
}

module.exports = { styleHeader, styleRow };

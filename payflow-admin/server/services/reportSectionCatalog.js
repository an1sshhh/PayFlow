/**
 * Report Section Catalog
 *
 * The report sections a Report Config "section" template can show in the Payment Transaction
 * Report. The ids are also the keys the client renders by (src/app/reports-server/report-sections).
 * Titles match the headings on the dashboard.
 */

'use strict';

const section = (id, label, group, description) => Object.freeze({ id, label, group, description });

const SECTIONS = Object.freeze([
    section('insights', 'Key insights', 'Overview', 'Automatic highlights from the numbers: what is most worth a look first.'),
    section('trend', 'Transaction trend', 'Overview', 'Transactions over time, split by status.'),
    section('heatmap', 'When payments happen', 'Overview', 'Weekday by hour grid of volume, success rate and failures.'),
    section('currency', 'Currency summary', 'Currencies', 'One row per currency: counts, captured and failed value, average ticket.'),
    section('terminal', 'Terminal settlement', 'Terminal settlement', 'Attempted and captured payments per terminal, with the payment-method mix.'),
    section('acquirer', 'Acquirer summary', 'Acquirers', 'Acquirers ranked by transactions, with success rate and captured value.'),
    section('payment', 'Payment type', 'Payment types', 'Transactions by payment type, with where captured payments came from.'),
    section('failure', 'Failure Funnel', 'Failure Funnel', 'Why transactions failed, most frequent first.'),
    section('journey', 'From order to payment', 'Order journey', 'How far orders got: created, initiated, sent to the bank, captured.'),
    section('ticket', 'Ticket sizes', 'Order journey', 'Payments grouped by amount range, with how each size performs.'),
    section('scheme', 'Card networks & types', 'Cards', 'Card networks and types for card transactions that carried BIN data.'),
    section('bin', 'Card BINs', 'Cards', 'Performance by card BIN, issuer, network and type.'),
    section('customers', 'Customer behaviour', 'Customers', 'Unique, repeat and recovered customers (totals only, no personal data).'),
]);

const SECTION_MAP = new Map(SECTIONS.map((s) => [s.id, s]));

const getSection = (id) => SECTION_MAP.get(id);
const hasSection = (id) => SECTION_MAP.has(id);

module.exports = Object.freeze({ SECTIONS, getSection, hasSection });

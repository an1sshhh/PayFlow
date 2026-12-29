/**
 * How the block and allow lists are named and explained. Each `about` says what the payment server does with the
 * list (payflow-payments, modules/payment). Change it when the server changes.
 */
export interface RuleWords {
  /** Plain name, on the page and above the dialog that shows the list. */
  name: string;
  /** Technical name beside it. */
  tech: string;
  about: string;
  /** Above the dialog that adds an entry. */
  add: string;
  /** Above the first column of the list. */
  column: string;
}

const COUNTRY = 'Compared with the country of the customer\'s internet address.';

export const RULE_WORDS: Record<string, RuleWords> = {
  whitelistipaddress: {
    name: 'Server addresses', tech: 'Whitelist IP address', add: 'Add a server address', column: 'IP address',
    about: 'With at least one active address here, requests from every other address are refused. With none, any address is accepted.',
  },
  cardscheme: {
    name: 'Card brands', tech: 'Card scheme', add: 'Add card brands', column: 'Card brand',
    about: 'A blocked brand is refused. As soon as one brand is allowed, only allowed brands are accepted.',
  },
  restrictbinrange: {
    name: 'Card number ranges', tech: 'BIN range', add: 'Add a card number range', column: 'From',
    about: 'Goes by the first digits of the card. A blocked range is refused. If there are only allowed ranges, every other card is refused.',
  },
  allowed_currencies: {
    name: 'Currencies', tech: 'Allowed currencies', add: 'Add currencies', column: 'Currency code',
    about: 'Kept for reference. PayFlow does not check payments against this list yet.',
  },
  restrictcard: {
    name: 'Card numbers', tech: 'Block card number', add: 'Block a card number', column: 'Card number',
    about: 'Payments with these cards are refused.',
  },
  restrictemail: {
    name: 'Email addresses', tech: 'Block email address', add: 'Block an email address', column: 'Email address',
    about: 'Payments from customers with these email addresses are refused.',
  },
  restrictmobilenumber: {
    name: 'Mobile numbers', tech: 'Block mobile number', add: 'Block a mobile number', column: 'Mobile number',
    about: 'Payments from customers with these mobile numbers are refused.',
  },
  restrictupi: {
    name: 'UPI IDs', tech: 'Block UPI / VPA', add: 'Block a UPI ID', column: 'UPI ID',
    about: 'Payments from these UPI IDs are refused.',
  },
  restrictusercountry: {
    name: 'Customer countries', tech: 'Block user country', add: 'Block a customer country', column: 'Country',
    about: `Payments from these countries are refused. ${COUNTRY}`,
  },
  restrictissuercountry: {
    name: 'Issuer countries', tech: 'Block issuer country', add: 'Block an issuer country', column: 'Country',
    about: 'To block a country, use Customer countries. This list is compared with the country of the customer\'s internet address too, not with the country of the card\'s bank.',
  },
  restrictdomain: {
    name: 'Websites', tech: 'Block domains', add: 'Block a website', column: 'Website',
    about: 'Payments that come from these websites are refused.',
  },
  terminalrefund: {
    name: 'Terminals without refunds', tech: 'Block terminal refund', add: 'Block refunds for terminals', column: 'Terminal',
    about: 'Marks terminals whose payments should not be refunded. The payment server does not check this list yet.',
  },
};

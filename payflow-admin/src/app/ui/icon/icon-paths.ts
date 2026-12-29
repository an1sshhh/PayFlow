/**
 * PayFlow icon set. Drawn on a 24 x 24 grid with a 1.5 px round stroke and no fills.
 * Each icon is a list of path data; `circle` and `box` keep the round shapes readable.
 */
const circle = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

const box = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
  `h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;

const dot = (cx: number, cy: number): string => circle(cx, cy, 0.75);

const CIRCLE = circle(12, 12, 9);
const FILE = ['M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z', 'M13.5 3v5.5H19'];
const TRAY = 'M4 15.5V18a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2.5';
const EYE = 'M2.5 12C4.6 8 8 5.75 12 5.75S19.4 8 21.5 12c-2.1 4-5.5 6.25-9.5 6.25S4.6 16 2.5 12z';
const PERSON = [circle(12, 8, 4), 'M4.5 20.5c.6-3.9 3.6-6 7.5-6s6.9 2.1 7.5 6'];
const PHONE = [box(6.5, 2.5, 11, 19, 2.5), 'M10.75 18.5h2.5'];

export const PF_ICONS = {
  // Navigation areas
  dashboard: [box(3.5, 3.5, 7, 9, 1.5), box(13.5, 3.5, 7, 5, 1.5), box(13.5, 11.5, 7, 9, 1.5), box(3.5, 15.5, 7, 5, 1.5)],
  merchant: ['M4.5 10.5V19a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-8.5', 'M4.75 3.5h14.5L21 8.75a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z', 'M9.75 20.5v-5h4.5v5'],
  payments: ['M3.5 8.5h15.5', 'm15.5 5 3.5 3.5-3.5 3.5', 'M20.5 15.5H5', 'M8.5 12 5 15.5 8.5 19'],
  report: [...FILE, 'M9 17v-2.5M12 17v-5M15 17v-3.5'],
  chart: ['M3.5 3.5v15a2 2 0 0 0 2 2h15', 'M8 16.5v-4M12.25 16.5v-8M16.5 16.5V11'],
  trend: ['m3.5 16.5 5.5-5.5 4 4 7.5-7.5', 'M15 7.5h5.5V13'],
  pie: ['M20.2 15.5A9 9 0 1 1 8.5 3.8', 'M12.5 3.5a8 8 0 0 1 8 8h-8z'],
  status: ['M3 12h4l2.75-7 4.5 14L17 12h4'],
  masters: ['m12 3.5 9 4.75-9 4.75-9-4.75z', 'm3 12.25 9 4.75 9-4.75', 'm3 16.25 9 4.75 9-4.75'],
  settings: ['M3.5 7h8M16.5 7h4M3.5 17h4M12.5 17h8', circle(14, 7, 2.5), circle(10, 17, 2.5)],
  routing: [circle(5.5, 12, 2.5), circle(18.5, 5.5, 2.5), circle(18.5, 18.5, 2.5), 'M8 12h2.5c3.5 0 1.5-6.5 5.5-6.5', 'M10.5 12c3.5 0 1.5 6.5 5.5 6.5'],
  bank: ['M3 9.5 12 4l9 5.5z', 'M5.75 12.5v4.5M9.9 12.5v4.5M14.1 12.5v4.5M18.25 12.5v4.5', 'M3.5 20h17'],
  card: [box(2.5, 5, 19, 14, 2.5), 'M2.5 9.75h19', 'M6 15h3.5'],
  wallet: ['M18.5 7.5V6a2 2 0 0 0-2-2h-11a2 2 0 0 0 0 4H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V6', dot(17, 14)],
  coins: [circle(9, 9, 5.5), 'M17.3 10.1A5.5 5.5 0 1 1 10.1 17.3', 'M9 7v4'],
  receipt: ['M5 3.5h14V21l-2.35-1.5L14.3 21 12 19.5 9.7 21l-2.35-1.5L5 21z', 'M9 8.5h6M9 12.5h6'],
  scheduler: [circle(12, 12, 9), 'M12 7v5l3.5 2'],
  template: [box(3.5, 3.5, 17, 17, 2.5), 'M3.5 9h17M9.5 9v11.5'],
  roles: ['M12 3 4.5 5.75V11c0 4.75 3 8 7.5 10 4.5-2 7.5-5.25 7.5-10V5.75z', 'm8.75 11.75 2.35 2.35 4.15-4.35'],
  activity: ['M3.5 12a8.5 8.5 0 1 0 2.75-6.25L3.5 8.25', 'M3.5 3.75v4.5H8', 'M12 7.75V12l3 1.75'],
  terminal: [box(3, 4, 18, 16, 2.5), 'm7 9 3 3-3 3M12.5 15H17'],
  bell: ['M6 9.5a6 6 0 0 1 12 0c0 5.5 2.25 6.75 2.25 6.75H3.75S6 15 6 9.5z', 'M10 19.75a2.25 2.25 0 0 0 4 0'],
  phone: PHONE,

  // Arrows
  'arrow-up': ['M12 20V4.5', 'm5.5 11 6.5-6.5 6.5 6.5'],
  'arrow-down': ['M12 4v15.5', 'm5.5 13 6.5 6.5 6.5-6.5'],
  'arrow-left': ['M20 12H4.5', 'M11 5.5 4.5 12l6.5 6.5'],
  'arrow-right': ['M4 12h15.5', 'm13 5.5 6.5 6.5-6.5 6.5'],
  'chevron-up': ['m6 15 6-6 6 6'],
  'chevron-down': ['m6 9 6 6 6-6'],
  'chevron-left': ['m15 6-6 6 6 6'],
  'chevron-right': ['m9 6 6 6-6 6'],
  'chevrons-left': ['m11.5 6-6 6 6 6M18.5 6l-6 6 6 6'],
  'chevrons-right': ['m5.5 6 6 6-6 6M12.5 6l6 6-6 6'],
  external: ['M13.5 4H20v6.5', 'M20 4l-9 9', 'M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4'],
  expand: ['M14.5 4H20v5.5', 'M9.5 20H4v-5.5', 'm20 4-6.5 6.5M4 20l6.5-6.5'],

  // Actions
  search: [circle(10.75, 10.75, 6.75), 'm20.5 20.5-4.9-4.9'],
  filter: ['M4 6.5h16M7 12h10M10 17.5h4'],
  sort: ['M7.5 19.5v-15', 'M4 8l3.5-3.5L11 8', 'M16.5 4.5v15', 'm13 16 3.5 3.5L20 16'],
  close: ['m5.5 5.5 13 13M18.5 5.5l-13 13'],
  check: ['m4.5 12.75 4.75 4.75L19.5 7'],
  plus: ['M12 4.5v15M4.5 12h15'],
  minus: ['M4.5 12h15'],
  edit: ['m4 20 1-4.5L16.25 4.25a2.3 2.3 0 0 1 3.25 0l.25.25a2.3 2.3 0 0 1 0 3.25L8.5 19z', 'm14 6.5 3.5 3.5'],
  delete: ['M4 6.5h16', 'M9 6.5V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v1.5', 'm6 6.5.8 12.1a2 2 0 0 0 2 1.9h6.4a2 2 0 0 0 2-1.9L18 6.5', 'M10 10.75v5.5M14 10.75v5.5'],
  download: ['M12 3.5v11.75', 'M7 10.5l5 5 5-5', TRAY],
  upload: ['M12 15.5V4', 'm7 8.75 5-5 5 5', TRAY],
  save: ['M5.5 3.5h10.75L20.5 7.75V18.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z', 'M7.5 3.5V8.5h7v-5', 'M7.5 20.5v-6.5h9v6.5'],
  copy: [box(8.5, 8.5, 12, 12, 2.5), 'M5.5 15.5A2 2 0 0 1 3.5 13.5v-8a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2'],
  refresh: ['M19.9 10A8.25 8.25 0 0 0 5.5 7L3.75 9', 'M3.75 4.25V9H8.5', 'M4.1 14a8.25 8.25 0 0 0 14.4 3l1.75-2', 'M20.25 19.75V15H15.5'],
  undo: ['M4 9.5h10.5a5 5 0 0 1 0 10H9', 'M8.5 5 4 9.5 8.5 14'],
  more: [dot(5.5, 12), dot(12, 12), dot(18.5, 12)],
  'more-vertical': [dot(12, 5.5), dot(12, 12), dot(12, 18.5)],
  drag: [dot(9, 6), dot(15, 6), dot(9, 12), dot(15, 12), dot(9, 18), dot(15, 18)],
  menu: ['M3.5 6.5h17M3.5 12h17M3.5 17.5h17'],
  link: ['M9.75 14.25a4 4 0 0 0 5.65 0l3.6-3.6A4 4 0 0 0 13.35 5l-1.1 1.1', 'M14.25 9.75a4 4 0 0 0-5.65 0L5 13.35A4 4 0 0 0 10.65 19l1.1-1.1'],

  // Objects
  calendar: [box(3.5, 5, 17, 15.5, 2.5), 'M3.5 10h17M8 3v4M16 3v4'],
  file: FILE,
  folder: ['M3 7a2 2 0 0 1 2-2h4l2.25 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  inbox: ['M3.5 13.5 6 6a2 2 0 0 1 1.9-1.4h8.2A2 2 0 0 1 18 6l2.5 7.5V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'M3.5 13.5H8a4 4 0 0 0 8 0h4.5'],
  table: [box(3, 4.5, 18, 15, 2.5), 'M3 9.5h18M3 14.5h18M9 9.5v10'],
  mail: [box(3, 5, 18, 14, 2.5), 'm3.75 7.25 8.25 6 8.25-6'],
  lock: [box(4.5, 10.5, 15, 10, 2.5), 'M8 10.5V7.5a4 4 0 0 1 8 0v3', 'M12 14.5v2'],
  key: [circle(8, 15.5, 4.5), 'm11.25 12.25 8.75-8.75', 'm15.5 8 3 3'],
  eye: [EYE, circle(12, 12, 2.75)],
  'eye-off': ['M9.75 6c.7-.17 1.45-.25 2.25-.25 4 0 7.4 2.25 9.5 6.25-.75 1.45-1.7 2.65-2.8 3.6', 'M6.4 7.3C4.8 8.4 3.5 10 2.5 12c2.1 4 5.5 6.25 9.5 6.25 2.05 0 3.95-.6 5.6-1.7', 'M10.05 10.05a2.75 2.75 0 0 0 3.9 3.9', 'm3.5 3.5 17 17'],
  user: PERSON,
  sun: [circle(12, 12, 4), 'M12 2.75v2M12 19.25v2M2.75 12h2M19.25 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4'],
  moon: ['M20 14.2A8.3 8.3 0 0 1 9.8 4a8.3 8.3 0 1 0 10.2 10.2z'],
  screen: [box(3, 4.5, 18, 12, 2), 'M9 20h6M12 16.5V20'],
  users: [circle(9, 8.5, 3.75), 'M2.5 20c.5-3.6 3.1-5.5 6.5-5.5s6 1.9 6.5 5.5', 'M15.5 5a3.75 3.75 0 0 1 0 7', 'M18 15c1.95.75 3.15 2.45 3.5 5'],
  logout: ['M14 4H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7', 'M10.5 12h10M16.75 8.25 20.5 12l-3.75 3.75'],

  // Messages
  info: [CIRCLE, 'M12 11v5.25', dot(12, 7.75)],
  help: [CIRCLE, 'M9.4 9.5a2.65 2.65 0 1 1 3.9 2.35c-.8.45-1.3.95-1.3 1.9', dot(12, 16.75)],
  'plus-circle': [CIRCLE, 'M12 8.25v7.5M8.25 12h7.5'],
  success: [CIRCLE, 'm8 12.4 2.75 2.75L16 9.5'],
  warning: ['M10.3 4.5 2.85 17.4a2 2 0 0 0 1.75 3h14.8a2 2 0 0 0 1.75-3L13.7 4.5a2 2 0 0 0-3.4 0z', 'M12 9.25v4.5', dot(12, 17)],
  error: [CIRCLE, 'm9 9 6 6M15 9l-6 6'],
} satisfies Record<string, readonly string[]>;

export type PfIconName = keyof typeof PF_ICONS;

/** Old .svg file names, the server's menu icons and Font Awesome names still in page data. */
const ALIASES: Record<string, PfIconName> = {
  '12-activity-up': 'trend', '65-trophy': 'masters', accountinfo: 'user', activity: 'status', aeactivity: 'status',
  'adress-book2': 'users', 'arrow-trend-up': 'trend', bell: 'bell', 'building-columns': 'bank', calculator: 'chart',
  'calendar-alt': 'calendar', calendaricon: 'calendar', card_nav: 'card', 'chart-bar': 'chart', 'chart-column': 'chart',
  'chart-line': 'trend', 'chart-pie': 'pie', 'checkmark-circle': 'success', 'circle-check': 'success',
  'circle-exclamation': 'warning', 'circle-info': 'info', 'circle-question': 'help', clock: 'scheduler', clock_nav: 'scheduler',
  'clock-rotate-left': 'activity', 'close-circle': 'error', 'close-circle-red': 'error', coins_nav: 'coins',
  communication: 'mail', 'credit-card': 'card', crossicon: 'close', deleteicon: 'delete', device: 'phone', document: 'file',
  downarrow: 'chevron-down', dropdownarrow: 'chevron-down', dropdownsearch: 'search', email: 'mail',
  'exclamation-circle': 'warning', 'exclamation-triangle': 'warning', 'eye-slash': 'eye-off', 'file-alt': 'file',
  'file-arrow-down': 'download', 'file-csv': 'file', 'file-pdf': 'file', filedownload: 'download', filterdownarrow: 'chevron-down',
  financial: 'bank', folder_nav: 'folder', friends_nav: 'users', group: 'users', hourglass: 'scheduler',
  'icon-check-small': 'check', 'incoming-box': 'inbox', info_black: 'info', 'information-': 'info', 'information-circle': 'info',
  'information-circle-white': 'info', layers: 'masters', layout: 'template', 'layout-grid': 'template', letter_nav: 'mail',
  'life-ring': 'help', link_point: 'link', 'list-alt': 'table', magnifier: 'search', max_square: 'expand', medal: 'masters',
  mp_activity: 'status', mp_calendar: 'calendar', mp_chat: 'mail', mp_clock: 'scheduler', mp_plus: 'plus',
  nextarow: 'chevron-right', notifications1: 'bell', others: 'more', pen: 'edit', plusicon: 'plus', prevarrow: 'chevron-left',
  refresh_icon: 'refresh', reorder: 'drag', restore: 'activity', retail: 'merchant', 'rotate-left': 'undo', save_and_exit: 'save',
  savenexit: 'save', setting: 'settings', 'shield-check': 'roles', shop: 'merchant', sidebararrow: 'chevron-left',
  sidebartick: 'check', siren: 'status', sitemap: 'routing', spend: 'payments', store: 'merchant', sync: 'refresh',
  'sync-alt': 'refresh', 'table-vertical-arrow': 'sort', table_arow: 'sort', table_arow_default: 'sort',
  'tachometer-alt': 'dashboard', threedots: 'more-vertical', 'thunder-move': 'status', tool: 'settings', transfer: 'payments',
  trash: 'delete', 'trash-alt': 'delete', 'triangle-exclamation': 'warning', trophy: 'masters', tuning: 'filter',
  tuning_blue: 'filter', 'undo-alt': 'undo', uparrow: 'chevron-up', user_nav: 'user', view: 'eye', 'view-2': 'eye',
  voucher: 'receipt', walletmoney: 'wallet', xmark: 'close',
};

/** Path data for an icon name, an old .svg name or path, or a Font Awesome name. Null when unknown. */
export function pfIconPaths(name: string): readonly string[] | null {
  const key = name
    .trim()
    .split(/[?#]/)[0]
    .split('/')
    .pop()!
    .toLowerCase()
    .replace(/\.(svg|png)$/, '')
    .replace(/^(fa[srlb]? )?fa-/, '');
  if (Object.hasOwn(PF_ICONS, key)) return PF_ICONS[key as PfIconName];
  return Object.hasOwn(ALIASES, key) ? PF_ICONS[ALIASES[key]] : null;
}

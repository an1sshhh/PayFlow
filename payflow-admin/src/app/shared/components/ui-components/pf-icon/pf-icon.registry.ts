/**
 * The PayFlow icon set. Every icon is a list of SVG path strings on a 24x24 grid, rendered
 * with a round stroke and no fill by <pf-icon>. Shapes are composed from the three helpers
 * below so that the set stays visually consistent.
 */

const circle = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

const rect = (x: number, y: number, w: number, h: number, r = 2): string =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;

const line = (x1: number, y1: number, x2: number, y2: number): string => `M${x1} ${y1}L${x2} ${y2}`;

const ICONS = {
  // ── Navigation / product areas ──────────────────────────────────────────
  dashboard: [rect(3, 3, 8, 9), rect(13, 3, 8, 5), rect(13, 12, 8, 9), rect(3, 16, 8, 5)],
  payments: [rect(2, 5, 20, 14, 2.5), line(2, 10, 22, 10), line(6, 15, 10, 15)],
  refund: ['M4 9h10a5 5 0 0 1 0 10H9', 'M8 5L4 9l4 4'],
  settlement: [
    'M3 10l9-6 9 6',
    line(5, 10, 5, 18),
    line(10, 10, 10, 18),
    line(14, 10, 14, 18),
    line(19, 10, 19, 18),
    line(3, 21, 21, 21),
  ],
  reconciliation: [
    line(12, 4, 12, 20),
    line(5, 7, 19, 7),
    'M5 7l-3 7a3 3 0 0 0 6 0z',
    'M19 7l-3 7a3 3 0 0 0 6 0z',
    line(8, 20, 16, 20),
  ],
  ledger: [
    'M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z',
    line(9, 4, 9, 20),
    line(12, 9, 16, 9),
    line(12, 13, 16, 13),
  ],
  gateway: [
    rect(3, 4, 18, 7),
    rect(3, 13, 18, 7),
    line(7, 7.5, 7.01, 7.5),
    line(7, 16.5, 7.01, 16.5),
    line(11, 7.5, 17, 7.5),
    line(11, 16.5, 17, 16.5),
  ],
  routing: [
    circle(5, 6, 2),
    circle(5, 18, 2),
    circle(19, 12, 2),
    'M7 6h4a4 4 0 0 1 4 4v0a2 2 0 0 0 2 2',
    'M7 18h4a4 4 0 0 0 4-4',
  ],
  simulator: [
    'M9 3h6',
    'M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3',
    line(7.5, 15, 16.5, 15),
  ],
  key: [circle(8, 15, 4), 'M11 12l9-9', 'M17 6l3 3', 'M14 9l2 2'],
  webhook: [
    circle(12, 5, 2),
    circle(5, 18, 2),
    circle(19, 18, 2),
    'M12 7l-5.2 9.2',
    'M13 6.8l5 9.4',
    line(7, 18, 17, 18),
  ],
  merchant: [
    'M4 9l1.5-5h13L20 9',
    'M4 9a2.7 2.7 0 0 0 5.3 0a2.7 2.7 0 0 0 5.4 0A2.7 2.7 0 0 0 20 9',
    'M5 12v8h14v-8',
    'M10 20v-5h4v5',
  ],
  users: [
    circle(9, 8, 3.5),
    'M2.5 20a6.5 6.5 0 0 1 13 0',
    'M16 4.8a3.5 3.5 0 0 1 0 6.4',
    'M18 14.2a6.5 6.5 0 0 1 3.5 5.8',
  ],
  user: [circle(12, 8, 4), 'M4.5 21a7.5 7.5 0 0 1 15 0'],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  settings: [
    circle(12, 12, 3),
    'M12 2v3',
    'M12 19v3',
    'M4.9 4.9l2.1 2.1',
    'M17 17l2.1 2.1',
    'M2 12h3',
    'M19 12h3',
    'M4.9 19.1L7 17',
    'M17 7l2.1-2.1',
  ],
  sliders: [
    line(4, 6, 20, 6),
    line(4, 12, 20, 12),
    line(4, 18, 20, 18),
    circle(9, 6, 2),
    circle(15, 12, 2),
    circle(7, 18, 2),
  ],
  bank: [
    'M3 10l9-6 9 6',
    line(5, 10, 5, 18),
    line(12, 10, 12, 18),
    line(19, 10, 19, 18),
    line(3, 21, 21, 21),
  ],
  wallet: [rect(3, 6, 18, 14, 2.5), 'M3 9V7a2 2 0 0 1 2-2h11', 'M21 11h-4a2 2 0 0 0 0 4h4'],
  shield: ['M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z', 'M9 12l2 2 4-4'],
  code: ['M8 7l-5 5 5 5', 'M16 7l5 5-5 5', line(13.5, 5, 10.5, 19)],

  // ── Actions ─────────────────────────────────────────────────────────────
  search: [circle(11, 11, 6.5), line(16, 16, 21, 21)],
  plus: [line(12, 5, 12, 19), line(5, 12, 19, 12)],
  minus: [line(5, 12, 19, 12)],
  close: [line(6, 6, 18, 18), line(18, 6, 6, 18)],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', line(13, 7, 17, 11)],
  trash: [
    line(4, 7, 20, 7),
    'M9 7V4h6v3',
    'M6 7l1 13h10l1-13',
    line(10, 11, 10, 16),
    line(14, 11, 14, 16),
  ],
  eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z', circle(12, 12, 3)],
  'eye-off': [
    'M3 3l18 18',
    'M10.6 5.1A10.5 10.5 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1',
    'M6.5 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.8 9.8 0 0 0 4.2-.9',
    'M9.9 9.9a3 3 0 0 0 4.2 4.2',
  ],
  copy: [
    rect(9, 9, 11, 11),
    'M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5',
  ],
  download: ['M12 4v11', 'M7 11l5 5 5-5', line(5, 20, 19, 20)],
  upload: ['M12 16V5', 'M7 9l5-5 5 5', line(5, 20, 19, 20)],
  refresh: [
    'M20 11a8 8 0 0 0-14.3-4.3L3 9',
    'M3 4v5h5',
    'M4 13a8 8 0 0 0 14.3 4.3L21 15',
    'M21 20v-5h-5',
  ],
  filter: ['M3 5h18l-7 8v6l-4-2v-4z'],
  send: ['M21 3L10 14', 'M21 3l-7 18-4-7-7-4z'],
  play: ['M7 4.5v15l12-7.5z'],
  pause: [rect(6, 5, 4, 14, 1), rect(14, 5, 4, 14, 1)],
  link: [
    'M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1',
    'M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1',
  ],
  'external-link': [
    'M14 4h6v6',
    line(20, 4, 11, 13),
    'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  ],
  'log-out': ['M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4', 'M16 8l4 4-4 4', line(20, 12, 9, 12)],
  lock: [rect(5, 11, 14, 10), 'M8 11V8a4 4 0 0 1 8 0v3'],
  mail: [rect(3, 5, 18, 14), 'M3 7l9 6 9-6'],
  zap: ['M13 2L4 14h7l-1 8 9-12h-7z'],
  menu: [line(4, 6, 20, 6), line(4, 12, 20, 12), line(4, 18, 20, 18)],
  'more-vertical': [circle(12, 5, 1), circle(12, 12, 1), circle(12, 19, 1)],
  'more-horizontal': [circle(5, 12, 1), circle(12, 12, 1), circle(19, 12, 1)],

  // ── Status / feedback ───────────────────────────────────────────────────
  'check-circle': [circle(12, 12, 9), 'M8 12.5l3 3 5-6'],
  'x-circle': [circle(12, 12, 9), line(9, 9, 15, 15), line(15, 9, 9, 15)],
  'alert-triangle': ['M12 3.5l9.5 16.5h-19z', line(12, 10, 12, 14), line(12, 17, 12.01, 17)],
  'alert-circle': [circle(12, 12, 9), line(12, 7.5, 12, 12.5), line(12, 16, 12.01, 16)],
  info: [circle(12, 12, 9), line(12, 11, 12, 16.5), line(12, 7.5, 12.01, 7.5)],
  'help-circle': [
    circle(12, 12, 9),
    'M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7',
    line(12, 17, 12.01, 17),
  ],
  clock: [circle(12, 12, 9), 'M12 7v5l3.5 2'],
  calendar: [rect(3, 5, 18, 16), line(3, 10, 21, 10), line(8, 3, 8, 7), line(16, 3, 16, 7)],
  bell: ['M6 16V11a6 6 0 0 1 12 0v5l2 2H4z', 'M10 20a2 2 0 0 0 4 0'],
  inbox: ['M3 13l3-8h12l3 8v6H3z', 'M3 13h5l1 3h6l1-3h5'],
  'file-text': ['M6 3h8l5 5v13H6z', 'M14 3v5h5', line(9, 13, 15, 13), line(9, 17, 15, 17)],
  percent: [line(19, 5, 5, 19), circle(7, 7, 2.5), circle(17, 17, 2.5)],
  circle: [circle(12, 12, 8)],
  loader: ['M12 3a9 9 0 1 0 9 9'],
  'trending-up': ['M3 17l6-6 4 4 8-8', 'M15 7h6v6'],
  'trending-down': ['M3 7l6 6 4-4 8 8', 'M15 17h6v-6'],

  // ── Arrows / chevrons ───────────────────────────────────────────────────
  'chevron-down': ['M6 9l6 6 6-6'],
  'chevron-up': ['M6 15l6-6 6 6'],
  'chevron-left': ['M15 6l-6 6 6 6'],
  'chevron-right': ['M9 6l6 6-6 6'],
  'chevrons-left': ['M12 6l-6 6 6 6', 'M19 6l-6 6 6 6'],
  'chevrons-right': ['M12 6l6 6-6 6', 'M5 6l6 6-6 6'],
  'arrow-up': [line(12, 19, 12, 5), 'M6 11l6-6 6 6'],
  'arrow-down': [line(12, 5, 12, 19), 'M6 13l6 6 6-6'],
  'arrow-left': [line(19, 12, 5, 12), 'M11 6l-6 6 6 6'],
  'arrow-right': [line(5, 12, 19, 12), 'M13 6l6 6-6 6'],
} as const satisfies Record<string, readonly string[]>;

export type IconName = keyof typeof ICONS;

export const PF_ICONS: Readonly<Record<IconName, readonly string[]>> = ICONS;

export const PF_ICON_NAMES = Object.keys(ICONS) as IconName[];

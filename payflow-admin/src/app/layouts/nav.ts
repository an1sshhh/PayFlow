import { pfIconPaths } from '../ui/icon/icon-paths';

export interface MenuItem {
  label: string;
  icon?: string;
  route?: string;
  children?: MenuItem[];
}

export interface MenuSection {
  /** Empty for entries that stand above the groups. */
  label: string;
  items: MenuItem[];
}

/** The menu icons the API sends, by file name. Anything else goes through the shared icon aliases. */
const ICONS: Record<string, string> = {
  dashboard: 'dashboard',
  merchant: 'merchant',
  coins: 'payments',
  report: 'report',
  setting: 'settings',
  siren: 'status',
  medal: 'masters',
};
const FALLBACK_ICON = 'folder';

/** Entries that would otherwise share an icon, which matters when only icons are shown. */
const ICONS_BY_LABEL: Record<string, string> = { 'Reports Server': 'chart' };

/** Icon name for a menu entry: the API sends a path such as /assets/.../sidebar/coins.svg. */
export function menuIcon(item: Pick<MenuItem, 'icon' | 'label'>): string {
  const byLabel = ICONS_BY_LABEL[item.label];
  if (byLabel) return byLabel;
  const file = (item.icon ?? '').split(/[?#]/)[0].split('/').pop()!.replace(/\.\w+$/, '').toLowerCase();
  if (Object.hasOwn(ICONS, file)) return ICONS[file];
  return file && pfIconPaths(file) ? file : FALLBACK_ICON;
}

const SECTIONS: Record<string, string> = {
  Dashboard: '', // stands above the groups
  'Merchant Management': 'Operations',
  Payments: 'Operations',
  Reports: 'Reporting',
  'Reports Server': 'Reporting',
  Configurations: 'Setup',
  'Status Codes': 'Setup',
  Masters: 'Setup',
};

/** Groups the menu under headings. The API's order stays; an unknown entry joins the group before it. */
export function menuSections(menu: readonly MenuItem[]): MenuSection[] {
  const sections: MenuSection[] = [];
  for (const item of menu) {
    const label = SECTIONS[item.label] ?? sections.at(-1)?.label ?? 'Menu';
    if (sections.at(-1)?.label !== label) sections.push({ label, items: [] });
    sections.at(-1)!.items.push(item);
  }
  return sections;
}

/** Detail pages that live outside the address of the menu entry they belong to. */
const PARENT_ROUTES: Record<string, string> = {
  '/acquirer-route': '/acquirer-config',
  '/merchant-route': '/merchant',
};

const plainPath = (url: string): string => url.split(/[?#]/)[0];

/** The menu entry an address belongs to: the longest route it starts with. */
export function activeMenuRoute(url: string, menu: readonly MenuItem[]): string | null {
  const path = plainPath(url);
  const first = '/' + (path.split('/')[1] ?? '');
  const target = PARENT_ROUTES[first] ?? path;
  const routes = menu.flatMap(item => [item.route, ...(item.children ?? []).map(child => child.route)]);
  return routes
    .filter((route): route is string => !!route && (target === route || target.startsWith(route + '/')))
    .reduce<string | null>((best, route) => (route.length > (best?.length ?? 0) ? route : best), null);
}

/** The API writes labels in title case; the panel uses sentence case. Acronyms and names like User-Agent stay. */
export function sentenceCase(label: string): string {
  return label
    .split(' ')
    .map((word, i) => (i > 0 && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
    .join(' ');
}

/** A page of the menu, as the page search lists it. */
export interface MenuPage {
  label: string;
  /** The group the page sits in; empty for a direct link. */
  group: string;
  icon: string;
  route: string;
}

export function menuPages(menu: readonly MenuItem[]): MenuPage[] {
  return menu.flatMap(item => {
    const icon = menuIcon(item);
    const group = sentenceCase(item.label);
    if (item.route) return [{ label: group, group: '', icon, route: item.route }];
    return (item.children ?? []).flatMap(({ label, route }) => (route ? [{ label: sentenceCase(label), group, icon, route }] : []));
  });
}

/** Pages that contain every typed word, the best match on the name first. Without a query, all of them. */
export function searchPages(pages: readonly MenuPage[], query: string): MenuPage[] {
  const text = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text) return [...pages];
  const words = text.split(' ');
  const rank = ({ label, group }: MenuPage): number => {
    const name = label.toLowerCase();
    if (!words.every(word => name.includes(word) || group.toLowerCase().includes(word))) return -1;
    if (name.startsWith(text)) return 0;
    if (words.every(word => ` ${name}`.includes(` ${word}`))) return 1;
    return words.every(word => name.includes(word)) ? 2 : 3;
  };
  return pages
    .map(page => ({ page, rank: rank(page) }))
    .filter(found => found.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(found => found.page);
}

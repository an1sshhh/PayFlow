import { describe, expect, it } from 'vitest';
import { MenuItem, activeMenuRoute, menuIcon, menuPages, menuSections, searchPages, sentenceCase } from './nav';

const menu: MenuItem[] = [
  { label: 'Dashboard', route: '/dashboard' },
  { label: 'Merchant Management', children: [{ label: 'Merchant List', route: '/merchant' }] },
  { label: 'Something New', children: [{ label: 'Page', route: '/something' }] },
  { label: 'Reports Server', children: [{ label: 'View Reports', route: '/reports-server/view' }] },
  { label: 'Configurations', children: [{ label: 'Acquirer Configuration', route: '/acquirer-config' }] },
];

describe('navigation helpers', () => {
  it('maps the icon paths the API sends, with a fallback', () => {
    const icon = (path?: string, label = '') => menuIcon({ icon: path, label });
    expect(icon('/assets/vms_images/sidebar/coins.svg')).toBe('payments');
    expect(icon('/assets/pf-icons/setting.svg?v=2')).toBe('settings');
    expect(icon('/assets/vms_images/sidebar/report.svg', 'Reports')).toBe('report');
    expect(icon('/assets/vms_images/sidebar/report.svg', 'Reports Server')).toBe('chart');
    expect(icon('flaticon2-expand')).toBe('folder');
    expect(icon(undefined)).toBe('folder');
  });

  it('groups the menu without reordering it, and keeps entries it does not know', () => {
    const sections = menuSections(menu);
    expect(sections.map(s => s.label)).toEqual(['', 'Operations', 'Reporting', 'Setup']);
    expect(sections.flatMap(s => s.items)).toEqual(menu);
    expect(sections[1].items.at(-1)?.label).toBe('Something New');
  });

  it('finds the menu entry of an address, including detail pages', () => {
    expect(activeMenuRoute('/merchant?page=2', menu)).toBe('/merchant');
    expect(activeMenuRoute('/reports-server/view/funnel', menu)).toBe('/reports-server/view');
    expect(activeMenuRoute('/merchant-route/edit/1', menu)).toBe('/merchant');
    expect(activeMenuRoute('/acquirer-route/view/1', menu)).toBe('/acquirer-config');
    expect(activeMenuRoute('/merchant-roles', menu)).toBeNull();
  });

  it('writes labels in sentence case and leaves acronyms alone', () => {
    expect(sentenceCase('Merchant SL Templates')).toBe('Merchant SL templates');
    expect(sentenceCase('BIN Configuration')).toBe('BIN configuration');
    expect(sentenceCase('User-Agent Logs')).toBe('User-Agent logs');
  });

  it('lists the pages of the menu with their group', () => {
    const pages = menuPages(menu);
    expect(pages.map(p => p.route)).toEqual(['/dashboard', '/merchant', '/something', '/reports-server/view', '/acquirer-config']);
    expect(pages[0]).toEqual({ label: 'Dashboard', group: '', icon: 'folder', route: '/dashboard' });
    expect(pages[1]).toMatchObject({ label: 'Merchant list', group: 'Merchant management' });
  });

  it('finds pages by name first, then by group', () => {
    const page = (label: string, group = '') => ({ label, group, icon: 'folder', route: '/' + label });
    const pages = [page('Users', 'Merchant setup'), page('All merchants'), page('Merchant list', 'Merchants'), page('Bin list')];
    const find = (query: string) => searchPages(pages, query).map(p => p.label);
    expect(find('  ')).toHaveLength(4);
    expect(find('MERCHANT')).toEqual(['Merchant list', 'All merchants', 'Users']);
    expect(find('setup  user')).toEqual(['Users']);
    expect(find('refund')).toEqual([]);
  });
});

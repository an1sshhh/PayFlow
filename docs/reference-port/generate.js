/* eslint-disable */
const fs = require('fs');
const path = require('path');
const { menu } = require('./manifest');

const ROOT = '/home/anish.sawant@vernost.com/an1sshhh/vpay1/vpay1/src/app';
const pascal = (s) => s.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
const snake = (s) => s.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase();
const q = (s) => `'${s.replace(/'/g, "\\'")}'`;

const pages = [];
for (const p of menu) for (const c of p.children) pages.push({ ...c, parent: p.parent });
const fresh = pages.filter((c) => !c.existing && !c.special);

function writeIfMissing(file, content) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return true;
}

function skeleton(c) {
  const dir = path.join(ROOT, c.folder);
  const up = '../'.repeat(c.folder.split('/').length);
  const cls = c.cls || pascal(c.base) + 'Component';
  writeIfMissing(path.join(dir, `${c.base}.component.ts`), `import { Component, signal } from '@angular/core';

import { PfApiPendingBannerComponent, PfPageHeaderComponent } from '${up}shared/components';

/** ${c.parent} > ${c.child}. Skeleton (reference panel: src/app/${c.ref.join(', ')}). */
@Component({
  selector: 'app-${c.cls ? c.base.replace(/^/, 'rs-') : c.base}',
  standalone: true,
  imports: [PfPageHeaderComponent, PfApiPendingBannerComponent],
  templateUrl: './${c.base}.component.html',
  styleUrls: ['./${c.base}.component.scss'],
})
export class ${cls} {
  protected readonly apiPending = signal(true);
}
`);
  writeIfMissing(path.join(dir, `${c.base}.component.html`), `<pf-page-header title="${c.child}" subtitle="${c.parent}" />
@if (apiPending()) {
  <pf-api-pending-banner />
}
`);
  writeIfMissing(path.join(dir, `${c.base}.component.scss`), `:host {\n  display: block;\n}\n`);
  if (!c.group) {
    writeIfMissing(path.join(dir, `${c.base}.routes.ts`), `import { Routes } from '@angular/router';

/** /${c.url} - the parent route in app.routes.ts checks MENU_PERMISSIONS.${c.key}. */
export const ${snake(c.base)}_ROUTES: Routes = [
  {
    path: '',
    title: ${q(c.child + ' - PayFlow')},
    loadComponent: () => import('./${c.base}.component').then((c) => c.${cls}),
  },
];
`);
  }
}

fresh.forEach(skeleton);

// reports-server group routes
const rs = fresh.filter((c) => c.group === 'reports-server');
writeIfMissing(path.join(ROOT, 'reports-server/reports-server.routes.ts'), `import { Routes } from '@angular/router';

import { MENU_PERMISSIONS } from '../app.permissions';
import { adminPermissionGuard } from '../shared/guards/admin-permission.guard';

/** /reports-server/... - each child carries its own Reports Server menu permission. */
export const REPORTS_SERVER_ROUTES: Routes = [
  { path: '', redirectTo: 'view', pathMatch: 'full' },
${rs.map((c) => `  {
    path: '${c.sub}',
    canActivate: [adminPermissionGuard],
    data: { permission: MENU_PERMISSIONS.${c.key} },
    title: ${q(c.child + ' - PayFlow')},
    loadComponent: () => import('./${c.folder.split('/').slice(1).join('/')}/${c.base}.component').then((c) => c.${c.cls}),
  },`).join('\n')}
];
`);

// confirmation (public callback page)
writeIfMissing(path.join(ROOT, 'confirmation/confirmation.component.ts'), `import { Component, signal } from '@angular/core';

import { PfApiPendingBannerComponent, PfPageHeaderComponent } from '../shared/components';

/** Public payment callback page: /callback/confirmation/:id. Skeleton. */
@Component({
  selector: 'app-confirmation',
  standalone: true,
  imports: [PfPageHeaderComponent, PfApiPendingBannerComponent],
  templateUrl: './confirmation.component.html',
  styleUrls: ['./confirmation.component.scss'],
})
export class ConfirmationComponent {
  protected readonly apiPending = signal(true);
}
`);
writeIfMissing(path.join(ROOT, 'confirmation/confirmation.component.html'), `<pf-page-header title="Payment Confirmation" />\n@if (apiPending()) {\n  <pf-api-pending-banner />\n}\n`);
writeIfMissing(path.join(ROOT, 'confirmation/confirmation.component.scss'), `:host {\n  display: block;\n}\n`);

// ── side-access.config.ts ──────────────────────────────────────────────
const viewKey = (c) => c.view || c.key;
let side = `import { PAGE_PERMISSIONS } from '../../app.permissions';
import { SideMenuParent } from '../../shared/models/access.model';

/**
 * The panel's side menu: the reference panel's sidebar (parents, children, order and access
 * names), plus the PayFlow-only pages at the end of their parent. Array order is display order.
 * SimpleAccessService keeps a child only when the signed-in role may view its \`viewPermission\`
 * (API entry from \`GET /core/auth/me\`) and trims \`availableAccess\`: 'View' and 'Export' when
 * viewable, every other action only with write access on \`writePermission ?? viewPermission\`.
 *
 * KEEP IN SYNC: every parent / child label pair must equal a MENU_PERMISSIONS value
 * (app.permissions.ts), and the route of the child must use that value as \`data.permission\`.
 */
export const SIDE_MENU: readonly SideMenuParent[] = [
`;
for (const p of menu) {
  side += `  {\n    label: ${q(p.parent)},\n    icon: '${p.icon}',\n    children: [\n`;
  for (const c of p.children) {
    side += `      {\n        label: ${q(c.child)},\n        route: '/${c.url}',\n`;
    if (c.activeMatch) side += `        activeMatch: [${c.activeMatch.map(q).join(', ')}],\n`;
    side += `        availableAccess: [${c.access.map(q).join(', ')}],\n        viewPermission: PAGE_PERMISSIONS.${viewKey(c)},\n`;
    if (c.write) side += `        writePermission: PAGE_PERMISSIONS.${c.write},\n`;
    side += `      },\n`;
  }
  side += `    ],\n  },\n`;
}
side += `];\n`;
fs.writeFileSync(path.join(ROOT, 'layouts/sidebar/side-access.config.ts'), side);

// ── app.permissions.ts ─────────────────────────────────────────────────
const permFile = path.join(ROOT, 'app.permissions.ts');
let perm = fs.readFileSync(permFile, 'utf8');
const newPage = fresh.concat(pages.filter((c) => c.special)).map((c) => `  ${c.key}: { parentLabel: ${q(c.parent)}, childLabel: ${q(c.child)} },`).join('\n');
perm = perm.replace(
  "  paymentConfiguration: { parentLabel: 'Settings', childLabel: 'Payment Configuration' },\n",
  "  paymentConfiguration: { parentLabel: 'Settings', childLabel: 'Payment Configuration' },\n\n  // Pages ported from the reference panel: the API entry carries the menu labels.\n" + newPage + '\n',
);
const menuBody = pages.map((c) => `  ${c.key}: { parentLabel: ${q(c.parent)}, childLabel: ${q(c.child)} },`).join('\n');
perm = perm.replace(/export const MENU_PERMISSIONS = \{[\s\S]*?\} as const/, `export const MENU_PERMISSIONS = {\n${menuBody}\n} as const`);
fs.writeFileSync(permFile, perm);

// ── app.routes.ts ──────────────────────────────────────────────────────
const routesFile = path.join(ROOT, 'app.routes.ts');
let routes = fs.readFileSync(routesFile, 'utf8');
let block = `      // ── Pages ported from the reference panel (menu order) ──────────────\n`;
let rsDone = false;
for (const c of pages.filter((x) => !x.existing)) {
  if (c.group === 'reports-server') {
    if (rsDone) continue;
    rsDone = true;
    block += `      {
        path: 'reports-server',
        loadChildren: () =>
          import('./reports-server/reports-server.routes').then((m) => m.REPORTS_SERVER_ROUTES),
      },\n`;
    continue;
  }
  if (c.special === 'payment-transaction-report') {
    block += `      {
        path: '${c.url}',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.${c.key} },
        title: ${q(c.child + ' - PayFlow')},
        loadComponent: () =>
          import('./transactions/transactions.component').then((c) => c.TransactionsComponent),
      },\n`;
    continue;
  }
  block += `      {
        path: '${c.url}',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.${c.key} },
        title: ${q(c.child + ' - PayFlow')},
        loadChildren: () =>
          import('./${c.folder}/${c.base}.routes').then((m) => m.${snake(c.base)}_ROUTES),
      },\n`;
}
const anchor = '      // Profile (every signed-in user)';
if (!routes.includes('Pages ported from the reference panel')) {
  routes = routes.replace(anchor, block + '\n' + anchor);
  routes = routes.replace(
    '  // ── Protected: every page inside the application frame',
    `  // ── Public: payment callback ─────────────────────────────────────────────
  {
    path: 'callback/confirmation/:id',
    title: 'Payment Confirmation - PayFlow',
    loadComponent: () =>
      import('./confirmation/confirmation.component').then((c) => c.ConfirmationComponent),
  },

  // ── Protected: every page inside the application frame`,
  );
  fs.writeFileSync(routesFile, routes);
}

// ── API permission matrix additions ────────────────────────────────────
const api = fresh.concat(pages.filter((c) => c.special)).map((c) =>
  `\t{ parentLabel: ${q(c.parent)}, childLabel: ${q(c.child)}, view: [S, A], write: ${c.superWrite ? '[S]' : '[S, A]'} },`).join('\n');
fs.writeFileSync('/tmp/claude-64201341/s/613254614986/scratchpad/api-entries.txt', api + '\n');

// ── batches for the workflow ───────────────────────────────────────────
const batches = {};
for (const c of fresh) {
  (batches[c.batch] ||= []).push({ key: c.key, parent: c.parent, child: c.child, url: '/' + c.url, folder: c.folder, base: c.base, cls: c.cls || pascal(c.base) + 'Component', routesConst: c.group ? null : snake(c.base) + '_ROUTES', access: c.access, ref: c.ref });
}
fs.writeFileSync('/tmp/claude-64201341/s/613254614986/scratchpad/batches.json', JSON.stringify(batches, null, 2));
console.log('pages', pages.length, 'new', fresh.length, 'batches', Object.keys(batches).length);
for (const [b, l] of Object.entries(batches)) console.log(b, l.map((x) => x.key).join(','));

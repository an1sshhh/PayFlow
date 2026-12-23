const fs = require('fs');
const path = require('path');
const { menu: full } = require('./manifest');
const ROOT = '/home/anish.sawant@vernost.com/an1sshhh/vpay1/vpay1/src/app';
const API = '/home/anish.sawant@vernost.com/an1sshhh/vpay1/vpay2/src/types/permissions.js';
const DROP = new Set(['payoutDashboard','reportTransactions','reportPayoutTransactions','reconTransactionReport','reconTxnAuditLogs','reconTxnCompare','saleRateReport','buyRateReport','reportScheduler','subscriptions','sftpSchedulerLogs','sftpSchedulerReport','orderTransactionReport','paymentTransactionReport','funnelReport','reportsServerView','reportsServerSchedule','reportsServerMisReports','reportsServerConfig','loadMoney','payoutCustomer','merchantLedger','selfLedger','ipWhitelisting','payoutTransactions','bulkPayout','cardVaults','merchantCardToken','cardToken','ga4Pages','webAnalytics','merchantAcquirerCopy','riskScoreSettings','blocklists','misConfig','mcpConfig','offers','exchangeRates','reseller','whitelabel','tickets']);
// Access names whose feature was dropped (merchant TDR tab, 2026-12-19).
const DROP_ACCESS = new Set(['TDR Changes']);
const menu = full
  .map((p) => ({ ...p, children: p.children.filter((c) => !DROP.has(c.key)).map((c) => ({ ...c, access: c.access.filter((a) => !DROP_ACCESS.has(a)) })) }))
  .filter((p) => p.children.length);
const pascal = (s) => s.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
const snake = (s) => s.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase();
const q = (s) => `'${s.replace(/'/g, "\\'")}'`;
const pages = []; for (const p of menu) for (const c of p.children) pages.push({ ...c, parent: p.parent });
const fresh = pages.filter((c) => !c.existing);

// sidebar
let side = fs.readFileSync(path.join(ROOT, 'layouts/sidebar/side-access.config.ts'), 'utf8');
side = side.slice(0, side.indexOf('export const SIDE_MENU')) + 'export const SIDE_MENU: readonly SideMenuParent[] = [\n';
for (const p of menu) {
  side += `  {\n    label: ${q(p.parent)},\n    icon: '${p.icon}',\n    children: [\n`;
  for (const c of p.children) {
    side += `      {\n        label: ${q(c.child)},\n        route: '/${c.url}',\n`;
    if (c.activeMatch) side += `        activeMatch: [${c.activeMatch.map(q).join(', ')}],\n`;
    side += `        availableAccess: [${c.access.map(q).join(', ')}],\n        viewPermission: PAGE_PERMISSIONS.${c.view || c.key},\n`;
    if (c.write) side += `        writePermission: PAGE_PERMISSIONS.${c.write},\n`;
    side += `      },\n`;
  }
  side += `    ],\n  },\n`;
}
side += '];\n';
side = side.replace("names), plus the PayFlow-only pages", "names; Reports / Reports Server / Payouts, card tokenization and analytics pages left out), plus the PayFlow-only pages");
fs.writeFileSync(path.join(ROOT, 'layouts/sidebar/side-access.config.ts'), side);

// permissions
const pf = path.join(ROOT, 'app.permissions.ts');
let perm = fs.readFileSync(pf, 'utf8');
const marker = '  // Pages ported from the reference panel: the API entry carries the menu labels.\n';
const s = perm.indexOf(marker), e = perm.indexOf('} as const satisfies', s);
perm = perm.slice(0, s) + marker + fresh.map((c) => `  ${c.key}: { parentLabel: ${q(c.parent)}, childLabel: ${q(c.child)} },`).join('\n') + '\n' + perm.slice(e);
perm = perm.replace(/export const MENU_PERMISSIONS = \{[\s\S]*?\} as const/, `export const MENU_PERMISSIONS = {\n${pages.map((c) => `  ${c.key}: { parentLabel: ${q(c.parent)}, childLabel: ${q(c.child)} },`).join('\n')}\n} as const`);
fs.writeFileSync(pf, perm);

// routes
const rf = path.join(ROOT, 'app.routes.ts');
let routes = fs.readFileSync(rf, 'utf8');
const rs = routes.indexOf('      // ── Pages ported from the reference panel'), re = routes.indexOf('      // Profile (every signed-in user)');
let block = `      // ── Pages ported from the reference panel (menu order) ──────────────\n`;
for (const c of fresh) block += `      {
        path: '${c.url}',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.${c.key} },
        title: ${q(c.child + ' - PayFlow')},
        loadChildren: () =>
          import('./${c.folder}/${c.base}.routes').then((m) => m.${snake(c.base)}_ROUTES),
      },\n`;
routes = routes.slice(0, rs) + block + '\n' + routes.slice(re);
fs.writeFileSync(rf, routes);

// API matrix
let api = fs.readFileSync(API, 'utf8');
const as = api.indexOf('\t// Staff pages ported'), ae = api.indexOf(']);', as);
const comment = api.slice(as, api.indexOf("\t{ parentLabel:", as));
api = api.slice(0, as) + comment + fresh.map((c) => `\t{ parentLabel: ${q(c.parent)}, childLabel: ${q(c.child)}, view: [S, A], write: ${c.superWrite ? '[S]' : '[S, A]'} },`).join('\n') + '\n' + api.slice(ae);
fs.writeFileSync(API, api);
console.log('menu parents', menu.length, 'children', pages.length, 'ported', fresh.length);
console.log(menu.map((p) => `${p.parent}: ${p.children.map((c) => c.child).join(', ')}`).join('\n'));

/**
 * Seed / refresh the permission_master collection from the existing hardcoded
 * access definitions so the two access pickers keep working after they are
 * switched to read from the database.
 *
 *   - admin  rows  <- middleware/acccess.js  -> side()
 *   - merchant rows <- middleware/merchantAccess.js -> menus()
 *
 * Idempotent: rows are upserted by (panel, pageId), so it is safe to re-run.
 *
 * Usage (from the server/ directory):
 *   node scripts/seedPermissionMaster.js
 */
const mongoose = require("mongoose");
const config = require("../config");
const access = require("../middleware/acccess");
const merchantAccess = require("../middleware/merchantAccess");
const PermissionMaster = require("../models/permission_master");

// route/label -> stable id
const slug = (s) =>
    String(s || "")
        .trim()
        .toLowerCase()
        .replace(/^\/+/, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, ""); //NOSONAR

function buildAdminRows() {
    const rows = [];
    const groups = access.side() || [];
    // Global running order so the flattened Add-Role permission list keeps the
    // same parent-by-parent, child-by-child sequence as the original side().
    let order = 0;
    groups.forEach((group) => {
        const groupId = "grp-" + slug(group.label);
        rows.push({
            panel: "admin",
            pageId: groupId,
            parentId: null,
            label: group.label,
            route: "",
            icon: group.icon || "",
            svg: "",
            access: [],
            order: order++,
            status: true
        });
        (group.children || []).forEach((child) => {
            rows.push({
                panel: "admin",
                pageId: slug(child.route) || slug(group.label + "-" + child.label),
                parentId: groupId,
                label: child.label,
                route: child.route || "",
                icon: "",
                svg: child.svg || "",
                access: Array.isArray(child.access) ? child.access : [],
                order: order++,
                status: true
            });
        });
    });
    return rows;
}

function buildMerchantRows() {
    const rows = [];
    const menus = merchantAccess.menus() || [];
    menus.forEach((item, mi) => {
        // skip pure section headers without an id
        if (!item.id) return;
        rows.push({
            panel: "merchant",
            pageId: item.id,
            parentId: null,
            label: item.title,
            route: item.page || "",
            icon: item.icon || "",
            svg: "",
            access: [],
            order: mi,
            status: true
        });
        (item.submenu || []).forEach((sub, si) => {
            rows.push({
                panel: "merchant",
                pageId: sub.id,
                parentId: item.id,
                label: sub.title,
                route: sub.page || "",
                icon: sub.icon || "",
                svg: "",
                access: [],
                order: si,
                status: true
            });
        });
    });
    return rows;
}

/**
 * Cleanup: remove duplicate permission_master rows.
 *
 * Duplicate rows (same panel + parentId + label, differing only in pageId or _id)
 * make the Admin Panel sidebar show the same module more than once under a section
 * (e.g. "BIN Configuration" appearing multiple times under Masters).
 *
 * `seedRows` is the list of rows the seed just upserted; its (panel, pageId)
 * pairs are the canonical ids. Within each duplicate group it keeps the best row:
 *   1. a row whose pageId is the canonical seed id, so the row the seed would
 *      (re)create wins — works for BOTH panels (admin slug ids and merchant
 *      item.id / sub.id values)
 *   2. enabled rows (status: true) over disabled ones
 *   3. rows with a non-empty route (canonical page) over stale/empty-route rows
 *   4. lowest order, then earliest createdAt
 * and deletes the rest. Idempotent — safe to run on every seed.
 */
async function cleanupDuplicates(seedRows) {
    const rows = await PermissionMaster.find({}).lean();

    // (panel, pageId) pairs the seed just wrote — the canonical rows to keep
    const canonicalIds = new Set(seedRows.map(r => `${r.panel}|${r.pageId}`));

    // Group by (panel, parentId, normalized label)
    const groups = new Map();
    for (const row of rows) {
        const key = `${row.panel}|${row.parentId || ""}|${String(row.label || "").trim().toLowerCase()}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }

    const dupGroups = [...groups.values()].filter(g => g.length > 1);
    if (dupGroups.length === 0) {
        console.log("Cleanup: no duplicate permission_master rows found.");
        return { deleted: 0, reparented: 0 };
    }

    const rank = (r) => [
        canonicalIds.has(`${r.panel}|${r.pageId}`) ? 0 : 1,
        r.status === true ? 0 : 1,
        String(r.route || "").trim() ? 0 : 1,
        r.order || 0,
        r.createdAt ? new Date(r.createdAt).getTime() : 0
    ];

    let deleted = 0;
    let reparented = 0;

    for (const group of dupGroups) {
        const sorted = [...group].sort((a, b) => {
            const ra = rank(a);
            const rb = rank(b);
            for (let i = 0; i < ra.length; i++) {
                if (ra[i] !== rb[i]) return ra[i] - rb[i];
            }
            return 0;
        });
        const keep = sorted[0];
        const dupRows = sorted.slice(1);
        const dupIds = dupRows.map(r => r._id);

        // If this group is a top-level PARENT (parentId null), children of the
        // removed duplicate parents would become orphans. Re-parent them to the
        // kept parent's pageId so they don't silently vanish from the menu.
        let reparentedCount = 0;
        if (!keep.parentId) {
            const removedPageIds = dupRows.map(r => r.pageId).filter(Boolean);
            if (removedPageIds.length > 0) {
                const rep = await PermissionMaster.updateMany(
                    { panel: keep.panel, parentId: { $in: removedPageIds } },
                    { $set: { parentId: keep.pageId } }
                );
                reparentedCount = rep.modifiedCount || 0;
                reparented += reparentedCount;
            }
        }

        const res = await PermissionMaster.deleteMany({ _id: { $in: dupIds } });
        deleted += res.deletedCount || 0;

        console.log(`[CLEANUP] [${keep.panel}] "${keep.label}" (parentId=${keep.parentId || "root"}) — kept pageId=${keep.pageId}; removed ${dupRows.length} duplicate(s)${reparentedCount ? `, re-parented ${reparentedCount} child row(s)` : ""}`);
    }

    return { deleted, reparented };
}

async function run() {
    if (!config.mongoDB) {
        console.error("MONGODB_URI is not configured. Aborting.");
        process.exit(1);
    }

    await mongoose.connect(config.mongoDB);
    console.log("Connected to MongoDB");

    const rows = [...buildAdminRows(), ...buildMerchantRows()];
    console.log(`Prepared ${rows.length} permission_master rows`);

    let created = 0;
    let updated = 0;
    for (const row of rows) {
        const res = await PermissionMaster.updateOne(
            { panel: row.panel, pageId: row.pageId },
            { $set: row },
            { upsert: true }
        );
        if (res.upsertedCount) created += 1;
        else if (res.modifiedCount) updated += 1;
    }

    // Remove stale duplicate rows created by older seeds (e.g. "BIN Configuration"
    // appearing twice under Masters). Keeps the canonical row, deletes the rest.
    const { deleted: removedDuplicates, reparented } = await cleanupDuplicates(rows);

    console.log(`Done. Created: ${created}, Updated: ${updated}, Unchanged: ${rows.length - created - updated}. Cleanup: removed ${removedDuplicates} duplicate row(s)${reparented ? `, re-parented ${reparented} child row(s)` : ''}`);
    await mongoose.disconnect();
    process.exit(0);
}

run().catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
});

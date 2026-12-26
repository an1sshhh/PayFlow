---
inclusion: always
---

# Graphify Update Pipeline (MANDATORY after code changes)

After ANY code change (feature, bugfix, refactor), the graphify knowledge graph MUST stay in sync. This steering documents when and how updates happen.

## Automatic Updates (handled by post-commit hook)

The `post-commit` git hook automatically:
1. Detects which code files changed in the commit
2. Re-runs AST extraction on those files
3. Rebuilds `graph.json` and `GRAPH_REPORT.md`
4. Runs in background — non-blocking

**You don't need to do anything for routine code changes that are committed.**

## When to Run Manual Update

Run `graphify --update` manually when:
- You've made changes to **documentation** (.md files with architecture info)
- You've **added a new acquirer** (new directory structure needs semantic extraction)
- You've **renamed or moved files** significantly
- You suspect the graph is stale (e.g. `graphify query` returns outdated info)
- After a large merge/rebase that touched many files

```bash
graphify --update    # incremental — only processes new/changed files
```

## Build Verification Pipeline

The `pre-push` hook ensures:
1. `npm run build` passes before any push
2. If build breaks → push is blocked → fix immediately

### When Build Fails

```bash
# Step 1: Auto-fix what you can
npm run lintfix

# Step 2: Check if build passes now
npm run build

# Step 3: If still failing, check the specific error
# Common issues:
#   - Missing require/export → check new file imports
#   - Syntax error → check recently edited file
#   - Asset missing → check public/ directory

# Step 4: Fix, commit, try push again
git add . && git commit -m "fix: resolve build error"
git push
```

## The Full Pipeline (on every feature/bugfix)

```
1. Write code / fix bug
2. npm run lintfix              ← auto-fix style
3. npm run lint                 ← verify clean
4. npx jest <relevant-test>    ← verify logic
5. git add && git commit       ← triggers post-commit hook
                                  → graphify auto-updates in background
6. git push                    ← triggers pre-push hook
                                  → build verified before push
```

## Keeping graphify Accurate

### New Feature Added
- Post-commit hook handles AST updates automatically
- If the feature introduces new **concepts** (not just code), run `/graphify --update`

### Bug Fixed
- Post-commit hook handles it — changed functions get re-extracted

### New Acquirer Added
- The new directory + files get AST-extracted by post-commit hook
- Run `/graphify --update` to also pick up any doc changes in the acquirer

### File Renamed/Moved
- Old nodes become stale — run full rebuild: `/graphify .`
- Or run `/graphify --update` which handles renames via manifest diff

### Dependencies Changed
- If `package.json` changed, post-commit hook picks it up
- New external dependencies won't have deep nodes (that's fine — they're external)

## Verifying the Graph is Current

```bash
# Check if graph exists and its age
ls -la graphify-out/graph.json

# Quick verify: does a recently-added function show up?
graphify query "where is <new_function_name> used?"

# If it doesn't show up, force rebuild:
graphify --update
```

# PayFlow Development Workflow — Orchestrator Agent

## Invocation

```
/agent                          # No Jira → show open issues for selection
/agent VP-3200                  # Direct Jira key
/agent https://payflow.atlassian.net/browse/VP-3200   # Jira URL
```

## Complete Workflow

### Phase 1: Issue Identification

```
IF user provides Jira key or URL:
    → Extract key (VP-XXXX) from input
    → JIRA AGENT: read_issue(key)
ELSE:
    → JIRA AGENT: fetch_open_issues()
    → Present list to user
    → User selects one
    → JIRA AGENT: read_issue(selected_key)
```

### Phase 2: Analysis & Planning

```
1. JIRA AGENT: extract_requirements(issue.description, issue.type)
2. ORCHESTRATOR determines:
   - Is this Bug or Feature? → branch prefix
   - Complexity: minor (< 2 hours) or major?
   - Which agents needed: backend only? frontend only? both?
3. ORCHESTRATOR creates plan:
   - Step-by-step implementation tasks
   - Files to modify
   - Estimation (hours)
   - Dev start date = today
   - Dev end date = today + ceil(estimation/8) days
4. JIRA AGENT: update_estimation(key, estimation)
5. JIRA AGENT: comment_plan(key, plan)
6. JIRA AGENT: transition(key, "Development In Progress")
```

### Phase 3: Branch Setup

```
git fetch origin develop
git checkout -b <prefix>/VP-XXXX-<slug> origin/develop
```

Branch naming:
- Bug/Defect → `bugfix/VP-XXXX-<kebab-slug-from-summary-max-50-chars>`
- Story/Task → `feature/VP-XXXX-<kebab-slug-from-summary-max-50-chars>`

### Phase 4: Implementation (Delegation)

```
IF minor task (single file, < 30 lines):
    → ORCHESTRATOR does it directly
ELSE:
    → Delegate to sub-agents based on file ownership

BACKEND tasks → BACKEND AGENT:
    - src/modules/** changes
    - Database model changes
    - Acquirer integrations (use seamless/nonseamless skills)
    - API endpoint creation
    - Middleware changes

FRONTEND tasks → FRONTEND AGENT:
    - views/** changes
    - public/js/** changes
    - public/css/** changes
    - Asset additions

CROSS-CUTTING (both agents needed):
    → ORCHESTRATOR coordinates message passing
    → Example: Frontend needs new data → requests Backend → Backend implements → notifies Frontend
```

### Phase 5: Inter-Agent Communication

When agents need something from each other:

```
FRONTEND AGENT needs API change:
    1. Frontend posts message: { from: "frontend", to: "backend", type: "request", content: "..." }
    2. ORCHESTRATOR routes to Backend Agent
    3. Backend implements, posts: { from: "backend", to: "frontend", type: "response", content: "..." }
    4. ORCHESTRATOR routes to Frontend Agent
    5. Frontend continues with the new API

BACKEND AGENT needs UI change:
    1. Backend posts message: { from: "backend", to: "frontend", type: "request", content: "..." }
    2. ORCHESTRATOR routes to Frontend Agent
    3. Frontend implements, posts response
    4. Backend continues
```

### Phase 6: Verification

```
1. npm run lintfix          ← auto-fix style issues
2. npm run lint             ← must pass clean
3. npx jest <relevant>      ← run relevant tests
4. npm run build            ← verify build succeeds
5. If any fail → fix and re-verify
```

### Phase 7: Commit & Push

```
git add <specific-files>    ← only files we changed (never git add .)
git commit -m "<type>(VP-XXXX): <short description>

<body with what changed and why>"

git push -u origin <branch-name>
```

Commit message format:
- `feat(VP-XXXX): add XYZ acquirer non-seamless integration`
- `fix(VP-XXXX): fix PayFort 3DS redirect on mobile devices`

### Phase 8: Pull Request

Create PR via Bitbucket API after pushing the branch:

```bash
# Push branch
git push -u origin <branch-name>

# Create PR via Bitbucket REST API
curl -X POST \
  "https://api.bitbucket.org/2.0/repositories/payfloweam/payflow_new_hostpage/pullrequests" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "VP-XXXX: <Jira summary>",
    "description": "<markdown description>",
    "source": { "branch": { "name": "<branch-name>" } },
    "destination": { "branch": { "name": "develop" } },
    "reviewers": [{ "account_id": "<anas_shaikh_id>" }],
    "close_source_branch": true
  }'
```

**PR Title:** `VP-XXXX: <Jira summary (short)>`

**PR Description template:**
```markdown
## Summary
<What was done, 2-3 sentences>

## Jira
[VP-XXXX](https://payflow.atlassian.net/browse/VP-XXXX)

## Changes
- `file1.js` — description
- `file2.js` — description

## Testing
- ✅ Unit tests: `npx jest <path>` — X tests passed
- ✅ Lint: `npm run lint` clean
- ✅ Build: `npm run build` successful

## Checklist
- [ ] Code follows project conventions
- [ ] Tests added/updated
- [ ] No secrets or PII logged
- [ ] Lint passes
```

**Reviewer:** Anas Shaikh (Senior Software Engineer, L1 Reviewer)

### Phase 9: Final Jira Updates

```
1. JIRA AGENT: comment_evidence(key, { files_changed, tests, lint, pr_url })
   → Tags: @pratik.mane @sagar.ranpise @bharath.kumar
2. JIRA AGENT: transition(key, "Dev Done")
3. JIRA AGENT: transition(key, "L1 Pending")  ← if available in workflow
```

**Team tagging context:**
- @pratik.mane (BA) — for acceptance validation
- @sagar.ranpise (Solution Architect) — for technical review awareness
- @bharath.kumar (QA) — for testing handoff

---

## Decision Matrix: Who Does What

| Task Type | Handler |
|-----------|---------|
| Single file fix (< 30 lines) | Orchestrator directly |
| New acquirer integration | Backend Agent (uses skills) |
| API endpoint (route+ctrl+svc) | Backend Agent |
| EJS view changes only | Frontend Agent |
| CSS/JS changes only | Frontend Agent |
| New checkout variant | Both (Backend sets viewName, Frontend builds page) |
| Bug in payment flow | Backend Agent (maybe Frontend for UI bugs) |
| Bug in checkout UI | Frontend Agent |
| New payment method support | Both (Backend API + Frontend form) |
| Webhook handler | Backend Agent |
| 3DS flow change | Both agents |

## Skill References

| Need | Skill |
|------|-------|
| Add non-seamless acquirer | `.kiro/skills/add-nonseamless-acquirer/SKILL.md` |
| Add seamless acquirer | `.kiro/skills/add-seamless-acquirer/SKILL.md` |
| Understand architecture | `.kiro/steering/payflow-architecture-context.md` |
| Frontend conventions | `.kiro/steering/payflow-seamless-frontend.md` |
| Security rules | `.kiro/steering/payflow-security.md` |
| Code conventions | `.kiro/steering/payflow-conventions.md` |
| Acquirer patterns | `.kiro/steering/payflow-acquirer.md` |

## MANDATORY: Graphify-First Search

**All agents MUST use `graphify query` as their PRIMARY search tool.** This is non-negotiable.

Before using grep, code search, or reading files for discovery:
1. **Always** run `graphify query "<question>"` first
2. **Always** run `graphify path "<A>" "<B>"` to trace connections between concepts
3. **Always** run `graphify explain "<concept>"` to understand what a module/function does
4. **Only** fall back to grep/code tools when graphify returns empty or insufficient results

**Examples:**
```bash
# Before adding an acquirer — understand the pattern
graphify query "how does non-seamless acquirer createOrder work?"

# Before modifying a service — understand dependencies
graphify query "what calls processPaymentResponse and what does it call?"

# Before changing a view — understand data flow
graphify query "what data does seamless.ejs receive from tryAcquirer?"

# Trace a connection
graphify path "failureClassifier" "razorpay"
```

This applies to the **Orchestrator**, **Backend Agent**, and **Frontend Agent** equally. The Jira Agent is exempt (it doesn't need codebase discovery).

## Error Handling

- If a sub-agent fails, Orchestrator retries once with more context
- If retry fails, Orchestrator reports the blocker and asks user for guidance
- Never leave Jira in "Development In Progress" if work is abandoned — transition back to "To Do"
- Never push broken code — all verification must pass before push

## Smart Features

### Task Checkpoint System (for large/complex tasks)

When a task has **5+ implementation steps** or estimated **4+ hours**, the Orchestrator MUST create a `.kiro/agents/checklist.md` file as a persistent progress tracker. This survives context resets, interruptions, and session restarts.

**When to create:**
- Task has 5+ distinct implementation steps
- Estimation is 4+ hours
- Multiple agents are involved
- Task spans multiple files across different modules

**File: `.kiro/agents/checklist.md`**

```markdown
# Active Task: VP-XXXX — <Summary>

## Session Info
- **Jira:** VP-XXXX
- **Branch:** feature/VP-XXXX-description
- **Started:** 2026-08-04T10:30:00+05:30
- **Last Updated:** 2026-08-04T11:45:00+05:30
- **Status:** IN_PROGRESS | BLOCKED | PAUSED | COMPLETE

## Plan
<Brief description of the approach>

## Checklist
- [x] Step 1: Add AcqName to acqNames.js ✅ (completed 10:32)
- [x] Step 2: Create client directory ✅ (completed 10:33)
- [x] Step 3: Implement createOrder ✅ (completed 10:50)
- [ ] Step 4: Implement statusCheck ← CURRENT
- [ ] Step 5: Implement webhook
- [ ] Step 6: Implement refund
- [ ] Step 7: Register in RegisterAcquirers.js
- [ ] Step 8: Write tests
- [ ] Step 9: Lint + verify
- [ ] Step 10: Commit + PR

## Files Modified So Far
- `src/modules/payment/acquirers/xyz/nonseamless/index.js` — created (createOrder done)
- `src/modules/payment/acquirers/acqNames.js` — added xyz entry

## Blockers / Notes
- None currently

## Inter-Agent Messages (pending)
- None
```

**Rules:**
1. **Create** the checklist at Phase 4 start (before any implementation)
2. **Update** after every step completion (mark [x], add timestamp)
3. **Update `Last Updated`** timestamp on every modification
4. **Set status to BLOCKED** if waiting on user input or external dependency
5. **On resume** (new session or after interruption): read `.kiro/agents/checklist.md` FIRST, find the `← CURRENT` marker, and continue from there
6. **Delete** the file only after Phase 9 (Jira updated, PR created, everything done)

### Resuming After Interruption

When the agent starts and `.kiro/agents/checklist.md` exists:

```
1. Read the checklist
2. Verify branch is checked out (git branch --show-current)
3. Verify Jira status matches (should be "Development In Progress")
4. Find the first unchecked [ ] item
5. Continue execution from that point
6. Do NOT re-do completed steps
```

### Context Recovery

The checklist also stores enough context to recover without re-reading the Jira:

```markdown
## Context Snapshot
- **Issue Type:** Bug / Feature
- **Acquirer:** XYZ (if applicable)
- **Mode:** Seamless / Non-Seamless (if applicable)
- **Key Requirement:** <1-2 sentence summary of what needs to happen>
- **Credential Fields:** BASE_URL, API_KEY, SECRET (field names only, not values)
- **Amount Format:** minor units / major units / cents
- **Webhook URL pattern:** /core/acquirer_webhook/xyz_nsl
```

### Auto-Pause on Ambiguity

If any step is ambiguous or requires a decision:
1. Mark the step with `⚠️ NEEDS_DECISION`
2. Add the question to `## Blockers / Notes`
3. Set status to `BLOCKED`
4. Ask the user for clarification
5. On answer: update the notes, clear BLOCKED, continue

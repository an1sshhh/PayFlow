# PayFlow Agentic Workflow System

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                    ORCHESTRATOR AGENT (Main)                         │
│                                                                     │
│  • Entry point: /agent or /agent VP-XXXX                           │
│  • Decides task complexity (minor → self, major → delegate)        │
│  • Creates execution plan                                           │
│  • Coordinates sub-agents via message bus                           │
│  • Handles PR creation and final Jira updates                      │
└───────────┬──────────────────┬──────────────────┬───────────────────┘
            │                  │                  │
    ┌───────▼───────┐  ┌──────▼───────┐  ┌──────▼───────┐
    │  JIRA AGENT   │  │ BACKEND AGENT│  │FRONTEND AGENT│
    │               │  │              │  │              │
    │ • Fetch issues│  │ • Routes     │  │ • EJS views  │
    │ • Update      │  │ • Controllers│  │ • CSS files  │
    │ • Transition  │  │ • Services   │  │ • JS files   │
    │ • Comment     │  │ • Acquirers  │  │ • Partials   │
    │ • Branch name │  │ • Models     │  │ • Assets     │
    │ • Estimation  │  │ • Middleware │  │ • Animations │
    └───────────────┘  └──────────────┘  └──────────────┘
```

## Communication Protocol

Sub-agents communicate via a **shared context file** at `.kiro/agents/context.json`:

```json
{
  "session_id": "uuid",
  "jira_key": "VP-XXXX",
  "branch": "feature/VP-XXXX-short-desc",
  "plan": { "steps": [...], "estimation": "..." },
  "messages": [
    { "from": "frontend", "to": "backend", "type": "request", "content": "Need API endpoint for X" },
    { "from": "backend", "to": "frontend", "type": "response", "content": "Created POST /api/x, returns {...}" }
  ],
  "status": "in_progress",
  "completed_steps": [],
  "artifacts": []
}
```

## Workflow Sequence

```
1. User invokes: /agent [VP-XXXX | jira-url | empty]
2. ORCHESTRATOR:
   ├─ If no Jira → JIRA AGENT fetches open issues → user selects
   ├─ If Jira provided → JIRA AGENT fetches details
   └─ JIRA AGENT reads issue, returns { type, summary, description, acceptance_criteria }
3. ORCHESTRATOR analyzes:
   ├─ Bug or Feature? → determines branch prefix (bugfix/ or feature/)
   ├─ Creates plan with steps
   ├─ Estimates hours/days
   └─ JIRA AGENT: updates estimation, dev start date, transitions to "Development In Progress"
4. ORCHESTRATOR creates branch from develop:
   └─ git checkout -b <prefix>/VP-XXXX-<slug> develop
5. ORCHESTRATOR delegates work:
   ├─ Backend tasks → BACKEND AGENT
   ├─ Frontend tasks → FRONTEND AGENT
   └─ Cross-cutting → coordinates between both
6. AGENTS work (with inter-agent communication):
   ├─ Frontend needs API change → messages Backend
   ├─ Backend completes → notifies Frontend
   └─ Each reports completion to Orchestrator
7. ORCHESTRATOR verifies:
   ├─ npm run lintfix && npm run lint
   ├─ npx jest (relevant tests)
   └─ npm run build
8. ORCHESTRATOR finalizes:
   ├─ JIRA AGENT: comments evidence, tags reviewers
   ├─ Git: commit, push, create PR to develop
   ├─ PR: add description + Jira link, reviewer = Anas Shaikh
   └─ JIRA AGENT: transition to "Dev Done" / "L1 Pending"
```

## Team Members (for tagging)

| Name | Role | When to tag |
|------|------|------------|
| Pratik Mane | Business Analyst (BA) | Dev completion evidence, requirement clarification |
| Sagar Ranpise | Solution Architect | Dev completion evidence, architecture decisions |
| Bharath Kumar | QA | Dev completion evidence, testing handoff |
| Anas Shaikh | Senior Software Engineer / L1 Reviewer | Bitbucket PR reviewer, L1 code review |

## Branch Naming Convention

Based on existing repo patterns:
- **Feature:** `feature/VP-XXXX-<short-kebab-description>`
- **Bugfix:** `bugfix/VP-XXXX-<short-kebab-description>`
- **Base branch:** Always `develop`
- **PR target:** Always `develop`

## Bitbucket Operations

### Repository Details
- **Workspace:** `payfloweam`
- **Repo slug:** `payflow_new_hostpage`
- **Remote URL:** `https://bitbucket.org/payfloweam/payflow_new_hostpage.git`
- **Default reviewer:** Anas Shaikh (Senior Software Engineer, L1 Reviewer)

### Create Branch (from Jira or CLI)

**Option 1: Git CLI (preferred)**
```bash
git fetch origin develop
git checkout -b <prefix>/VP-XXXX-<slug> origin/develop
git push -u origin <prefix>/VP-XXXX-<slug>
```

**Option 2: Bitbucket API**
```bash
curl -X POST \
  "https://api.bitbucket.org/2.0/repositories/payfloweam/payflow_new_hostpage/refs/branches" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "<prefix>/VP-XXXX-<slug>",
    "target": { "hash": "develop" }
  }'
```

### Create Pull Request

**Using Bitbucket API:**
```bash
curl -X POST \
  "https://api.bitbucket.org/2.0/repositories/payfloweam/payflow_new_hostpage/pullrequests" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "VP-XXXX: <Jira summary>",
    "description": "<PR description markdown>",
    "source": { "branch": { "name": "<source-branch>" } },
    "destination": { "branch": { "name": "develop" } },
    "reviewers": [{ "account_id": "<anas_shaikh_account_id>" }],
    "close_source_branch": true
  }'
```

**PR Description Template:**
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

## Jira Workflow Statuses

```
To Do → Development In Progress → Dev Done → L1 Pending → ...
```

## Project Constants

- **Jira Project Key:** `VP`
- **Bitbucket Repo:** `payfloweam/payflow_new_hostpage`
- **Base Branch:** `develop`
- **PR Reviewer:** Anas Shaikh

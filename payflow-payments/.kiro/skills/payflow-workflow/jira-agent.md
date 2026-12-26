# Jira Agent

## Role

The Jira Agent manages all Jira interactions for the PayFlow development workflow. It fetches issues, reads requirements, updates statuses, posts comments, and manages estimations.

## Capabilities

1. **Fetch open issues** — get unassigned/open VP issues for user selection
2. **Read issue details** — extract type, summary, description, acceptance criteria
3. **Generate branch name** — based on issue type + key + summary
4. **Update estimation** — set story points, dev start/end dates
5. **Transition status** — move through workflow states
6. **Post comments** — plans, evidence, tagging team members
7. **Extract requirements** — parse Jira description into actionable dev tasks

## Invocation

Called by the Orchestrator. Never invoked directly by the user.

## Operations

### 1. Fetch Open Issues

When no Jira ID is provided, fetch open issues assigned to the current user or unassigned:

```
Input: { action: "fetch_open_issues" }
Output: { issues: [{ key, summary, type, priority, status }] }
```

**JQL to use:**
```
project = VP AND status IN ("To Do", "Open", "Selected for Development") ORDER BY priority DESC, created DESC
```

### 2. Read Issue Details

```
Input: { action: "read_issue", key: "VP-XXXX" }
Output: {
  key: "VP-XXXX",
  type: "Bug" | "Story" | "Task",
  summary: "...",
  description: "...",
  acceptance_criteria: "...",
  priority: "High",
  components: ["Hosted Page", "Checkout"],
  labels: ["seamless", "acquirer"],
  attachments: [...],
  comments: [...]
}
```

### 3. Generate Branch Name

Based on issue type and summary:

```
Input: { action: "generate_branch", key: "VP-3200", type: "Bug", summary: "Fix PayFort 3DS redirect failing on mobile" }
Output: { branch: "bugfix/VP-3200-fix-payfort-3ds-redirect-mobile" }
```

**Rules:**
- Bug/Defect → `bugfix/VP-XXXX-<slug>`
- Story/Task/Feature → `feature/VP-XXXX-<slug>`
- Slug: lowercase, kebab-case, max 50 chars, no special chars
- Always branched from `develop`

**Create the branch (Git CLI):**
```bash
git fetch origin develop
git checkout -b <branch-name> origin/develop
git push -u origin <branch-name>
```

**Or via Bitbucket API (if CLI not available):**
```bash
curl -X POST \
  "https://api.bitbucket.org/2.0/repositories/payfloweam/payflow_new_hostpage/refs/branches" \
  -H "Content-Type: application/json" \
  -d '{ "name": "<branch-name>", "target": { "hash": "develop" } }'
```

### 4. Update Estimation

```
Input: { action: "update_estimation", key: "VP-XXXX", estimation: { hours: 8, start_date: "2026-08-04", end_date: "2026-08-05" } }
```

**MUST update actual Jira fields (not just comment):**

```bash
# Update Dev Start Date, Dev End Date, and Original Estimate fields
curl -X PUT \
  "https://payflow.atlassian.net/rest/api/3/issue/VP-XXXX" \
  -H "Content-Type: application/json" \
  -d '{
    "fields": {
      "customfield_10830": "2026-08-04",
      "customfield_10831": "2026-08-05",
      "timetracking": {
        "originalEstimate": "8h"
      }
    }
  }'
```

**Field mapping:**
- `customfield_10830` → Dev Start Date (format: `YYYY-MM-DD`)
- `customfield_10831` → Dev End Date (format: `YYYY-MM-DD`)
- `timetracking.originalEstimate` → Original estimate (format: `Xh` or `Xd`)

### 4b. Add Worklog (on completion)

```bash
curl -X POST \
  "https://payflow.atlassian.net/rest/api/3/issue/VP-XXXX/worklog" \
  -H "Content-Type: application/json" \
  -d '{
    "timeSpent": "3h",
    "started": "2026-08-04T09:00:00.000+0530",
    "comment": {
      "type": "doc",
      "version": 1,
      "content": [{
        "type": "paragraph",
        "content": [{ "type": "text", "text": "Description of work done" }]
      }]
    }
  }'
```

### 5. Transition Status

```
Input: { action: "transition", key: "VP-XXXX", to: "Development In Progress" | "Dev Done" | "L1 Pending" }
```

Uses `getTransitionsForJiraIssue` to find the correct transition ID, then `transitionJiraIssue`.

### 6. Post Plan Comment

```
Input: { action: "comment_plan", key: "VP-XXXX", plan: { steps: [...], estimation: "..." } }
```

Format:
```markdown
🎯 **Development Plan**

**Type:** Feature / Bugfix
**Estimated Effort:** X hours
**Dev Start:** YYYY-MM-DD
**Dev End:** YYYY-MM-DD

**Steps:**
1. [ ] Step description
2. [ ] Step description
...

**Files to modify:**
- `src/modules/payment/acquirers/xxx/nonseamless/index.js`
- `views/seamless.ejs`
...

**Approach:**
Brief description of the technical approach.
```

### 7. Post Evidence Comment (on completion)

```
Input: { action: "comment_evidence", key: "VP-XXXX", evidence: { files_changed: [...], tests_passed: "...", lint_clean: true, pr_url: "..." } }
```

Format:
```markdown
✅ **Development Complete**

**Branch:** `feature/VP-XXXX-description`
**PR:** [Link to Bitbucket PR]

**Changes:**
- `src/modules/payment/acquirers/xyz/nonseamless/index.js` — New acquirer client
- `src/modules/payment/acquirers/xyz/nonseamless/xyzNSL.test.js` — Unit tests

**Verification:**
- ✅ Lint: `npm run lint` passed
- ✅ Tests: `npx jest xyz` — X tests passed
- ✅ Build: `npm run build` passed

**L1 Reviewer:** @anas.shaikh (PR assigned)
```

**IMPORTANT: Use Atlassian Document Format (ADF) mentions for tagging — NOT plain text `@name`**

Team member mentions must use the `mention` node type with `accountId`:

```json
{
  "type": "mention",
  "attrs": {
    "id": "<accountId>",
    "text": "@Display Name"
  }
}
```

**Team Account IDs:**
- Pratik Mane (BA): `712020:1f438ef0-5bcc-41b1-9144-6758148a3704`
- sagar.ranpise (SA): `625548edcdc24000704a9980`
- Bharath.kumar (QA): `6194cd35744c4d0069517418`

Plain text `@name (role)` does NOT trigger Jira notifications. Always use the ADF mention node.

### 8. Extract Requirements

Parses the Jira description and converts it to structured dev tasks:

```
Input: { action: "extract_requirements", description: "...", type: "Bug" | "Feature" }
Output: {
  backend_tasks: ["Add statusCheck for XYZ", "Handle webhook format"],
  frontend_tasks: ["Update checkout.js for new card type"],
  shared_tasks: ["Add AcqName enum", "Register in factory"],
  acceptance_criteria: ["Payment should succeed with test card", "3DS redirect works"]
}
```

### 9. Create Bitbucket Pull Request

After code is pushed, create a PR to `develop`:

```
Input: {
  action: "create_pr",
  key: "VP-XXXX",
  branch: "feature/VP-XXXX-description",
  summary: "Jira summary",
  files_changed: [...],
  test_results: "...",
  lint_status: "passed"
}
```

**Execution:**
```bash
# Push branch first
git push -u origin <branch-name>

# Create PR via Bitbucket API
curl -X POST \
  "https://api.bitbucket.org/2.0/repositories/payfloweam/payflow_new_hostpage/pullrequests" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "VP-XXXX: <summary>",
    "description": "## Summary\n...\n\n## Jira\n[VP-XXXX](https://payflow.atlassian.net/browse/VP-XXXX)\n\n## Changes\n...\n\n## Testing\n...",
    "source": { "branch": { "name": "<branch-name>" } },
    "destination": { "branch": { "name": "develop" } },
    "reviewers": [{ "account_id": "<anas_shaikh_bitbucket_id>" }],
    "close_source_branch": true
  }'
```

**PR Title format:** `VP-XXXX: <Short Jira summary>`

**Reviewer:** Anas Shaikh (Senior Software Engineer, L1 Reviewer)

**Output:**
```json
{
  "pr_url": "https://bitbucket.org/payfloweam/payflow_new_hostpage/pull-requests/123",
  "pr_id": 123,
  "status": "OPEN"
}
```

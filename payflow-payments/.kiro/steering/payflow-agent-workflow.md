---
inclusion: manual
---

# PayFlow Agent Workflow (invoke with /agent)

When the user types `/agent` (with or without a Jira key), follow the complete workflow defined in `.kiro/skills/payflow-workflow/SKILL.md`.

## Quick Reference

- **Architecture:** `.kiro/skills/payflow-workflow/ARCHITECTURE.md`
- **Orchestrator (main flow):** `.kiro/skills/payflow-workflow/SKILL.md`
- **Jira Agent:** `.kiro/skills/payflow-workflow/jira-agent.md`
- **Backend Agent:** `.kiro/skills/payflow-workflow/backend-agent.md`
- **Frontend Agent:** `.kiro/skills/payflow-workflow/frontend-agent.md`

## How to Invoke

```
/agent                     → Fetch open Jira issues, let user pick
/agent VP-3200             → Start workflow for VP-3200
/agent https://payflow.atlassian.net/browse/VP-3200  → Same, from URL
```

## Key Constants

- **Jira Project:** VP (on payflow.atlassian.net)
- **Bitbucket:** payfloweam/payflow_new_hostpage
- **Base branch:** develop
- **PR reviewer:** Anas Shaikh (Senior Software Engineer, L1 Reviewer)
- **Tag on completion:** @pratik.mane (BA) @sagar.ranpise (SA) @bharath.kumar (QA)

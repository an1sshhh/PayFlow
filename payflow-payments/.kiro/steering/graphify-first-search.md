---
inclusion: always
---

# Graphify-First Search Policy (MANDATORY)

**graphify is the PRIMARY search tool for this project.** Before using grep, code search, or file-reading tools for discovery, ALWAYS try graphify first.

## Search Priority Order

1. **`graphify query "<question>"`** — For ANY question about code structure, dependencies, data flow, module relationships, "where is X used", "what calls Y", "how does Z work"
2. **`graphify path "<A>" "<B>"`** — To trace connections between two concepts/modules
3. **`graphify explain "<concept>"`** — To understand what a specific node/module does
4. **grep/code tools** — ONLY as fallback when graphify doesn't have the answer (e.g. searching for a specific string literal, error message, or config value that isn't a named entity)

## When to Use graphify (USE FIRST — always)

- "Where is X defined?"
- "What calls/imports Y?"
- "How does module A connect to module B?"
- "What's the data flow for feature Z?"
- "Which acquirers use this utility?"
- "What depends on this file?"
- "Show me the architecture of X"
- "What's the relationship between these components?"
- Any question about code structure, imports, dependencies, or architecture

## When grep/code tools ARE acceptable (USE ONLY AS FALLBACK)

- Searching for a specific string literal (error message text, config value, magic number)
- Finding exact line numbers for an edit you're about to make
- Checking if a variable name exists in a specific file you're already editing
- Regex pattern matching for refactoring (find-and-replace)
- When graphify explicitly returns no results or insufficient context

## Execution Rule

```
BEFORE any search:
  1. Check: Does graphify-out/graph.json exist? (it should — it's maintained)
  2. If yes → run `graphify query "<your question>"` FIRST
  3. Only if graphify returns empty/insufficient → fall back to grep/code
  4. NEVER skip graphify and go straight to grep for architectural questions
```

## Why This Matters

- graphify returns **scoped subgraphs** with relationship context (what calls what, what depends on what)
- grep returns **raw text matches** with no semantic understanding
- graphify knows about cross-file relationships that grep cannot find
- graphify is 10x faster for architectural understanding than reading files one-by-one

## Anti-Patterns (DO NOT DO)

- ❌ Using grep to find "where is this function used" — graphify knows this
- ❌ Reading 5+ files to understand a flow — `graphify path` traces it in one command
- ❌ Using code search for "what depends on X" — graphify has the dependency graph
- ❌ Skipping graphify because "grep is simpler" — graphify is MORE informative

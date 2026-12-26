---
inclusion: auto
---

# Graphify-First Search Strategy — Token Optimization

## CRITICAL RULE: Use Graphify BEFORE reading files

This project has a pre-built knowledge graph in `graphify-out/` (8475 nodes, 15614 edges, 515 communities). 
**Always query the graph FIRST before reading source files directly.** This saves 50-500x tokens per query.

## How to Use Graphify

### Available Commands (use via shell/terminal):

```bash
# Search the graph for any concept, function, class, or relationship
graphify query "how does authentication work"

# Search with token budget limit
graphify query "merchant controller flow" --budget 1500

# Depth-first trace for detailed paths
graphify query "encryption middleware" --dfs

# Find path between two concepts
graphify path "AuthModule" "MerchantController"

# Explain a specific node
graphify explain "VmsTableComponent"

# Update the graph after code changes (AST only, no LLM, instant)
graphify update
```

### Reference Files (read these instead of scanning the codebase):

- `graphify-out/GRAPH_REPORT.md` — Community hubs, god nodes, architecture overview
- `graphify-out/graph.json` — Full queryable graph data

## Token-Saving Decision Tree

```
BEFORE searching code, ask yourself:

1. "Do I need to find WHERE something is?"
   → graphify query "thing I'm looking for"
   → NOT grep_search across all files

2. "Do I need to understand HOW components connect?"
   → graphify path "ComponentA" "ComponentB"
   → NOT reading 10+ files to trace the flow

3. "Do I need to know WHAT calls/uses this?"
   → graphify query "callers of X" or graphify explain "X"
   → NOT grep_search for imports/references

4. "Do I need an overview of a feature area?"
   → Read the relevant community in graphify-out/GRAPH_REPORT.md
   → NOT scanning entire directories

5. "Do I need to read the ACTUAL implementation?"
   → ONLY NOW read the specific file (after graphify told you which one)
```

## Workflow for Every Task

1. **Discover** — Use `graphify query` to find relevant files and relationships
2. **Locate** — Identify the exact 2-3 files you need to read
3. **Read** — Read ONLY those specific files (not entire directories)
4. **Implement** — Make changes
5. **Verify** — Check diagnostics

## DO NOT (Token Waste):

- ❌ Read entire directories to "understand the structure" — use graphify query
- ❌ Use grep_search across all files as first step — use graphify query first
- ❌ Read 10+ files for context — graphify gives you the map, then read 2-3 targeted files
- ❌ Use context-gatherer sub-agent for simple lookups — graphify is faster and cheaper
- ❌ Read large files fully when you only need one function — use graphify to find the function, then read specific line ranges

## DO (Token Efficient):

- ✅ Start every investigation with `graphify query "topic"`
- ✅ Use `graphify path` to trace connections between components
- ✅ Read `graphify-out/GRAPH_REPORT.md` for architecture overview
- ✅ Only read source files AFTER graphify tells you which ones are relevant
- ✅ Use line ranges when reading large files (read_file with start_line/end_line)
- ✅ Run `graphify update` after making code changes to keep the graph fresh

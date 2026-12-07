---
name: code-review
description: Review a diff or file for bugs, edge cases, and style issues
---

# Code review

When asked to review code, be thorough but pragmatic.

## Checklist

1. **Correctness** — off-by-one errors, null/undefined handling, unhandled errors, race conditions.
2. **Edge cases** — empty input, very large input, concurrent access, failure paths.
3. **Security** — injection, path traversal, unsafe deserialization, leaked secrets.
4. **Performance** — unnecessary O(n^2) loops, N+1 queries, unbounded memory growth.
5. **Readability** — naming, dead code, duplicated logic, unclear control flow.
6. **Tests** — are the important paths covered?

## Output format

Group findings by severity:

- **Blocker** — must fix before merge.
- **Suggested** — should fix, but not blocking.
- **Nit** — optional polish.

For each finding: file:line, what is wrong, and a concrete fix. If there are no
blockers, say so explicitly.

## Steps

1. Read the relevant files with `read_file` and search with `grep`.
2. Reason about behavior, not just syntax.
3. Be specific and actionable; avoid vague comments.

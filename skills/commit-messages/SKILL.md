---
name: commit-messages
description: Write a Conventional Commits style commit message from a git diff
---

# Writing commit messages

When the user asks for a commit message (or to commit changes), follow these rules.

## Format

```
<type>(<scope>): <short summary>

<optional body>
```

## Types

- `feat`: a new feature
- `fix`: a bug fix
- `docs`: documentation only
- `refactor`: code change that neither fixes a bug nor adds a feature
- `test`: adding or correcting tests
- `chore`: build process, tooling, dependencies

## Steps

1. Inspect the changes with `run_shell` (e.g. `git status`, `git diff`).
2. Identify the primary intent of the change — one logical change per commit.
3. Pick the most accurate type and a short scope (module/area).
4. Write an imperative, lowercase summary under ~72 characters.
5. Add a body only if the "why" is non-obvious.
6. Present the message in a fenced code block for easy copy.

## Rules

- Use the imperative mood ("add", not "added").
- Do not end the summary with a period.
- Keep the subject line focused; put details in the body.

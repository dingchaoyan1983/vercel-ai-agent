# Markdown Cheat Sheet

A practical reference for the syntax used across this workspace. Each section
shows the raw syntax in a fenced block, followed by what it renders as.

## Headings

```markdown
# Heading 1
## Heading 2
### Heading 3
```

Renders as three heading levels, largest to smallest. `#` needs a space after it.

## Emphasis

```markdown
**bold**
*italic*
~~strikethrough~~
```

Renders as **bold**, *italic*, and ~~strikethrough~~ text. Use `_` instead of `*`
if you prefer: `_italic_` and `__bold__`.

## Lists

```markdown
- Unordered item
- Another item

1. Ordered item
2. Another item

- Parent item
  - Nested item

- [ ] Open task
- [x] Done task
```

Renders as bullet lists, numbered lists, indented sub-lists, and checkbox task
lists (checkboxes are interactive on GitHub).

## Links and Images

```markdown
[Example site](https://example.com)
[Relative link](example.md)
![Alt text](https://example.com/image.png)
```

Renders as a clickable link, a link to a local file, and an inline image. The
text in square brackets is the label; the parentheses hold the target.

## Code

```markdown
Use `inline code` for short snippets.

```js
console.log("Hello, world!");
```
```

Inline code renders in a monospace font with a subtle background. Fenced blocks
render as a code box; the language tag after the backticks enables syntax
highlighting.

## Tables

```markdown
| Syntax | Result |
| ------ | ------ |
| `**bold**` | **bold** |
| `*italic*` | *italic* |
```

Renders as a two-column table. The second row of dashes separates the header
from the body; pipes do not need to line up.

## Blockquotes

```markdown
> Quoted text.
> Continues on the next line.
```

Renders as indented text with a vertical bar on the left. Blockquotes can nest
with `>>` and contain other Markdown elements.

## Horizontal Rules

```markdown
---
```

Renders as a full-width divider line. Use three or more `-`, `*`, or `_` on
their own line, with blank lines around them.

## Escaping Special Characters

```markdown
\*not italic\*
\# not a heading
\`not code\`
```

Renders the literal characters instead of applying formatting. Put a backslash
before any character that Markdown would otherwise interpret.

## Further Reading

- [CommonMark specification](https://example.com)
- [Back to the example](example.md)

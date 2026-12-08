# vercel-agent

A local, single-operator agent app. Each `userId` gets an isolated workspace,
skills, MCP config and (from now on) conversations; isolation is a convenience
for a trusted local operator, not authentication.

## Language

**Session**:
One complete conversation — an ordered sequence of Messages plus a title and
timestamps. A user can have many Sessions; a Session belongs to exactly one user.
_Avoid_: conversation, thread, chat

**Message**:
One AI SDK `UIMessage` inside a Session (user or assistant, including tool calls
and data parts). Messages are ordered within their Session and are the unit of
persistence.
_Avoid_: turn, entry, event, record

**userId**:
A label identifying one isolated space (workspace, skills, MCP config, Sessions).
It is a local isolation key for a trusted operator, never an authentication
identity.
_Avoid_: account, login, tenant, owner

**Skill**:
A named, on-demand instruction set that may bundle supporting reference
files and scripts for the agent to read.
_Avoid_: prompt, plugin, tool

**Agent Engine**:
The transport-independent runtime: model calls, tools, MCP servers, skills,
Session storage and the message-stream events. HTTP layers only encode requests
and responses around it.
_Avoid_: agent core, runtime, backend logic

**MCP tool**:
A tool offered to the agent by a configured MCP server. Its name is
`<server>__<tool>`, so tools from different servers never collide.
_Avoid_: plugin, MCP function, extension

**Attachment**:
An image or text file the user adds to a Message. It is part of that Message,
so it is stored with the Session and shown again when the Session is restored.
_Avoid_: upload, document, asset

# Sessions and Messages are stored in two tables per user

Each user gets `users/<userId>/sessions.db` with `sessions` (one row per
Session: id, title, timestamps) and `messages` (one row per Message: session id,
seq, id, role, parts JSON, metadata JSON). A turn replaces all of a session's
message rows inside one transaction.

Why: per-message rows let the UI paginate or search Messages, allow single
Message edits without rewriting a blob, and keep the list query off the message
bodies. The previous single-row design with a `messages` JSON column was the
smaller initial change, but it forces a migration the moment any per-message read
appears, and hides individual Messages from SQL. Full-replace writes are still
used: the stream already produces the whole `UIMessage[]` each turn, so diffing
prefixes would only add complexity.

Considered: `better-sqlite3` (rejected: native build + Turbopack external config)
vs the built-in `node:sqlite` (chosen); one shared database with a `user_id`
column (rejected: per-user files keep the existing `users/<id>/` isolation and
make user deletion a directory delete).

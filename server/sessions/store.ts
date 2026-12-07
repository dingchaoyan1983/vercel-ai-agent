import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { UIMessage } from 'ai';
import type { Session, SessionMeta } from '@shared/types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL,
  role TEXT NOT NULL,
  parts TEXT NOT NULL,
  metadata TEXT,
  PRIMARY KEY (session_id, seq)
);
CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions (updated_at DESC);
`;

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidSessionId(raw: string | null | undefined): raw is string {
  return typeof raw === 'string' && SESSION_ID_RE.test(raw);
}

function openDb(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  db.exec('PRAGMA busy_timeout = 2000');
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

/** First user text, collapsed and truncated — the session's default title. */
function deriveTitle(messages: UIMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user');
  const text = (firstUser?.parts ?? [])
    .flatMap((p) => (p.type === 'text' ? [p.text] : []))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, 40) : 'Untitled session';
}

export function listSessions(dbPath: string, limit = 50): SessionMeta[] {
  const db = openDb(dbPath);
  try {
    const rows = db
      .prepare('SELECT id, title, created_at, updated_at FROM sessions ORDER BY updated_at DESC LIMIT ?')
      .all(limit) as unknown as {
      id: string;
      title: string;
      created_at: number;
      updated_at: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  } finally {
    db.close();
  }
}

export function getSession(dbPath: string, id: string): Session | null {
  const db = openDb(dbPath);
  try {
    const row = db
      .prepare('SELECT id, title, created_at, updated_at FROM sessions WHERE id = ?')
      .get(id) as unknown as
      | { id: string; title: string; created_at: number; updated_at: number }
      | undefined;
    if (!row) return null;
    const messages = db
      .prepare('SELECT id, role, parts, metadata FROM messages WHERE session_id = ? ORDER BY seq')
      .all(id) as unknown as {
      id: string;
      role: UIMessage['role'];
      parts: string;
      metadata: string | null;
    }[];
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        parts: JSON.parse(m.parts) as UIMessage['parts'],
        ...(m.metadata === null ? {} : { metadata: JSON.parse(m.metadata) }),
      })) as UIMessage[],
    };
  } finally {
    db.close();
  }
}

/**
 * Replace a session's messages in one transaction. The title is derived once,
 * on create, and never overwritten by later turns.
 */
export function saveSession(dbPath: string, id: string, messages: UIMessage[]): SessionMeta {
  const now = Date.now();
  const db = openDb(dbPath);
  try {
    const existing = db
      .prepare('SELECT title, created_at FROM sessions WHERE id = ?')
      .get(id) as unknown as { title: string; created_at: number } | undefined;
    const title = existing?.title ?? deriveTitle(messages);
    const createdAt = existing?.created_at ?? now;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO sessions (id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`,
      ).run(id, title, createdAt, now);
      db.prepare('DELETE FROM messages WHERE session_id = ?').run(id);
      const insert = db.prepare(
        'INSERT INTO messages (session_id, seq, id, role, parts, metadata) VALUES (?, ?, ?, ?, ?, ?)',
      );
      messages.forEach((message, seq) => {
        insert.run(
          id,
          seq,
          message.id,
          message.role,
          JSON.stringify(message.parts),
          message.metadata === undefined ? null : JSON.stringify(message.metadata),
        );
      });
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return { id, title, createdAt, updatedAt: now };
  } finally {
    db.close();
  }
}

/** True when `next` starts with every message of `prev` (by id). */
function isMessagePrefix(prev: UIMessage[], next: UIMessage[]): boolean {
  if (prev.length > next.length) return false;
  return prev.every((message, index) => message.id === next[index].id);
}

/**
 * Write only if the stored messages are a prefix of `messages`. This keeps a
 * stale client history (e.g. one that missed an assistant reply) from deleting
 * newer stored messages.
 */
export function saveSessionIfExtends(
  dbPath: string,
  id: string,
  messages: UIMessage[],
): SessionMeta | null {
  const existing = getSession(dbPath, id);
  if (existing && !isMessagePrefix(existing.messages, messages)) return null;
  return saveSession(dbPath, id, messages);
}

export function renameSession(dbPath: string, id: string, title: string): boolean {
  const db = openDb(dbPath);
  try {
    const result = db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id);
    return Number(result.changes) > 0;
  } finally {
    db.close();
  }
}

export function deleteSession(dbPath: string, id: string): boolean {
  const db = openDb(dbPath);
  try {
    const result = db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  } finally {
    db.close();
  }
}

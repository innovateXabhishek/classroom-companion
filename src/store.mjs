import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), {recursive: true});
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS schools (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata'
    );
    CREATE TABLE IF NOT EXISTS people (
      id INTEGER PRIMARY KEY, school_id INTEGER NOT NULL REFERENCES schools, name TEXT NOT NULL,
      telegram_id TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS school_roles (
      person_id INTEGER REFERENCES people, role TEXT CHECK (role IN ('coordinator','teacher')),
      PRIMARY KEY (person_id, role)
    );
    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY, school_id INTEGER NOT NULL REFERENCES schools, grade TEXT NOT NULL,
      name TEXT NOT NULL, UNIQUE (school_id, name COLLATE NOCASE)
    );
    CREATE TABLE IF NOT EXISTS members (
      class_id INTEGER REFERENCES classes, person_id INTEGER REFERENCES people,
      role TEXT CHECK (role IN ('teacher','student')), PRIMARY KEY (class_id, person_id, role)
    );
    CREATE TABLE IF NOT EXISTS invites (
      token_hash TEXT PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes,
      person_id INTEGER NOT NULL REFERENCES people, role TEXT NOT NULL CHECK (role IN ('student','teacher')),
      expires INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS assignments (
      id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes,
      author_id INTEGER NOT NULL REFERENCES people, title TEXT NOT NULL, instructions TEXT NOT NULL,
      due INTEGER NOT NULL, created INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      cancelled INTEGER
    );
    CREATE TABLE IF NOT EXISTS work (
      id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments,
      student_id INTEGER NOT NULL REFERENCES people, status TEXT NOT NULL DEFAULT 'assigned'
      CHECK (status IN ('assigned','acknowledged','in_progress','blocked','submitted','needs_revision','completed')),
      changed INTEGER NOT NULL, note TEXT, ack_at INTEGER, UNIQUE (assignment_id, student_id)
    );
    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL REFERENCES work, body TEXT,
      kind TEXT, name TEXT, mime TEXT, bytes BLOB, preview BLOB, photo_note TEXT,
      fingerprint TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE (work_id,fingerprint)
    );
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL REFERENCES work,
      submission_id INTEGER NOT NULL REFERENCES submissions, teacher_id INTEGER NOT NULL REFERENCES people,
      body TEXT NOT NULL, verdict TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes, work_id INTEGER REFERENCES work,
      actor INTEGER REFERENCES people, assignment_id INTEGER REFERENCES assignments, kind TEXT NOT NULL,
      detail TEXT, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, to_person INTEGER REFERENCES people, chat TEXT,
      assignment_id INTEGER REFERENCES assignments, work_id INTEGER REFERENCES work, version INTEGER,
      kind TEXT NOT NULL, text TEXT NOT NULL, next_at INTEGER NOT NULL, sent_at INTEGER, dropped_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0, markup TEXT
    );
    CREATE TABLE IF NOT EXISTS reminder_keys (
      key TEXT PRIMARY KEY, work_id INTEGER NOT NULL REFERENCES work, reason TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS request_keys (
      key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS operations (
      key TEXT PRIMARY KEY, result TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_context (
      telegram_id TEXT PRIMARY KEY, work_id INTEGER REFERENCES work, class_id INTEGER REFERENCES classes
    );
    CREATE TABLE IF NOT EXISTS bot_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS work_student ON work(student_id);
    CREATE INDEX IF NOT EXISTS event_class ON events(class_id, id DESC);
    CREATE INDEX IF NOT EXISTS queue_due ON outbox(next_at) WHERE sent_at IS NULL AND dropped_at IS NULL;
  `);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {db, get, all, run, atomic};
}

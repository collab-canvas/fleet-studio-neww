'use strict';
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

// All queries use bound parameters (never string interpolation) -> SQL injection safe.
// Prepared statements are cached (bounded): preparing a new statement object for every call created a steady stream of
// native objects that only the garbage collector could free.
const stmts = new Map();
function prep(sql) {
  let st = stmts.get(sql);
  if (st) { stmts.delete(sql); stmts.set(sql, st); return st; }     // keep most recently used last
  st = db.prepare(sql);
  stmts.set(sql, st);
  if (stmts.size > 250) stmts.delete(stmts.keys().next().value);
  return st;
}
const get = (sql, ...p) => prep(sql).get(...p);
const all = (sql, ...p) => prep(sql).all(...p);
const run = (sql, ...p) => prep(sql).run(...p);
const insert = (sql, ...p) => Number(prep(sql).run(...p).lastInsertRowid);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; }
}
const now = () => new Date().toISOString();

module.exports = { db, get, all, run, insert, tx, now };

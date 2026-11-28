#!/usr/bin/env node
'use strict';
// One-off copy of Mission Control's SQLite database into Postgres (MC task bfe7213d).
//
//   DATABASE_URL=postgresql://... node scripts/migrate-sqlite-to-postgres.js --sqlite <file> [--truncate] [--verify-only]
//   node scripts/migrate-sqlite-to-postgres.js --sqlite <file> --api http://<mc-host>:3100 [--truncate] [--verify-only]
//
// --api goes through POST /api/admin/import (src/lib/import.js, live only while the app has
// MC_IMPORT_ENABLED=1) with INTERNAL_API_SECRET, so the database never has to be exposed.
//
// Reads the SQLite file read-only (use a .backup copy, not the live file), converts each
// column by its Prisma type (DateTime: epoch ms or ISO text -> Date, Boolean: 0/1, Json:
// text -> value), inserts in chunks, then compares row counts table by table.
// --truncate empties every Postgres table first (for the final copy at cutover).
// Exit 0 only when every table's count matches.

const { DatabaseSync } = require('node:sqlite');
const { PrismaClient, Prisma } = require('@prisma/client');

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const file = opt('--sqlite');
const apiUrl = opt('--api');
const truncate = argv.includes('--truncate');
const verifyOnly = argv.includes('--verify-only');
if (!file) {
  console.error('usage: [DATABASE_URL=...] node scripts/migrate-sqlite-to-postgres.js --sqlite <file> [--api <mc url>] [--truncate] [--verify-only]');
  process.exit(2);
}

// Parents before children (Mission -> AgentState, Message -> Chat).
const ORDER = ['AgentState', 'Mission', 'Idea', 'DataStore', 'Chat', 'Message', 'AgentEvent', 'Claim', 'Collector', 'Project', 'UsageHourly', 'AuthProfile'];
const CHUNK = 500;

const delegate = (prisma, model) => prisma[model[0].toLowerCase() + model.slice(1)];

function toDate(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'bigint') return new Date(Number(v));
  if (/^\d+$/.test(String(v))) return new Date(Number(v));
  const d = new Date(String(v).includes('T') || String(v).endsWith('Z') ? v : `${String(v).replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`bad date: ${v}`);
  return d;
}

function convert(row, fields) {
  const out = {};
  for (const f of fields) {
    let v = row[f.name];
    if (v === undefined) continue;
    if (v === null) {
      out[f.name] = f.type === 'Json' ? Prisma.DbNull : null;
      continue;
    }
    switch (f.type) {
      case 'DateTime': v = toDate(v); break;
      case 'Boolean': v = Boolean(Number(v)); break;
      case 'Int': v = Number(v); break;
      case 'Float': v = Number(v); break;
      case 'Json':
        if (typeof v === 'string') {
          try { v = JSON.parse(v); } catch { /* plain text stays a JSON string */ }
        }
        break;
      default: v = typeof v === 'bigint' ? Number(v) : v;
    }
    out[f.name] = v;
  }
  return out;
}

// Target: Prisma on DATABASE_URL, or the import endpoint of a running Mission Control.
function target() {
  if (!apiUrl) {
    const prisma = new PrismaClient();
    return {
      truncate: () => prisma.$executeRawUnsafe(`TRUNCATE ${ORDER.map((m) => `"${m}"`).join(', ')} CASCADE`),
      insert: (model, rows) => delegate(prisma, model).createMany({ data: rows }),
      count: (model) => delegate(prisma, model).count(),
      close: () => prisma.$disconnect(),
    };
  }
  process.env.MC_API_URL = apiUrl;
  const { call } = require('../src/lib/mc-client');
  let counts = null;
  const post = (body) => call('admin/import', body, { timeoutMs: 120000 });
  return {
    truncate: () => post({ action: 'truncate' }),
    // JSON: Dates become ISO strings; Prisma.DbNull becomes null (the server maps it back).
    insert: (model, rows) => post({ action: 'insert', model, rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === Prisma.DbNull ? null : v]))) }),
    count: async (model) => {
      if (!counts) counts = (await post({ action: 'counts' })).counts;
      return counts[model];
    },
    close: async () => {},
  };
}

async function main() {
  const src = new DatabaseSync(file, { readOnly: true });
  const dst = target();
  const models = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m.fields.filter((f) => f.kind === 'scalar' || f.kind === 'enum')]));
  const missing = Object.keys(models).filter((m) => !ORDER.includes(m));
  if (missing.length) throw new Error(`models not in ORDER: ${missing.join(', ')}`);

  if (truncate && !verifyOnly) {
    await dst.truncate();
    console.log('truncated all tables');
  }

  if (!verifyOnly) {
    for (const model of ORDER) {
      const rows = src.prepare(`SELECT * FROM "${model}"`).all();
      const fields = models[model];
      // Integer columns that don't fit Postgres int4 would fail the whole chunk: report them.
      for (const f of fields.filter((x) => x.type === 'Int')) {
        const big = rows.filter((r) => r[f.name] !== null && Math.abs(Number(r[f.name])) > 2147483647).length;
        if (big) throw new Error(`${model}.${f.name}: ${big} value(s) exceed int4`);
      }
      const data = rows.map((r) => convert(r, fields));
      for (let i = 0; i < data.length; i += CHUNK) {
        await dst.insert(model, data.slice(i, i + CHUNK));
      }
      console.log(`${model}: copied ${data.length}`);
    }
  }

  let ok = true;
  console.log('\ntable          sqlite  postgres');
  for (const model of ORDER) {
    const a = Number(src.prepare(`SELECT COUNT(*) AS n FROM "${model}"`).get().n);
    const b = await dst.count(model);
    if (a !== b) ok = false;
    console.log(`${model.padEnd(14)} ${String(a).padStart(6)}  ${String(b).padStart(8)}${a === b ? '' : '  MISMATCH'}`);
  }
  src.close();
  await dst.close();
  console.log(ok ? '\nall row counts match' : '\nROW COUNTS DIFFER');
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

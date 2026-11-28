/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared with scripts/migrate-sqlite-to-postgres.js */
/**
 * One-off data import for the SQLite -> Postgres move (MC task bfe7213d).
 * POST /api/admin/import is only live while MC_IMPORT_ENABLED=1 is set in the
 * Coolify env (404 otherwise), so the copy can run from the agent host without
 * exposing the database. Remove the env var as soon as the cutover is done.
 *
 * Rows arrive JSON-encoded: DateTime as ISO strings, Json as values.
 */
const { Prisma } = require("@prisma/client");

// Parents before children (Mission -> AgentState, Message -> Chat).
const ORDER = ["AgentState", "Mission", "Idea", "DataStore", "Chat", "Message", "AgentEvent", "Claim", "Collector", "Project", "UsageHourly", "AuthProfile"];

const delegate = (prisma, model) => prisma[model[0].toLowerCase() + model.slice(1)];
const fieldsOf = (model) => {
  const m = Prisma.dmmf.datamodel.models.find((x) => x.name === model);
  return m ? m.fields.filter((f) => f.kind === "scalar") : null;
};

function revive(row, fields) {
  const out = {};
  for (const f of fields) {
    if (!(f.name in row)) continue;
    const v = row[f.name];
    if (v === null) out[f.name] = f.type === "Json" ? Prisma.DbNull : null;
    else out[f.name] = f.type === "DateTime" ? new Date(v) : v;
  }
  return out;
}

async function counts(prisma) {
  const out = {};
  for (const m of ORDER) out[m] = await delegate(prisma, m).count();
  return out;
}

// body: { action: "counts" } | { action: "truncate" } | { action: "insert", model, rows }
async function handleImport(prisma, body) {
  if (body.action === "counts") return { status: 200, body: { counts: await counts(prisma) } };
  if (body.action === "truncate") {
    await prisma.$executeRawUnsafe(`TRUNCATE ${ORDER.map((m) => `"${m}"`).join(", ")} CASCADE`);
    return { status: 200, body: { counts: await counts(prisma) } };
  }
  if (body.action === "insert") {
    const fields = ORDER.includes(body.model) ? fieldsOf(body.model) : null;
    if (!fields) return { status: 400, body: { error: `unknown model ${body.model}` } };
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const r = await delegate(prisma, body.model).createMany({ data: rows.map((x) => revive(x, fields)) });
    return { status: 200, body: { inserted: r.count } };
  }
  return { status: 400, body: { error: "action must be counts, truncate or insert" } };
}

module.exports = { handleImport, ORDER };

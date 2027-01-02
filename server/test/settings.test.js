const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { PrismaClient } = require("@prisma/client");
const url = process.env.MC_TEST_DATABASE_URL;
const s = require("../src/lib/settings");
const cfg = require("../src/lib/mc-config");
const lane = require("../src/lib/lane-notify");
const { handleWatcher } = require("../src/lib/mc-api");

const env = { INTERNAL_API_SECRET: "one" };
const HOOK = "https://discord.com/api/webhooks/123456789012345678/abc-DEF_123";

test("a sealed secret opens only with the same INTERNAL_API_SECRET", () => {
  const box = s.seal("token", env);
  assert.ok(!box.includes("token"));
  assert.notEqual(box, s.seal("token", env));
  assert.equal(s.unseal(box, env), "token");
  assert.equal(s.unseal(box, { INTERNAL_API_SECRET: "two" }), null);
  assert.equal(s.unseal(box, {}), null);
  assert.equal(s.unseal("rubbish", env), null);
  assert.equal(s.seal("token", {}), null);
});

test("only the listed keys can take the place of the environment", () => {
  process.env.MC_OWNER_NAME = "Env";
  process.env.MC_API_URL = "http://right";
  s.apply({ MC_OWNER_NAME: "Page", MC_API_URL: "http://wrong", INTERNAL_API_SECRET: "x", MC_CLAUDE_BIN: "/tmp/x", DISPATCH_DAILY_CAP: 5 });
  assert.equal(cfg.ownerName(), "Page");
  assert.equal(cfg.where("MC_OWNER_NAME"), "Settings");
  assert.equal(cfg.apiUrl(), "http://right");
  assert.equal(cfg.override("MC_CLAUDE_BIN"), undefined);
  assert.equal(cfg.override("DISPATCH_DAILY_CAP"), undefined, "text only");
  s.apply({ MC_OWNER_NAME: "" });
  assert.equal(cfg.ownerName(), "the owner", "empty means none, not the environment's");
  s.apply({});
  assert.equal(cfg.ownerName(), "Env");
  for (const k of Object.keys(s.KEYS)) assert.ok(!/API|PASSWORD|_BIN|_HOME|DIR|DATABASE/.test(k), k);
});

test("a lane uses the webhook of the Settings page, and can be turned off", async () => {
  process.env.DISCORD_WEBHOOK_ALERTS = "https://env.example";
  s.apply({ DISCORD_WEBHOOK_ALERTS: HOOK });
  assert.equal(lane.resolveWebhook("alerts"), HOOK);
  s.apply({ DISCORD_WEBHOOK_ALERTS: "", DISCORD_CHANNEL_ALERTS: "123456789012345678" });
  assert.equal(lane.resolveWebhook("alerts"), "", "a channel was chosen instead");
  assert.equal(lane.resolveChannel("alerts"), "123456789012345678");
  s.apply({ MC_LANES_OFF: "kanban,alerts" });
  const was = process.env.MC_DISCORD_NOTIFY;
  delete process.env.MC_DISCORD_NOTIFY;
  assert.deepEqual(await lane.notifyLane("alerts", "hi"), { ok: false, lane: "alerts", skipped: true, error: "turned off in Settings" });
  if (was !== undefined) process.env.MC_DISCORD_NOTIFY = was;
  s.apply({});
  assert.equal(lane.resolveWebhook("alerts"), "https://env.example");
});

test("settings in the database", { skip: !url && "MC_TEST_DATABASE_URL is not set" }, async (t) => {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const clean = () => prisma.dataStore.deleteMany({ where: { key: { in: [s.STORE, s.AUTH] } } });
  const was = process.env.INTERNAL_API_SECRET;
  before(clean);
  process.env.INTERNAL_API_SECRET = "one";
  await clean();
  const q = async () => (await handleWatcher(prisma, "query", { name: "settings" })).body.result;

  await t.test("save, read, forget", async () => {
    assert.deepEqual(await q(), {});
    assert.deepEqual(await s.saveSettings(prisma, { MC_NAME: " Shop ", DISCORD_WEBHOOK_ALERTS: HOOK, DISCORD_CHANNEL_ALERTS: null }), { ok: true });
    assert.deepEqual(await q(), { MC_NAME: "Shop", DISCORD_WEBHOOK_ALERTS: HOOK }, "the watcher gets them");
    assert.equal(cfg.get("MC_NAME"), "Shop", "used at once");
    assert.ok(!JSON.stringify(await prisma.dataStore.findUnique({ where: { key: s.STORE } })).includes("abc-DEF"), "sealed in the database");
    await s.saveSettings(prisma, { MC_NAME: null });
    assert.deepEqual(Object.keys(await q()), ["DISCORD_WEBHOOK_ALERTS"]);
  });

  await t.test("wrong values are refused, and nothing is half saved", async () => {
    for (const [k, v] of [["MC_API_URL", "http://x"], ["INTERNAL_API_SECRET", "x"], ["constructor", "x"], ["MC_PUBLIC_URL", "javascript:alert(1)"], ["MC_PUBLIC_URL", "mc.example.com"], ["MC_TIMEZONE", "Mars/Base"], ["DISPATCH_DAILY_CAP", "0"], ["DISPATCH_DAILY_CAP", "1e9"], ["DISCORD_WEBHOOK_ALERTS", "https://evil.example/api/webhooks/1/a"], ["DISCORD_WEBHOOK_ALERTS", "https://discord.com.evil.example/api/webhooks/1/a"], ["DISCORD_BOT_TOKEN", "nope"], ["MC_NAME", "a\nb"]]) {
      assert.ok((await s.saveSettings(prisma, { MC_OWNER_NAME: "No", [k]: v })).error, `${k}=${v}`);
    }
    assert.equal((await q()).MC_OWNER_NAME, undefined);
  });

  await t.test("switches in a list, two at once", async () => {
    await s.toggleIn(prisma, "MC_COLLECTORS_OFF", "host", true);
    await s.toggleIn(prisma, "MC_COLLECTORS_OFF", "limits", true);
    assert.equal((await q()).MC_COLLECTORS_OFF, "host,limits");
    await s.toggleIn(prisma, "MC_COLLECTORS_OFF", "host", false);
    await s.toggleIn(prisma, "MC_COLLECTORS_OFF", "limits", false);
    assert.equal((await q()).MC_COLLECTORS_OFF, undefined);
    await Promise.all([s.saveSettings(prisma, { MC_NAME: "A" }), s.saveSettings(prisma, { MC_OWNER_NAME: "B" })]);
    const now = await q();
    assert.deepEqual([now.MC_NAME, now.MC_OWNER_NAME], ["A", "B"]);
  });

  await t.test("agents can't get at the password or the store through the watcher's API", async () => {
    await s.choosePassword(prisma, "long enough");
    for (const key of [s.STORE, s.AUTH]) {
      assert.equal((await handleWatcher(prisma, "query", { name: "getData", params: { key } })).body.result, null);
      assert.equal((await handleWatcher(prisma, "query", { name: "getOrInitData", params: { key, value: {} } })).body.result, null);
      await assert.rejects(handleWatcher(prisma, "batch", { ops: [{ op: "saveData", args: { key, value: {} } }] }), /Settings page/);
    }
  });

  await t.test("password and session", async () => {
    await prisma.dataStore.deleteMany({ where: { key: s.AUTH } });
    globalThis.__mcSettingsTries = [];
    assert.equal(await s.validSession(prisma, "9999999999999.x"), false);
    assert.ok((await s.choosePassword(prisma, "short")).error);
    assert.ok((await s.choosePassword(prisma, "correct horse")).ok);
    assert.ok((await s.choosePassword(prisma, "somebody else")).error, "only while there is none");
    assert.ok((await s.checkPassword(prisma, "wrong")).error);
    assert.ok((await s.checkPassword(prisma, "correct horse")).ok);
    const { value } = await s.newSession(prisma);
    assert.equal(await s.validSession(prisma, value), true);
    assert.equal(await s.validSession(prisma, `9${value}`), false, "the time is signed too");
    assert.equal(await s.validSession(prisma, value, Date.now() + 31 * 24 * 3600 * 1000), false, "it ends");
    assert.equal(await s.validSession(prisma, value, Date.now(), { INTERNAL_API_SECRET: "two" }), false);
    await s.changePassword(prisma, "battery staple");
    assert.equal(await s.validSession(prisma, value), false, "a new password ends it");
    for (let i = 0; i < 10; i++) await s.checkPassword(prisma, "wrong");
    assert.match((await s.checkPassword(prisma, "battery staple")).error, /15 minutes/);
    assert.ok((await s.checkPassword(prisma, "battery staple", Date.now() + 16 * 60 * 1000)).ok);
  });

  after(async () => {
    await clean();
    s.apply({});
    if (was === undefined) delete process.env.INTERNAL_API_SECRET; else process.env.INTERNAL_API_SECRET = was;
    await prisma.$disconnect();
  });
});

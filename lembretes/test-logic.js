const assert = require("assert");
const { planReminders } = require("./logic");
const { main } = require("./run");

const users = [
  { id: "cari", name: "Cari", telegram: "cari_verta" },
  { id: "alice", name: "Alice", telegram: "@alice_v" },
  { id: "joao", name: "João" }
];
const at = iso => new Date(iso);                        // Maceió = UTC-3
const ev = { id: "e1", date: "2026-12-16", time: "14:00", title: "Reunião <Taverna> & cia", createdBy: "Cari", done: false };
const run = (now, extra = {}) => planReminders({ now: at(now), users, clients: [], events: [ev], demands: [], ...extra });

// ---- Reunião às 14h: 4 h, 1 h e 30 min antes
assert.strictEqual(run("2026-12-16T12:59:00Z").length, 0, "09h59: ainda cedo");
let r = run("2026-12-16T13:00:00Z");                    // 10h00
assert.strictEqual(r.length, 1); assert.ok(r[0].key.endsWith("_240")); assert.ok(r[0].text.includes("4 h"));
assert.ok(r[0].text.includes("&lt;Taverna&gt; &amp; cia"), "escapa HTML");
assert.ok(r[0].text.includes("@cari_verta"), "marca o criador");
r = run("2026-12-16T16:05:00Z");                        // 13h05
assert.ok(r[0].key.endsWith("_60")); assert.deepStrictEqual(r[0].extraKeys.map(k => k.split("_").pop()), ["240"]);
r = run("2026-12-16T16:40:00Z");                        // 13h40 (já passou do aviso de 1 h)
assert.ok(r[0].key.endsWith("_30")); assert.ok(r[0].text.includes("20 min"));
assert.strictEqual(run("2026-12-16T17:05:00Z").length, 0, "14h05: já começou");
assert.strictEqual(run("2026-12-16T13:00:00Z", { events: [{ ...ev, done: true }] }).length, 0, "concluído não avisa");

// ---- Demandas
const dem = o => ({ id: "d1", assignee: "alice", createdBy: "cari", setor: "edicao", title: "Editar reels", status: "pending",
  createdAt: "2026-12-10T12:00:00Z", due: "2026-12-16", ...o });
const d = (now, o) => planReminders({ now: at(now), users, clients: [], events: [], demands: [dem(o)] });
assert.strictEqual(d("2026-12-16T10:30:00Z").length, 0, "07h30: ainda não");
let x = d("2026-12-16T11:10:00Z");                      // 08h10 no dia do prazo
assert.strictEqual(x.length, 1); assert.ok(x[0].key.endsWith("_hoje")); assert.ok(x[0].text.includes("@alice_v"), "sem duplicar @");
assert.ok(!d("2026-12-16T11:10:00Z", { createdAt: "2026-12-16T09:00:00Z" }).some(i => i.key.endsWith("_hoje")), "criada hoje: não repete");
x = d("2026-12-15T20:30:00Z");                          // 17h30 véspera
assert.ok(x.some(i => i.key.endsWith("_vespera")));
x = d("2026-12-17T12:10:00Z");                          // 09h10 depois do prazo
assert.strictEqual(x.length, 1); assert.ok(x[0].text.includes("1 dia") && x[0].text.includes("Criada por") && x[0].text.includes("@cari_verta"));
assert.strictEqual(d("2026-12-17T11:30:00Z").length, 0, "08h30: atrasada só a partir das 9h");
x = d("2026-12-16T13:00:00Z", { createdAt: "2026-12-16T12:00:00Z", due: "2026-12-20" });
assert.ok(x.some(i => i.key.endsWith("_novo")) && x[0].text.includes("Nova demanda"));
assert.strictEqual(d("2026-12-17T12:10:00Z", { status: "done" }).length, 0);
x = d("2026-12-16T13:00:00Z", { assignee: "joao", createdAt: "2026-12-16T12:00:00Z", due: "2026-12-20" });
assert.ok(x[0].text.includes("<b>João</b>") && !x[0].text.includes("(@"), "sem @ usa só o nome");

// ---- Execução completa com banco falso: não repete aviso, silêncio à noite, tenta de novo se falhar
function fakeDb(data) {
  const sent = new Map();
  return {
    sent,
    collection(n) {
      const q = {
        where: () => q,
        get: async () => ({ docs: Object.entries(data[n] || {}).map(([id, v]) => ({ id, data: () => v })) }),
        doc: id => ({
          create: async () => { if (n === "lembretes_enviados") { if (sent.has(id)) throw new Error("exists"); sent.set(id, 1); } },
          set: async () => { sent.set(id, 1); },
          delete: async () => { sent.delete(id); }
        })
      };
      return q;
    }
  };
}
(async () => {
  const data = { users: { cari: users[0], alice: users[1] }, clients: {}, events: { e1: ev }, demandas: { d1: dem({}) } };
  const db = fakeDb(data), msgs = [], log = { log() {}, error() {} };
  const t = "2026-12-16T13:00:00Z";                       // 10h
  let res = await main({ db, send: async m => msgs.push(m), now: at(t), log });
  assert.ok(res.sent >= 2, "reunião + demanda do dia");
  const first = msgs.length;
  res = await main({ db, send: async m => msgs.push(m), now: at("2026-12-16T13:10:00Z"), log });
  assert.strictEqual(msgs.length, first, "10 min depois: não repete");
  const db2 = fakeDb(data); let m2 = [];
  res = await main({ db: db2, send: async m => m2.push(m), now: at("2026-12-16T01:30:00Z"), log });  // 22h30
  assert.strictEqual(m2.length, 0, "silêncio 22h–6h");
  const db3 = fakeDb(data);
  res = await main({ db: db3, send: async () => { throw new Error("rede caiu"); }, now: at(t), log });
  assert.ok(res.failed >= 1 && db3.sent.size === 0, "falhou: libera para tentar de novo");
  let m3 = []; res = await main({ db: db3, send: async m => m3.push(m), now: at("2026-12-16T13:10:00Z"), log });
  assert.ok(m3.length >= 2, "reenvia depois da falha");
  console.log("Todos os testes passaram.");
})().catch(e => { console.error(e); process.exit(1); });

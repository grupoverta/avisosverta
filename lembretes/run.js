const { planReminders, localParts, addDays, isQuiet } = require("./logic");

async function main({ db, send, now = new Date(), log = console, FieldValue }) {
  const L = localParts(now);
  if (isQuiet(L.hour)) { log.log(`Horário de silêncio (${L.hour}h). Nada enviado.`); return { sent: 0, failed: 0 }; }
  const today = L.day, tomorrow = addDays(today, 1);
  const docs = s => s.docs.map(d => ({ id: d.id, ...d.data() }));

  const [usersS, clientsS, eventsS, demandsS] = await Promise.all([
    db.collection("users").get(),
    db.collection("clients").get(),
    db.collection("events").where("date", "in", [today, tomorrow]).get(),
    db.collection("demandas").where("status", "==", "pending").get()
  ]);
  const items = planReminders({ now, users: docs(usersS), clients: docs(clientsS), events: docs(eventsS), demands: docs(demandsS) });

  const stamp = () => ({ at: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString() });
  let sent = 0, failed = 0;
  for (const item of items) {
    const claim = db.collection("lembretes_enviados").doc(item.key);
    try { await claim.create(stamp()); } catch (e) { continue; }        // já enviado antes
    try {
      await send(item.text);
      sent++;
      for (const ek of item.extraKeys || []) await db.collection("lembretes_enviados").doc(ek).set({ ...stamp(), skipped: true });
    } catch (e) {
      failed++;
      log.error("Falha ao enviar:", e.message);
      await claim.delete().catch(() => {});                              // tenta de novo na próxima rodada
    }
  }
  log.log(`Avisos avaliados: ${items.length} · enviados: ${sent} · falhas: ${failed}`);
  return { sent, failed };
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) throw new Error("Faltam TELEGRAM_BOT_TOKEN ou TELEGRAM_CHAT_ID nos Secrets do GitHub.");
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true })
  });
  if (!r.ok) throw new Error(`Telegram ${r.status}: ${await r.text()}`);
}

if (require.main === module) {
  (async () => {
    if (process.argv.includes("--teste")) {
      await sendTelegram("✅ <b>Agenda Verta</b>: os avisos estão conectados a este grupo.");
      console.log("Mensagem de teste enviada.");
      return;
    }
    const admin = require("firebase-admin");
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Falta o Secret FIREBASE_SERVICE_ACCOUNT.");
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
    const res = await main({ db: admin.firestore(), send: sendTelegram, FieldValue: admin.firestore.FieldValue });
    if (res.failed) process.exitCode = 1;
  })().catch(e => { console.error(e.message); process.exit(1); });
}

module.exports = { main };

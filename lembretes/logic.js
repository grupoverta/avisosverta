/* =====================================================================
   REGRAS DOS AVISOS (aqui você ajusta horários e frequência)
   Depois de mudar um valor, salve o arquivo no GitHub (botão "Commit changes").
   ===================================================================== */
const TZ = "America/Maceio";

// Reuniões/eventos: quantos minutos ANTES do horário avisar.
// Ex.: reunião às 14h -> avisa às 10h (240), às 13h (60) e às 13h30 (30).
const MEETING_OFFSETS = [240, 60, 30];

// Demandas (hora do dia, 0 a 23). Use null para desligar o aviso.
const DEMAND_EVE_HOUR = 17;     // "vence amanhã": avisa na véspera, a partir desta hora
const DEMAND_DUE_HOUR = 8;      // "vence hoje": avisa no dia do prazo, a partir desta hora
const DEMAND_OVERDUE_HOUR = 9;  // "atrasada": avisa todo dia, a partir desta hora, até concluir
const NEW_WINDOW_HOURS = 10;    // "nova demanda": só avisa demandas criadas nas últimas X horas

// Horário de silêncio: não manda nada entre QUIET_FROM e QUIET_TO (o aviso sai quando acabar).
const QUIET_FROM = 22;
const QUIET_TO = 6;

const SETORES = {
  trafego: "Tráfego pago",
  captacao: "Captação de vídeo",
  edicao: "Edição de vídeo",
  conteudo: "Conteúdo de postagem"
};

const esc = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function localParts(date) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  const p = {};
  for (const x of f.formatToParts(date)) p[x.type] = x.value;
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    hour: +p.hour,
    minute: +p.minute,
    fake: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) // "relógio local" como UTC, para comparar
  };
}
function addDays(day, n) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function startFake(e) {
  const [y, m, d] = e.date.split("-").map(Number);
  const [hh, mm] = e.time.split(":").map(Number);
  return Date.UTC(y, m - 1, d, hh, mm);
}
function fmtDue(day) { return day.split("-").reverse().join("/"); }
function fmtLeft(mins) {
  if (mins < 60) return mins + " min";
  const h = Math.floor(mins / 60), r = mins % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
function isQuiet(hour) {
  return QUIET_FROM > QUIET_TO ? (hour >= QUIET_FROM || hour < QUIET_TO) : (hour >= QUIET_FROM && hour < QUIET_TO);
}

/**
 * Decide o que deve ser avisado AGORA. Não acessa o banco.
 * Cada item: { key, extraKeys, text } (a chave impede mandar o mesmo aviso duas vezes).
 * Tudo vai para o grupo; a pessoa responsável é marcada pelo @usuário do Telegram (se cadastrado).
 */
function planReminders({ now, events, demands, users, clients }) {
  const L = localParts(now);
  const items = [];
  const userById = id => users.find(u => u.id === id);
  const userByName = n => users.find(u => u.name === n);
  const clientName = id => ((clients || []).find(c => c.id === id) || {}).name || "";
  const who = u => !u ? "?" : (u.telegram ? `<b>${esc(u.name)}</b> (@${esc(String(u.telegram).replace(/^@+/, ""))})` : `<b>${esc(u.name)}</b>`);

  // ---------- Reuniões / eventos da agenda ----------
  for (const e of events) {
    if (e.done || !e.date || !e.time) continue;
    const start = startFake(e);
    if (!(L.fake < start)) continue;                         // já começou
    const due = MEETING_OFFSETS.filter(o => L.fake >= start - o * 60000);
    if (!due.length) continue;                               // ainda cedo para o 1º aviso
    const closest = Math.min(...due);
    const mins = Math.max(1, Math.round((start - L.fake) / 60000));
    const when = e.date === L.day ? "hoje" : "amanhã";
    const cli = clientName(e.client);
    const owner = userByName(e.createdBy);
    const k = o => `ev_${e.id}_${e.date}_${e.time.replace(":", "")}_${o}`;
    items.push({
      key: k(closest),
      extraKeys: due.filter(o => o !== closest).map(k),
      text: `⏰ <b>Compromisso ${when} às ${esc(e.time)}</b> — começa em ${fmtLeft(mins)}\n<b>${esc(e.title)}</b>` +
        (cli ? `\nCliente: ${esc(cli)}` : "") + (e.notes ? `\n${esc(e.notes)}` : "") +
        `\nCriado por: ${owner ? who(owner) : esc(e.createdBy || "—")}`
    });
  }

  // ---------- Demandas ----------
  for (const t of demands) {
    if (t.status !== "pending" || !t.assignee) continue;
    const setor = esc(SETORES[t.setor] || t.setor || "");
    const cli = clientName(t.client);
    const assignee = userById(t.assignee);
    const creator = userById(t.createdBy);
    const base = `dem_${t.id}`;
    const createdMs = Date.parse(t.createdAt || "");
    const createdDay = createdMs ? localParts(new Date(createdMs)).day : null;
    const detalhes = `\nResponsável: ${who(assignee)}` + (cli ? `\nCliente: ${esc(cli)}` : "") + (t.description ? `\n${esc(t.description)}` : "");

    if (createdMs && now.getTime() - createdMs <= NEW_WINDOW_HOURS * 3600e3) {
      items.push({
        key: `${base}_novo`, extraKeys: [],
        text: `📌 <b>Nova demanda</b> — ${setor}\n<b>${esc(t.title)}</b>${detalhes}` + (t.due ? `\nPrazo: ${fmtDue(t.due)}` : "")
      });
    }
    if (!t.due) continue;

    if (DEMAND_EVE_HOUR != null && t.due === addDays(L.day, 1) && L.hour >= DEMAND_EVE_HOUR && createdDay !== L.day) {
      items.push({ key: `${base}_vespera`, extraKeys: [], text: `🟠 <b>Demanda vence amanhã</b> — ${setor}\n<b>${esc(t.title)}</b>${detalhes}\nPrazo: ${fmtDue(t.due)}` });
    }
    if (DEMAND_DUE_HOUR != null && t.due === L.day && L.hour >= DEMAND_DUE_HOUR && createdDay !== L.day) {
      items.push({ key: `${base}_hoje`, extraKeys: [], text: `🔴 <b>Demanda vence HOJE</b> — ${setor}\n<b>${esc(t.title)}</b>${detalhes}` });
    }
    if (DEMAND_OVERDUE_HOUR != null && t.due < L.day && L.hour >= DEMAND_OVERDUE_HOUR) {
      const dias = Math.round((Date.parse(L.day) - Date.parse(t.due)) / 86400000);
      items.push({
        key: `${base}_atraso_${L.day}`, extraKeys: [],
        text: `🚨 <b>Demanda ATRASADA</b> (${dias} ${dias === 1 ? "dia" : "dias"}) — ${setor}\n<b>${esc(t.title)}</b>${detalhes}\n` +
          `Prazo era ${fmtDue(t.due)}` + (creator && creator.id !== (assignee && assignee.id) ? ` · Criada por ${who(creator)}` : "")
      });
    }
  }
  return items;
}

module.exports = { TZ, planReminders, localParts, addDays, isQuiet, esc };

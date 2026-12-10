// Avisos de cumpleaños (se ejecuta cada día en GitHub Actions; ver .github/workflows/cumples.yml).
// Lee integrantes + perfiles, y envía una notificación push a todo el equipo; el cumpleañero recibe un saludo.
'use strict';
const TZ = 'America/Santiago';

function santiagoNow(d) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(d || new Date()).forEach(x => { p[x.type] = x.value; });
  return { y: +p.year, m: p.month, d: p.day, hour: +p.hour, ymd: p.year + '-' + p.month + '-' + p.day, md: p.month + '-' + p.day };
}
function firstName(n) {
  const t = String(n || '').split(/\s+/).filter(x => x && /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(x) && !/["“”]/.test(x));
  return t[0] || String(n || '');
}
const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// Cumpleañeros de hoy. El cumpleaños que el propio integrante puso en su perfil prevalece sobre el del editor.
function birthdaysToday(now, integrantes, perfiles) {
  const wanted = [now.md]; if (now.md === '02-28' && !isLeap(now.y)) wanted.push('02-29');
  return (integrantes || []).filter(i => i && (i.estado || 'Activo') === 'Activo').map(i => {
    const p = perfiles && perfiles[i.id]; const md = (p && /^\d{2}-\d{2}$/.test(p.c || '') && p.c) || i.cumple || '';
    return { id: i.id, nombre: i.nombre, md };
  }).filter(i => wanted.includes(i.md));
}

// Arma los mensajes: [{ tokens, data }]
function plan(now, integrantes, perfiles, tokenDocs, modo) {
  const toks = (tokenDocs || []).filter(t => t && typeof t.tok === 'string' && t.tok);
  if (modo === 'prueba') {
    return [{ tokens: [...new Set(toks.map(t => t.tok))], data: { title: '🔔 Prueba de avisos', body: 'Si ves esto, las notificaciones del Equipo de Alabanza funcionan en tu teléfono.', tag: 'prueba' } }];
  }
  const bd = birthdaysToday(now, integrantes, perfiles); if (!bd.length) return [];
  const ids = new Set(bd.map(b => b.id)); const out = [];
  const names = bd.map(b => firstName(b.nombre)); const lista = names.length > 1 ? names.slice(0, -1).join(', ') + ' y ' + names[names.length - 1] : names[0];
  const team = [...new Set(toks.filter(t => !ids.has(t.iid)).map(t => t.tok))];
  if (team.length) out.push({ tokens: team, data: { title: '🎂 Hoy cumple ' + lista, body: 'Salúdalo' + (bd.length > 1 ? 's' : '') + ' y bendice su día. Equipo de Alabanza y Adoración · ICI Libertad', tag: 'cumple-' + now.ymd } });
  bd.forEach(b => {
    const mine = [...new Set(toks.filter(t => t.iid === b.id).map(t => t.tok))];
    if (mine.length) out.push({ tokens: mine, data: { title: '🎂 ¡Feliz cumpleaños, ' + firstName(b.nombre) + '!', body: 'Todo el Equipo de Alabanza y Adoración celebra tu vida hoy. ¡Dios te bendiga grandemente!', tag: 'cumple-' + now.ymd + '-' + b.id } });
  });
  return out;
}

async function main() {
  const admin = require('firebase-admin');
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT; if (!raw) { console.error('Falta el secreto FIREBASE_SERVICE_ACCOUNT'); process.exit(1); }
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) });
  const db = admin.firestore(), modo = process.env.MODO || 'normal', now = santiagoNow();
  console.log('Fecha en Santiago:', now.ymd, 'hora', now.hour, '· modo', modo);
  if (modo === 'normal') {
    if (now.hour < 8 || now.hour >= 11) { console.log('Fuera de la ventana de envío (08:00–10:59 hora de Chile). Nada que hacer.'); return; }
    if ((await db.collection('push_log').doc(now.ymd).get()).exists) { console.log('Hoy ya se enviaron los avisos.'); return; }
  }
  const mod = await db.collection('mod').doc('min2_integrantes').get();
  const integrantes = mod.exists ? JSON.parse(mod.data().d || '[]') : [];
  const perfiles = {}; (await db.collection('perfil').get()).forEach(d => { perfiles[d.id] = d.data(); });
  const tokenDocs = []; (await db.collection('push').get()).forEach(d => tokenDocs.push(Object.assign({ _id: d.id }, d.data())));
  console.log('Integrantes:', integrantes.length, '· dispositivos registrados:', tokenDocs.length);
  const msgs = plan(now, integrantes, perfiles, tokenDocs, modo);
  if (!msgs.length) { console.log('Hoy no hay cumpleaños (o nadie activó avisos).'); if (modo === 'normal') await db.collection('push_log').doc(now.ymd).set({ n: 0, t: new Date() }); return; }
  let ok = 0, bad = 0; const dead = [];
  for (const m of msgs) {
    for (let i = 0; i < m.tokens.length; i += 500) {
      const chunk = m.tokens.slice(i, i + 500);
      const r = await admin.messaging().sendEachForMulticast({ tokens: chunk, data: m.data, webpush: { headers: { Urgency: 'high', TTL: '43200' } } });
      r.responses.forEach((x, k) => { if (x.success) ok++; else { bad++; const c = (x.error && x.error.code) || ''; console.log('Fallo:', c); if (/registration-token-not-registered|invalid-registration-token/.test(c)) dead.push(chunk[k]); } });
    }
  }
  for (const t of dead) { const q = await db.collection('push').where('tok', '==', t).get(); q.forEach(d => d.ref.delete()); }
  console.log('Enviados:', ok, '· fallidos:', bad, '· dispositivos dados de baja:', dead.length);
  if (modo === 'normal') await db.collection('push_log').doc(now.ymd).set({ n: ok, t: new Date() });
  if (ok === 0 && bad > 0) process.exit(1);
}
module.exports = { santiagoNow, firstName, birthdaysToday, plan };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });

#!/usr/bin/env node
// ── Fase 1: Relay WhatsApp → OpenCode ─────────────────────────────────────
// Corre en la PC de Santiago. Cada pocos segundos le pregunta al bot (en
// Render) si hay mensajes en modo agente, se los pasa a OpenCode (una sesión
// por chat de WhatsApp) y manda la respuesta de vuelta al bot, que la manda
// por WhatsApp.
//
// Requisitos: Node 18+, el CLI de OpenCode y el token AGENTE_TOKEN (igual al
// configurado en Render). El token se toma de la variable de entorno o del
// archivo agente-token.txt junto a este script (nunca va hardcodeado: el
// repo es público).
//
// Uso:  node agente-relay.js      (o doble clic en iniciar-agente.bat)

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BOT_URL = (process.env.BOT_URL || 'https://whatsapp-facturas-bot.onrender.com').replace(/\/+$/, '');
const CLI = process.env.OPENCODE_CLI || 'C:\\Users\\Santiago\\AppData\\Local\\Programs\\@opencode-aidesktop\\resources\\opencode-cli.exe';
const MODELO = process.env.AGENTE_MODEL || 'openai/gpt-6-luna-healthcare';
const INTERVALO = Number(process.env.AGENTE_INTERVALO || 1000); // 1 s: responde más rápido
const SESIONES_ARCHIVO = path.join(__dirname, 'agente-sesiones.json');
const TOKEN_ARCHIVO = path.join(__dirname, 'agente-token.txt');
// OpenCode corre desde la RAÍZ del workspace: ahí está .opencode/skills
// (el skill minimarket-lf) y se evita el opencode.json de app-facturas,
// que al detectarlo desde modulo_whatsapp colgaba el arranque del run.
const RAIZ = process.env.AGENTE_CWD || 'C:\\Users\\Santiago\\Desktop\\Todo de Santiago';
const TIMEOUT_MS = Number(process.env.AGENTE_TIMEOUT || 300000); // 5 min máximo
// Carpeta de capturas: el agente guarda acá lo que "ve" de la pantalla y el
// relay manda las imágenes nuevas por WhatsApp junto a la respuesta de texto.
const CAPTURAS = path.join(RAIZ, 'capturas');
try { fs.mkdirSync(CAPTURAS, { recursive: true }); } catch {}

// Token: env o archivo local
let TOKEN = process.env.AGENTE_TOKEN || '';
if (!TOKEN && fs.existsSync(TOKEN_ARCHIVO)) TOKEN = fs.readFileSync(TOKEN_ARCHIVO, 'utf8').trim();
if (!TOKEN) { console.error('❌ Falta AGENTE_TOKEN (variable de entorno o agente-token.txt).'); process.exit(1); }

// Sesiones de OpenCode: un jid de WhatsApp → un session id (persistido para
// que la conversación de cada chat siga teniendo memoria al reiniciar)
let sesiones = {};
try { if (fs.existsSync(SESIONES_ARCHIVO)) sesiones = JSON.parse(fs.readFileSync(SESIONES_ARCHIVO, 'utf8')); } catch {}
function guardarSesiones() { try { fs.writeFileSync(SESIONES_ARCHIVO, JSON.stringify(sesiones, null, 2)); } catch {} }

async function pedir(metodo, ruta, datos) {
  const r = await fetch(BOT_URL + ruta, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', 'x-agente-token': TOKEN },
    body: datos ? JSON.stringify(datos) : undefined,
    signal: AbortSignal.timeout(90000) // Render puede tardar en despertar
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}

// Corre OpenCode con el mensaje (y la foto adjunta si la hay) y devuelve la
// respuesta final
// Sesión del chat: memoria por día natural. Cada día la conversación arranca
// fresca — así el contexto no crece sin límite (era la mayor parte del
// gasto: cada tarea releía TODO el historial acumulado). Lo permanente
// (enseñanzas, procedimientos) vive en el skill, no acá.
function fechaHoy() {
  const f = new Date();
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}

function sesionDelDia(jid) {
  const hoy = fechaHoy();
  let s = sesiones[jid];
  if (typeof s === 'string') s = { sid: s, dia: hoy }; // formato viejo: conserva la de hoy
  if (!s || !s.sid || s.dia !== hoy) {
    s = { sid: 'seswsp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), dia: hoy };
    console.log(`  🧠 memoria fresca del día para ${(jid || '').split('@')[0]}`);
  }
  if (sesiones[jid] !== s) { sesiones[jid] = s; guardarSesiones(); }
  return s.sid;
}

function correrAgente(m) {
  const { jid, texto } = m;
  return new Promise((resolver, rechazar) => {
    const args = ['run', '--session', sesionDelDia(jid), '--format', 'json', '--auto',
      '--model', MODELO, '--title', 'WSP ' + jid.split('@')[0]];
    // Foto: se escribe a un archivo temporal y se adjunta con --file
    let tmp = null;
    if (m.imagen) {
      tmp = path.join(os.tmpdir(), 'agente-' + m.id + '.jpg');
      try { fs.writeFileSync(tmp, Buffer.from(m.imagen, 'base64')); args.push('--file', tmp); } catch { tmp = null; }
    }
    // Cabecera con chat y fecha: el agente la usa para saber qué archivo de
    // memorias/<número>.md leer/escribir y para fechar sus notas.
    args.push(`[Chat WhatsApp: ${jid.split('@')[0]} | ${fechaHoy()}]\n${texto}`);
    // stdio: stdin='ignore' es CLAVE — con la tubería abierta por defecto,
    // opencode-cli espera EOF en stdin y se colga antes de arrancar (nunca
    // creaba la sesión). stdout/stderr sí se capturan para parsear la respuesta.
    const hijo = spawn(CLI, args, { windowsHide: true, cwd: RAIZ, stdio: ['ignore', 'pipe', 'pipe'] });
    hijoActual = hijo;
    let salida = '', err = '';
    hijo.stdout.on('data', d => salida += d);
    hijo.stderr.on('data', d => err += d);
    // Seguro anti-colgada: si OpenCode no responde en TIMEOUT_MS, se mata el
    // proceso y el mensaje vuelve a la cola para reintentar (o se avisa fallo).
    const reloj = setTimeout(() => {
      try { hijo.kill(); } catch {}
      rechazar(new Error('timeout: OpenCode no respondió en ' + Math.round(TIMEOUT_MS / 60000) + ' min'));
    }, TIMEOUT_MS);
    hijo.on('error', e => { clearTimeout(reloj); if (hijoActual === hijo) hijoActual = null; rechazar(e); });
    hijo.on('close', codigo => {
      clearTimeout(reloj);
      if (hijoActual === hijo) hijoActual = null;
      if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
      if (codigo !== 0) return rechazar(new Error((err || salida).slice(0, 400) || ('salida con código ' + codigo)));
      try { resolver(extraerTexto(salida)); } catch (e) { rechazar(e); }
    });
  });
}

// --format json emite NDJSON: la respuesta final viene en líneas
// {"type":"text","part":{"text":"..."}} (verificado con opencode run)
function extraerTexto(ndjson) {
  const partes = [];
  for (const linea of ndjson.split(/\r?\n/)) {
    if (!linea.trim()) continue;
    let o;
    try { o = JSON.parse(linea); } catch { continue; } // ruido que no es JSON
    if (o.type === 'error') throw new Error(o.error && o.error.message ? o.error.message : 'error de OpenCode');
    if (o.type === 'text' && o.part && typeof o.part.text === 'string') partes.push(o.part.text);
  }
  const texto = partes.join('').trim();
  // '' es válido: pasa cuando pide "solo la foto" — tick() decide qué mandar
  return texto;
}

let ocupado = false;
// Interrupción: si llega un mensaje mientras el agente trabaja en otro, se
// frena la tarea en curso (avisando en el chat) y el nuevo se atiende ya.
// Con la memoria de la sesión, si después pide "continuá" retoma lo anterior.
let hijoActual = null;   // proceso opencode-cli en curso (para poder frenarlo)
let enCurso = null;      // mensaje que se está procesando ahora
let colaLocal = [];      // mensajes detectados mientras trabajábamos
let interrumpido = false;
let notaInterrupcionOk = false; // ¿el aviso "frené" llegó a WhatsApp?

function listarCapturas() {
  try {
    return fs.readdirSync(CAPTURAS)
      .filter(f => /\.(png|jpe?g)$/i.test(f))
      .map(f => ({ f, t: fs.statSync(path.join(CAPTURAS, f)).mtimeMs }))
      .sort((a, b) => a.t - b.t);
  } catch { return []; }
}

// El espacio no se llena: las capturas se borran apenas llegan a WhatsApp
// (el historial vive en el chat) y las que queden sueltas —por un fallo o un
// reinicio— se limpian solas pasados 10 minutos.
function limpiarCapturas() {
  const MAX = 10 * 60 * 1000; // 10 minutos
  try {
    for (const f of fs.readdirSync(CAPTURAS)) {
      if (!/\.(png|jpe?g)$/i.test(f)) continue;
      const ruta = path.join(CAPTURAS, f);
      try {
        if (Date.now() - fs.statSync(ruta).mtimeMs > MAX) fs.unlinkSync(ruta);
      } catch { /* si otro proceso la tiene abierta, se intenta en el próximo tick */ }
    }
  } catch { /* carpeta sin existe */ }
}

async function tick() {
  if (ocupado) return; // no se pisan dos tandas
  ocupado = true;
  try {
    limpiarCapturas();
    const { mensajes } = await pedir('GET', '/agente/pendientes');
    // Lo detectado mientras trabajábamos va primero: el mensaje que
    // interrumpió una tarea no espera detrás de nada.
    let cola = colaLocal.splice(0).concat(mensajes);
    for (;;) {
      if (colaLocal.length) cola = colaLocal.splice(0).concat(cola);
      const m = cola.shift();
      if (!m) break;
      const de = (m.jid || '').split('@')[0];
      console.log(`[${new Date().toLocaleTimeString()}] 📩 ${de}: ${String(m.texto).slice(0, 70)}`);
      enCurso = m;
      interrumpido = false;
      notaInterrupcionOk = false;
      try {
        const antes = new Set(listarCapturas().map(x => x.f));
        const respuesta = await correrAgente(m);
        // ¿El agente guardó capturas mientras trabajaba? Las mandamos también.
        const payload = { id: m.id, texto: respuesta };
        const nuevas = listarCapturas().filter(x => !antes.has(x.f)).slice(-3);
        if (nuevas.length) {
          payload.imagenes = nuevas.map(x => ({
            nombre: x.f,
            data: fs.readFileSync(path.join(CAPTURAS, x.f)).toString('base64')
          }));
          console.log(`  📷 ${nuevas.length} captura(s): ${nuevas.map(x => x.f).join(', ')}`);
        }
        // Sin texto Y sin foto = algo falló → reintenta. Con foto y sin texto
        // está bien: manda solo la imagen (lo que pide con "solo la foto").
        if (!respuesta && !payload.imagenes) throw new Error('OpenCode no devolvió texto ni foto');
        await pedir('POST', '/agente/responder', payload);
        // Ya están en WhatsApp → borrarlas del disco al toque.
        for (const x of nuevas) {
          try { fs.unlinkSync(path.join(CAPTURAS, x.f)); } catch { /* la limpia limpiarCapturas */ }
        }
        console.log(`[${new Date().toLocaleTimeString()}] ✅ respondido a ${de}`);
      } catch (e) {
        if (interrumpido && notaInterrupcionOk) {
          // Ya le avisamos "frené" y el mensaje nuevo manda: sin reintento.
          console.log(`  ✋ ${m.id} frenado a pedido (atendiendo lo nuevo)`);
        } else {
          console.error(`[${new Date().toLocaleTimeString()}] ❌ ${m.id}: ${e.message}`);
          try { await pedir('POST', '/agente/fallo', { id: m.id, motivo: String(e.message).slice(0, 300) }); } catch (e2) { console.error('  no se pudo avisar el fallo:', e2.message); }
        }
      }
      enCurso = null;
    }
  } catch (e) {
    console.error(`[${new Date().toLocaleTimeString()}] ⚠️ poll: ${e.message}`);
  } finally {
    ocupado = false;
  }
}

// Mientras el agente trabaja en una tarea, este vigilante le pregunta al bot
// cada pocos segundos si hay mensajes nuevos. Si los hay: frena la tarea en
// curso (avisando en el chat) y los atiende de inmediato — así "escucha" a
// Santiago aunque esté ocupado.
async function vigilar() {
  if (!ocupado) return; // libre → lo atiende el tick normal
  let nuevos = [];
  try { ({ mensajes: nuevos } = await pedir('GET', '/agente/pendientes')); } catch { return; }
  // El bot re-encola a los 3 minutos todo lo que quedó procesando (la tarea
  // en curso o una esperando en la cola). Eso NO es un mensaje nuevo: sin
  // este filtro la tarea se interrumpía a sí misma a los 3 min y mandaba un
  // "frené" confuso por el mismo mensaje.
  const enCola = new Set(colaLocal.map(x => x.id));
  nuevos = nuevos.filter(m => (!enCurso || m.id !== enCurso.id) && !enCola.has(m.id));
  if (!nuevos.length) return;
  if (hijoActual && enCurso && !interrumpido) {
    interrumpido = true;
    console.log(`[${new Date().toLocaleTimeString()}] ✋ interrumpo "${String(enCurso.texto).slice(0, 50)}" por mensaje nuevo`);
    try {
      await pedir('POST', '/agente/responder', {
        id: enCurso.id,
        texto: '✋ Frené lo que estaba haciendo por tu mensaje nuevo — ya atiendo esto. Si querés que retome lo anterior, decime "continuá".',
      });
      notaInterrupcionOk = true;
    } catch (e) { console.error('  no se pudo avisar la interrupción:', e.message); }
    try { hijoActual.kill(); } catch {}
  }
  for (const m of nuevos) {
    console.log(`[${new Date().toLocaleTimeString()}] 📩 ${(m.jid || '').split('@')[0]}: ${String(m.texto).slice(0, 70)} (esperó la tarea anterior)`);
    colaLocal.push(m);
  }
}

console.log(`🤖 Relay agente → ${BOT_URL}`);
console.log(`🧠 Modelo: ${MODELO}`);
console.log(`⏱️  Cada ${INTERVALO} ms — dejá esta ventana abierta.`);
console.log(`✋ Interrupción activa: si mandás algo mientras trabaja, frena lo anterior y te atiende.`);
tick();
setInterval(tick, INTERVALO);
setInterval(vigilar, INTERVALO);

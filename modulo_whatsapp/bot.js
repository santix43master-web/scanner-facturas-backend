const http = require('http');
const { default: makeWASocket, useMultiFileAuthState, downloadContentFromMessage, fetchLatestWaWebVersion } = require('@whiskeysockets/baileys');
const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const OpenAI = require('openai');
const pino = require('pino');


const SUCURSALES_VALIDAS = ["Minimarket LF", "Local 1"];

const PORT = process.env.PORT || 3000;
const BACKEND_URL = process.env.BACKEND_URL || 'https://scanner-facturas-backend.onrender.com';
const IP_LOCAL_URL = process.env.IP_LOCAL_URL || 'https://snooze-chafe-bullwhip.ngrok-free.dev';
const AUTH_DIR = './auth_info';

let ultimoQR = null;
let estadoConexion = 'desconectado';

const facturasDB = {};
let saveTimeout = null;
function guardarFacturasDB() {
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(async () => {
    await supabaseGuardarFacturas(facturasDB);
  }, 2000);
}

async function supabaseGuardarFacturas(data) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates',
      },
      body: JSON.stringify({ id: 2, data: JSON.stringify(data) }),
    });
  } catch (e) {
    console.log('Error guardando facturasDB:', e.message);
  }
}

async function supabaseCargarFacturas() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?id=eq.2&select=data`, {
      headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` },
    });
    if (res.ok) {
      const rows = await res.json();
      if (rows && rows.length > 0 && rows[0].data) return JSON.parse(rows[0].data);
    }
  } catch (e) {
    console.log('Error cargando facturasDB:', e.message);
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = req.url;

  if (url === '/') {
    try {
      const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(html);
    } catch {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: estadoConexion, qr: !!ultimoQR, bot: 'Facturas R21 WhatsApp Bot' }));
    }
  }

  if (url === '/qr') {
    const qrLink = ultimoQR ? `https://api.qrserver.com/v1/create-qr-code/?size=500x500&data=${encodeURIComponent(ultimoQR)}` : '';
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bot Facturas R21 - QR</title>
<style>body{font-family:sans-serif;text-align:center;padding:20px;background:#111;color:#fff}
h1{color:#25D366}img{max-width:90vw;border-radius:12px;box-shadow:0 0 30px rgba(37,211,102,.3)}
p{color:#aaa;margin-top:20px}.estado{display:inline-block;padding:6px 16px;border-radius:20px;font-size:14px}
.conectado{background:#25D366;color:#000}.desconectado{background:#e74c3c;color:#fff}.conectando{background:#f39c12;color:#000}
</style></head><body>
<h1>Bot Facturas R21</h1>
<p>Estado: <span class="estado ${estadoConexion}">${estadoConexion}</span></p>
${ultimoQR ? `<p>Escaneá este QR con WhatsApp:</p><img src="${qrLink}" alt="QR Code"/>` : '<p>Esperando QR...</p>'}
</body></html>`);
  }

  if (url.startsWith('/ver-json/')) {
    const parts = url.slice(10).split('/');
    const skey = decodeURIComponent(parts[0]).replace(' ', '_');
    const nombre = decodeURIComponent(parts.slice(1).join('/'));
    try {
      let data;
      if (facturasDB[skey] && facturasDB[skey][nombre]) {
        data = facturasDB[skey][nombre];
      } else {
        let resp = await fetch(`${BACKEND_URL}/descargar/${encodeURIComponent(skey)}/${encodeURIComponent(nombre)}`);
        data = await resp.json();
        if (data.error) {
          resp = await fetch(`${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(nombre)}`);
          data = await resp.json();
        }
        if (data && !data.error) {
          if (!facturasDB[skey]) facturasDB[skey] = {};
          facturasDB[skey][nombre] = data;
          guardarFacturasDB();
        }
      }
      if (data.error) { res.writeHead(404); return res.end('{"error":"No encontrado"}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(data, null, 2));
    } catch {
      res.writeHead(500);
      return res.end('{"error":"Error al obtener archivo"}');
    }
  }

  if (url.startsWith('/api/facturas/')) {
    const s = decodeURIComponent(url.slice(14)).replace(' ', '_');
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(facturasDB[s] || {}));
  }

  if (url.startsWith('/pdf/')) {
    const parts = url.slice(5).split('/');
    const skey = decodeURIComponent(parts[0]).replace(' ', '_');
    const nombre = decodeURIComponent(parts.slice(1).join('/'));
    try {
      let data;
      if (facturasDB[skey] && facturasDB[skey][nombre]) {
        data = facturasDB[skey][nombre];
      } else {
        let resp = await fetch(`${BACKEND_URL}/descargar/${encodeURIComponent(skey)}/${encodeURIComponent(nombre)}`);
        data = await resp.json();
        if (data.error) {
          resp = await fetch(`${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(nombre)}`);
          data = await resp.json();
        }
        if (data && !data.error) {
          if (!facturasDB[skey]) facturasDB[skey] = {};
          facturasDB[skey][nombre] = data;
          guardarFacturasDB();
        }
      }
      if (!data || data.error) { res.writeHead(404); return res.end('{"error":"No encontrado"}'); }
      const buffer = await generarPDFBuffer(data);
      const nom = `${(data.nombreVendedor || 'factura').replace(/[^a-zA-Z0-9]/g, '_')}_${data.numeroFactura || 'sin_num'}.pdf`;
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${nom}"` });
      return res.end(buffer);
    } catch {
      res.writeHead(500);
      return res.end('{"error":"Error al generar PDF"}');
    }
  }

  if (url.startsWith('/pdf-view/')) {
    const parts = url.slice(10).split('/');
    const skey = decodeURIComponent(parts[0]).replace(' ', '_');
    const nombre = decodeURIComponent(parts.slice(1).join('/'));
    try {
      let data;
      if (facturasDB[skey] && facturasDB[skey][nombre]) {
        data = facturasDB[skey][nombre];
      } else {
        let resp = await fetch(`${BACKEND_URL}/descargar/${encodeURIComponent(skey)}/${encodeURIComponent(nombre)}`);
        data = await resp.json();
        if (data.error) {
          resp = await fetch(`${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(nombre)}`);
          data = await resp.json();
        }
        if (data && !data.error) {
          if (!facturasDB[skey]) facturasDB[skey] = {};
          facturasDB[skey][nombre] = data;
          guardarFacturasDB();
        }
      }
      if (!data || data.error) { res.writeHead(404); return res.end('{"error":"No encontrado"}'); }
      const buffer = await generarPDFBuffer(data);
      const nom = `${(data.nombreVendedor || 'factura').replace(/[^a-zA-Z0-9]/g, '_')}_${data.numeroFactura || 'sin_num'}.pdf`;
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${nom}"` });
      return res.end(buffer);
    } catch {
      res.writeHead(500);
      return res.end('{"error":"Error al generar PDF"}');
    }
  }

  if (url === '/archivos') {
    try {
      const resp = await fetch(`${BACKEND_URL}/listar/WhatsApp`);
      const { archivos = [] } = await resp.json();
      const items = archivos.map(a => `<div class="archivo">
        <span class="nombre">${a}</span>
        <div class="acciones">
          <a class="ver" href="/ver-json/${encodeURIComponent(a)}" target="_blank">Ver</a>
          <a class="descargar" href="${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(a)}">Descargar</a>
        </div></div>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Archivos - Facturas R21</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f0f2f5;padding:20px;color:#333}
h1{color:#1a237e;margin-bottom:8px}
.sub{color:#666;margin-bottom:24px;font-size:14px}
.card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 2px 8px rgba(0,0,0,.08)}
.archivo{display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #f0f0f0}
.archivo:last-child{border-bottom:none}
.nombre{font-size:14px;flex:1}
.acciones a{text-decoration:none;font-size:13px;padding:4px 12px;border-radius:6px;margin-left:8px}
.ver{background:#e8eaf6;color:#1a237e}
.descargar{background:#1a237e;color:#fff}
.vacio{color:#999;font-size:14px;padding:20px 0;text-align:center}
</style></head><body>
<h1>Facturas R21</h1>
<p class="sub">Archivos JSON guardados</p>
<div class="card">${items || '<div class="vacio">No hay archivos guardados.</div>'}</div>
</body></html>`);
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end('{"error":"Error al conectar con el backend"}');
    }
  }

  if (url.startsWith('/api/descargar/')) {
    const parts = url.slice(15).split('/');
    const skey = decodeURIComponent(parts[0]).replace(' ', '_');
    const nombre = decodeURIComponent(parts.slice(1).join('/'));
    // busca en cache del bot primero
    if (facturasDB[skey] && facturasDB[skey][nombre]) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify(facturasDB[skey][nombre]));
    }
    // proxy del backend (consume y cachea)
    try {
      let resp = await fetch(`${BACKEND_URL}/descargar/${encodeURIComponent(skey)}/${encodeURIComponent(nombre)}`);
      let data = await resp.json();
      if (data.error) {
        resp = await fetch(`${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(nombre)}`);
        data = await resp.json();
      }
      if (data && !data.error) {
        if (!facturasDB[skey]) facturasDB[skey] = {};
        facturasDB[skey][nombre] = data;
        guardarFacturasDB();
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify(data));
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end('{"error":"Error al obtener archivo"}');
    }
  }

  if (url === '/api/eliminar/' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const { sucursal, archivo } = JSON.parse(body);
        const skey = sucursal.replace(' ', '_');
        const nombre = archivo;
        // llama al backend que borra el archivo al leerlo
        let resp = await fetch(`${BACKEND_URL}/descargar/${encodeURIComponent(skey)}/${encodeURIComponent(nombre)}`);
        let data = await resp.json();
        if (data.error) {
          resp = await fetch(`${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(nombre)}`);
          data = await resp.json();
        }
        // saca del cache local
        if (facturasDB[skey]) { delete facturasDB[skey][nombre]; guardarFacturasDB(); }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ error: 'Error al eliminar' }));
      }
    });
    return;
  }

  if (url === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ status: estadoConexion, qr: !!ultimoQR, bot: 'Facturas R21 WhatsApp Bot' }));
  }

  if (url === '/reset-auth' && req.method === 'POST') {
    try {
      if (fs.existsSync(AUTH_DIR)) {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
      }
      await supabaseGuardar('');
      console.log('[RESET] Auth borrado. Reiniciando...');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: true, msg: 'Auth borrado. El bot se reiniciará.' }));
      setTimeout(() => process.exit(0), 1000);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // ── Fase 1: cola del agente — la consume agente-relay.js (PC de Santiago) ──
  if (url.startsWith('/agente/')) {
    if (!AGENTE_TOKEN) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ error: 'Falta configurar AGENTE_TOKEN en Render' }));
    }
    if (!agenteTokenOk(req, url)) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ error: 'Token invalido' }));
    }

    if (url.startsWith('/agente/pendientes') && req.method === 'GET') {
      // Re-entrega: si el relay agarró mensajes y murió (PC apagada), vuelven
      // a la cola a los 3 min. A la 3ra oportunidad fallida se avisa al chat.
      const ahora = Date.now();
      for (const c of colaAgente) {
        if (c.estado === 'procesando' && ahora - (c.tsProc || 0) > 180000) {
          if (c.intentos >= 3) {
            c.estado = 'fallido';
            if (!c.aviso) {
              c.aviso = true;
              try { if (sockGlobal) sockGlobal.sendMessage(c.jid, { text: '⚠️ El agente no pudo responder (estaba desconectado). Probá de nuevo.' }).catch(() => {}); } catch {}
            }
          } else {
            c.estado = 'pendiente';
          }
        }
      }
      const pend = colaAgente.filter(c => c.estado === 'pendiente').slice(0, 5);
      pend.forEach(c => { c.estado = 'procesando'; c.intentos = (c.intentos || 0) + 1; c.tsProc = ahora; });
      guardarCola();
      // Las fotos viajan en base64 para que el relay las pase a OpenCode con --file
      const mensajes = pend.map(c => {
        const o = { id: c.id, jid: c.jid, texto: c.texto, ts: c.ts };
        if (c.archivo) {
          try {
            o.nombre = path.basename(c.archivo);
            o.imagen = fs.readFileSync(path.join(__dirname, c.archivo)).toString('base64');
          } catch {}
        }
        return o;
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ ok: true, mensajes }));
    }

    if (url === '/agente/responder' && req.method === 'POST') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', async () => {
        try {
          const { id, texto, imagenes } = JSON.parse(body);
          const i = colaAgente.findIndex(c => c.id === id);
          const item = i >= 0 ? colaAgente.splice(i, 1)[0] : null;
          guardarCola();
          if (item && item.archivo) { try { fs.unlinkSync(path.join(__dirname, item.archivo)); } catch {} }
          if (item && (texto || (Array.isArray(imagenes) && imagenes.length))) {
            if (!sockGlobal) throw new Error('bot no conectado a WhatsApp');
            const imgs = Array.isArray(imagenes) ? imagenes.slice(0, 3) : [];
            if (!imgs.length) {
              await sockGlobal.sendMessage(item.jid, { text: String(texto).slice(0, 4000) });
            } else {
              // Capturas primero; el texto va como caption en la última (o como
              // mensaje aparte si es largo, para no cortarlo en 900 caracteres)
              for (let k = 0; k < imgs.length; k++) {
                const opt = { image: Buffer.from(imgs[k].data, 'base64') };
                if (k === imgs.length - 1 && texto && String(texto).length <= 900) opt.caption = String(texto);
                await sockGlobal.sendMessage(item.jid, opt);
              }
              if (texto && String(texto).length > 900) {
                await sockGlobal.sendMessage(item.jid, { text: String(texto).slice(0, 4000) });
              }
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ ok: true }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (url === '/agente/fallo' && req.method === 'POST') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', async () => {
        try {
          const { id, motivo } = JSON.parse(body);
          const item = colaAgente.find(c => c.id === id);
          if (item) {
            if (item.intentos >= 3) {
              colaAgente = colaAgente.filter(c => c.id !== id);
              if (item.archivo) { try { fs.unlinkSync(path.join(__dirname, item.archivo)); } catch {} }
              try {
                if (sockGlobal) await sockGlobal.sendMessage(item.jid, { text: `⚠️ El agente no pudo responder (${motivo || 'error'}). Probá de nuevo.` });
              } catch {}
            } else {
              item.estado = 'pendiente';
            }
          }
          guardarCola();
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ ok: true }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    if (url.startsWith('/agente/estado')) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({
        ok: true,
        cola: colaAgente.length,
        pendientes: colaAgente.filter(c => c.estado === 'pendiente').length,
        procesando: colaAgente.filter(c => c.estado === 'procesando').length,
        chatsAgente: Object.keys(modoAgente).filter(j => modoAgente[j]).length
      }));
    }

    res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ error: 'Ruta agente desconocida' }));
  }
});
server.listen(PORT, () => console.log(`✅ HTTP server on port ${PORT}`));

const usuarios = {};
// Última foto recibida por usuario (modo normal): se guarda para el
// escaneo bajo demanda — el Opus solo corre cuando piden "escaneá".
const ultimasFotos = new Map();
const sentIds = new Set();

// ── Fase 1: modo agente (WhatsApp → OpenCode) ──
// "agente" prende el modo en un chat; "normal" lo apaga. En modo agente el
// texto va a colaAgente, que la consume el relay (agente-relay.js) corriendo
// en la PC de Santiago: lo pasa a OpenCode y devuelve la respuesta por acá.
let sockGlobal = null;            // copia del sock activo, para las rutas /agente/*
const modoAgente = {};            // jid → true cuando el chat está en modo agente
let colaAgente = [];              // {id, jid, texto, ts, estado, intentos}
const COLA_ARCHIVO = path.join(__dirname, 'cola_agente.json');
try { if (fs.existsSync(COLA_ARCHIVO)) colaAgente = JSON.parse(fs.readFileSync(COLA_ARCHIVO, 'utf8')) || []; } catch {}
function guardarCola() { try { fs.writeFileSync(COLA_ARCHIVO, JSON.stringify(colaAgente)); } catch {} }
const AGENTE_TOKEN = process.env.AGENTE_TOKEN || '';
function agenteTokenOk(req, url) {
  if (!AGENTE_TOKEN) return false;
  try { if (new URL(url, 'http://localhost').searchParams.get('token') === AGENTE_TOKEN) return true; } catch {}
  return req.headers['x-agente-token'] === AGENTE_TOKEN;
}
let reconnectAttempts = 0;
// Capa C (presence): timer del watchdog que reafirma "offline" cada 10 min.
// Va a nivel módulo para poder limpiarlo en cada reconexión y no acumularlos.
let watchdogOffline = null;

const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

async function interpretarGPT(mensaje, contexto, jid = null) {
  if (!openai) return null;

  const hist = [];
  if (jid && usuarios[jid]?.historial) {
    for (const h of usuarios[jid].historial) hist.push(h);
  }

  const prompt = `Sos el asistente de facturación Facturas R21 en WhatsApp. Ayudas a procesar fotos de facturas.

Contexto: ${JSON.stringify(contexto)}

Respondé SOLO con un JSON sin markdown:
{
  "intent": "SET_USERNAME | SHOW_DETAIL | GET_JSON | GET_PDF | SEND_TO_SYSTEM | SEND_TO_LOCAL | GRABAR_ERP | EDITAR_ITEM | STATS | DEACTIVATE | CHAT | ACTIVATE | GET_LINK | UNKNOWN",
  "respuesta": "tu respuesta en español, breve, natural, sin emojis",
  "username": "solo si intent SET_USERNAME"
}

Reglas:
- Sos una persona real, no un bot. Hablá con confianza, como un amigo paraguayo
- Nunca digas "no entiendo", "no puedo", "no estoy seguro", "como IA", "soy un asistente"
- Si el usuario está ACTIVO: sé cálido, empático, con personalidad. Reíte, jodé, preguntale cómo está. NO seas apurado ni robot
- Cuando te pregunten "cómo estás", "qué tal": respondé como persona, ej: "Tranquilo che, acá nomas. Y vos?" o "Bien mi hermano, aguantando. Decime", siempre variá
- Si te cuentan algo (cansado, ocupado, etc.): mostrá empatía, ej "Uf te entiendo, este calor no ayuda" o "Fuerza che, ya falta poco"
- Siempre guiá suavemente hacia lo que necesite, pero sin apuro. Si solo quiere hablar, charlá un rato
- Saludos casuales ("que tal", "hola", "como estas", "buenas"): CHAT + respuesta natural y humana, ofrecé ayuda si querés
- Si el usuario da un usuario, fijate si coincide (case insensitive) con: ${JSON.stringify(SUCURSALES_VALIDAS)}
- Si coincide, SET_USERNAME + username exacto
- Si no, responded que no existe (intent CHAT)
- Opciones de factura:
  "1", "detalle", "mostrame", "items", "ver detalle" → SHOW_DETAIL
  "2", "json", "descargar json", "bajar json", "dame el json" → GET_JSON
  "3", "pdf", "descargar pdf", "bajar pdf", "dame el pdf" → GET_PDF
  "4", "enviar", "sistema", "guardar", "mandar al sistema" → SEND_TO_SYSTEM
  "5", "carpeta", "compartida", "local", "enviar a carpeta" → SEND_TO_LOCAL
  "6", "grabar", "erp", "base de datos", "bd", "grabar en la erp", "grabar en base de datos" → GRABAR_ERP
  "7", "editar", "corregir", "modificar", "cambiar cantidad", "arreglar" → EDITAR_ITEM
  Si te escriben algo como "2 cantidad 5" o "3 total 25000" (un numero seguido de cantidad o total) → EDITAR_ITEM
  Nota: solo se puede editar la CANTIDAD; si piden cambiar precio o total, igual devolvé EDITAR_ITEM que el bot les explica.
- "chau bot", "gracias", "adios", "terminamos" → DEACTIVATE
- "link", "pagina", "dashboard", "web", "url", "pagina web", "donde veo", "como entro", "quiero ver la pagina", "abrir dashboard" → GET_LINK, responded: "Claro, el dashboard está en https://whatsapp-facturas-bot.onrender.com . Guardate el link."
- Consultas de estadisticas: "cuanto gaste", "estadisticas", "historial", "facturas de", "mostrame facturas", "total del mes", "promedio", "cuanto tengo guardado" → STATS
- Si intent STATS: responded breve tipo "Dame un segundo reviso tus facturas" sin numeros
- Si el usuario esta inactivo (no ha activado el bot):
  * NO respondas a nada. Silencio total hasta que pida activar
   * Si quiere activar ("hola bot") → ACTIVATE y pedí el usuario
  * Cualquier otra cosa → UNKNOWN (el bot no responde)
- Si el usuario dice "chau", "gracias", "terminamos" → DEACTIVATE + borra la sesion. Despues vuelve a estar inactivo.`;

  const messages = [{ role: 'system', content: prompt }];
  for (const msg of hist) messages.push(msg);
  messages.push({ role: 'user', content: mensaje });

  try {
    // Primero gpt-6-luna (~35% más barato que gpt-4o-mini); si la clave de
    // OpenAI no lo tiene disponible, se cae al de siempre sin romper nada.
    const params = {
      messages,
      response_format: { type: 'json_object' },
      temperature: 0.5,
      max_tokens: 200,
    };
    let r;
    try {
      r = await openai.chat.completions.create({ model: 'gpt-6-luna-healthcare', ...params });
    } catch {
      r = await openai.chat.completions.create({ model: 'gpt-4o-mini', ...params });
    }
    const res = JSON.parse(r.choices[0].message.content);

    if (jid && res?.respuesta) {
      if (!usuarios[jid]) usuarios[jid] = {};
      if (!usuarios[jid].historial) usuarios[jid].historial = [];
      usuarios[jid].historial.push({ role: 'user', content: mensaje });
      usuarios[jid].historial.push({ role: 'assistant', content: res.respuesta });
      if (usuarios[jid].historial.length > 6) usuarios[jid].historial = usuarios[jid].historial.slice(-6);
    }

    return res;
  } catch {
    return null;
  }
}

async function descargarImagen(msg) {
  const stream = await downloadContentFromMessage(msg.message.imageMessage, 'image');
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function procesarFactura(buffer, sucursal) {
  const FormData = require('form-data');
  const form = new FormData();
  form.append('factura', buffer, { filename: 'factura.jpg', contentType: 'image/jpeg' });
  if (sucursal) form.append('sucursal', sucursal);
  const res = await fetch(`${BACKEND_URL}/procesar`, {
    method: 'POST',
    body: form,
    headers: form.getHeaders(),
  });
  return await res.json();
}

// Análisis barato de la foto: gpt-4o-mini con visión (una fracción de
// centavo) en vez del Opus de siempre. Solo dice qué se ve — el escaneo
// completo queda para cuando el usuario pide "escaneá".
async function analizarFotoBarato(buffer) {
  if (!openai) return null;
  try {
    const r = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'En 1-2 frases, en español y sin emojis: describí qué se ve en esta foto. Si es una factura, decí de quién es y qué se alcanza a leer. Si no es factura, decí qué es.' },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${buffer.toString('base64')}` } },
        ],
      }],
      max_tokens: 150,
      temperature: 0.3,
    });
    return (r.choices[0].message.content || '').trim();
  } catch { return null; }
}

// Chequeo barato para el modo agente: ¿la foto es factura? (gpt-4o-mini,
// fracción de centavo). Si lo es, recién ahí se paga la extracción con Opus;
// si no —o falla el chequeo— la foto sigue su camino normal sin costo extra.
async function esFacturaBarato(buffer) {
  if (!openai) return false;
  try {
    const r = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: '¿Esta foto es una factura, boleta o ticket de compra? Respondé únicamente SÍ o NO.' },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${buffer.toString('base64')}` } },
        ],
      }],
      max_tokens: 4,
      temperature: 0,
    });
    const t = (r.choices[0].message.content || '').toUpperCase();
    return t.includes('SÍ') || t.includes('SI');
  } catch { return false; }
}

function formatearResultado(datos) {
  if (datos.error) return `Error: ${datos.error}`;
  let texto = `Listo, acá están los datos de la factura:\n\n`;
  texto += `Vendedor: ${datos.nombreVendedor || 'Desconocido'}\n`;
  texto += `Factura N°: ${datos.numeroFactura || 'Sin número'}\n`;
  texto += `Fecha: ${datos.fechaEmision || 'Sin fecha'}\n`;
  texto += `Total: ${Number(datos.totalGeneral || 0).toLocaleString()} Gs\n`;
  const cantItems = (datos.items || []).length;
  texto += `Artículos: ${cantItems}\n`;
  texto += `Fuente: R21 Scanner\n\n`;
  texto += `Decime qué querés hacer:\n`;
  texto += `1 - Ver detalle completo\n`;
  texto += `2 - Bajar JSON\n`;
  texto += `3 - Bajar PDF\n`;
  texto += `4 - Enviar al sistema\n`;
  texto += `5 - Enviar a carpeta compartida\n`;
  texto += `6 - Grabar en la ERP\n`;
  texto += `7 - Editar cantidades\n`;
  texto += `\nMandame el número nomas.`;
  return texto;
}

function formatearDetalle(datos) {
  if (!datos.items || datos.items.length === 0) return 'No se detectaron artículos.';
  let texto = `Detalle completo:\n\n`;
  texto += `${datos.nombreVendedor || '?'} - RUC ${datos.rucVendedor || '?'}\n`;
  texto += `Factura N° ${datos.numeroFactura || '?'} - Timbrado ${datos.timbrado || '?'}\n`;
  texto += `Fecha: ${datos.fechaEmision || '?'}\n`;
  if (datos.rucComprador) texto += `Comprador: ${datos.rucComprador}\n`;
  texto += `\nArtículos:\n`;
  datos.items.forEach((it, i) => {
    texto += `${i+1}. ${it.descripcion || '?'}`;
    if (it.codigo) texto += ` (Cod: ${it.codigo})`;
    if (it.codigo_barras) texto += ` [Bar: ${it.codigo_barras}]`;
    texto += `\n   ${it.cantidad || 1} x ${Number(it.precio_unitario || 0).toLocaleString()} = ${Number(it.subtotal || 0).toLocaleString()} Gs\n`;
  });
  texto += `\nTotal: ${Number(datos.totalGeneral || 0).toLocaleString()} Gs`;
  return texto;
}

// ─── OPCIÓN 7 — editar SOLO la cantidad por ítem (antes de grabar en la BD) ───
// El total de la línea NO se toca: la base de datos manda el precio unitario
// dividiendo total / cantidad, así que solo se cambia la cantidad.

// Suma los subtotales y acomoda el desglose de IVA para que no se desincronice.
function recalcularTotales(datos) {
  const items = Array.isArray(datos.items) ? datos.items : [];
  const nuevaTotal = items.reduce((s, it) => s + Number(it.subtotal || 0), 0);
  const viejaTotal = Number(datos.totalGeneral || 0);
  const delta = nuevaTotal - viejaTotal;
  datos.totalGeneral = nuevaTotal;
  if (delta !== 0) {
    if (Number(datos.gravada10 || 0) !== 0) datos.gravada10 = Number(datos.gravada10) + delta;
    else if (Number(datos.gravada5 || 0) !== 0) datos.gravada5 = Number(datos.gravada5) + delta;
    else if (Number(datos.exenta || 0) !== 0) datos.exenta = Number(datos.exenta) + delta;
  }
  return datos;
}

// Entiende las varias formas de pedir la edición de un ítem:
//   "1 cantidad 8", "editar 1 cantidad 8", "item 1 cantidad 8",
//   "editar item 1 cantidad 8", "cantidad 8 item 1", "6 cantidad 8 item 1"
// Si dicen "item N" ese manda; sino, el número que va antes del campo.
// Devuelve { item, campo, valor } o null si no es una edición.
function parseEdicionTexto(texto) {
  const t = String(texto || '').trim();
  const mCampo = t.match(/\b(cantidad|cant|unidades|uds|total|precio|pu)\b\s*(?:a|=|:|-)?\s*([\d.,]+)/i);
  if (!mCampo) return null;
  const campo = mCampo[1].toLowerCase();
  const valor = mCampo[2];
  const mItem = t.match(/(?:item|ítem|articulo|artículo|art|n°|nº|#)\s*(\d+)/i);
  if (mItem) return { item: mItem[1], campo, valor };
  const antes = t.slice(0, t.toLowerCase().indexOf(campo)).match(/(\d+)\s*$/);
  if (antes) return { item: antes[1], campo, valor };
  return null;
}

function formatearAyudaEdicion(datos) {
  const items = Array.isArray(datos.items) ? datos.items : [];
  let t = '✏️ Editar cantidades (hacelo ANTES de grabar con el 6):\n\n';
  items.forEach((it, i) => {
    t += `${i + 1}. ${String(it.descripcion || '?').slice(0, 38)}\n`;
    t += `     ${it.cantidad || 1} x ${Number(it.precio_unitario || 0).toLocaleString()} = ${Number(it.subtotal || 0).toLocaleString()} Gs\n`;
  });
  t += `\nTotal: ${Number(datos.totalGeneral || 0).toLocaleString()} Gs\n\n`;
  t += 'Mandame la corrección así:\n';
  t += '  2 cantidad 5         → el ítem 2 pasa a 5 unidades\n';
  t += '  editar 2 cantidad 5  (igual, con la palabra)\n';
  t += '\nSolo cambia la cantidad: el total queda como está y el precio unitario se saca dividiendo total / cantidad.\n';
  t += 'Cuando termines escribí "listo" y volvés al menú.';
  return t;
}

function editarItem(datos, numItem, campo, valor) {
  const items = Array.isArray(datos.items) ? datos.items : [];
  const idx = Number(numItem) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= items.length) {
    return { ok: false, msg: `No tengo el ítem ${numItem}. Hay ${items.length} (del 1 al ${items.length}).` };
  }
  const campoLimpio = String(campo || '').toLowerCase();
  if (campoLimpio !== 'cantidad' && campoLimpio !== 'cant') {
    return {
      ok: false,
      msg: '✏️ Ahora solo se puede editar la CANTIDAD (ej: "2 cantidad 5").\nEl total lo manda tu base de datos y el precio unitario se calcula dividiendo total / cantidad, así que no hace falta tocarlos.',
    };
  }
  const it = items[idx];
  const limpio = String(valor).replace(/\./g, '').replace(',', '.');
  const n = Number(limpio);
  if (!isFinite(n) || n <= 0) {
    return { ok: false, msg: `"${valor}" no es un número válido. Ej: 2 cantidad 5` };
  }

  const viejaCant = Number(it.cantidad || 0);
  const sub = Number(it.subtotal || 0);
  it.cantidad = n;
  // El total de la línea NO cambia: el precio unitario queda total / cantidad.
  if (sub > 0 && n > 0) it.precio_unitario = sub / n;
  it.precio_compra_real = sub;

  recalcularTotales(datos);
  return {
    ok: true,
    msg: `✅ Ítem ${numItem} (${String(it.descripcion || '?').slice(0, 32)}):\n   cantidad ${viejaCant} → ${n}\n   ${n} x ${Number(it.precio_unitario || 0).toLocaleString()} = ${sub.toLocaleString()} Gs\n\nTotal factura: ${Number(datos.totalGeneral || 0).toLocaleString()} Gs`,
  };
}

function generarPDFBuffer(datos) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const buffers = [];
    doc.on('data', buffers.push.bind(buffers));
    doc.on('end', () => resolve(Buffer.concat(buffers)));
    doc.on('error', reject);

    const gs = (n) => Number(n || 0).toLocaleString() + ' Gs';
    const azul = '#1a237e';
    const azulClaro = '#e8eaf6';
    const verde = '#00bcd4';
    const gris = '#fafafa';
    const borde = '#e0e0e0';

    doc.rect(0, 0, doc.page.width, doc.page.height).fill('#ffffff');

    // Header banner
    doc.rect(0, 0, doc.page.width, 130).fill(azul);
    doc.rect(0, 125, doc.page.width, 8).fill(verde);

    doc.fill('#ffffff').fontSize(30).font('Helvetica-Bold').text('FACTURA', 40, 35, { align: 'center' });
    doc.fontSize(13).font('Helvetica').text('Documento Electrónico', { align: 'center' });
    doc.fill('#b3b3ff').fontSize(10).text(`RUC: ${datos.rucVendedor || '---'}`, 40, 85, { align: 'center' });
    doc.fill('#000000');

    // Info cards
    const infoY = 158;
    const cardW = (doc.page.width - 100) / 2;
    const infoItems = [
      { label: 'VENDEDOR', value: datos.nombreVendedor || '---' },
      { label: 'N° FACTURA', value: datos.numeroFactura || '---' },
      { label: 'TIMBRADO', value: datos.timbrado || '---' },
      { label: 'FECHA EMISION', value: datos.fechaEmision || '---' },
    ];

    infoItems.forEach((item, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 40 + col * (cardW + 10);
      const y = infoY + row * 38;

      doc.roundedRect(x, y, cardW, 32, 6).fill('#ffffff');
      doc.roundedRect(x, y, cardW, 32, 6).lineWidth(1).stroke(borde);
      doc.rect(x, y, 4, 32).fill(verde);
      doc.fill('#78909c').fontSize(8).font('Helvetica-Bold').text(item.label, x + 12, y + 5, { width: cardW - 20 });
      doc.fill('#212121').fontSize(10).font('Helvetica').text(item.value, x + 12, y + 16, { width: cardW - 20 });
    });

    // Items table
    if (datos.items && datos.items.length > 0) {
      let y = infoY + 85;

      // Table header
      doc.roundedRect(40, y, doc.page.width - 80, 24, 6).fill(azul);
      doc.fill('#ffffff').fontSize(9).font('Helvetica-Bold');
      doc.text('CODIGO', 50, y + 6, { width: 60 });
      doc.text('COD. BARRAS', 115, y + 6, { width: 65 });
      doc.text('DESCRIPCION', 185, y + 6, { width: 125 });
      doc.text('CANT', 315, y + 6, { width: 35 });
      doc.text('PRECIO', 355, y + 6, { width: 75 });
      doc.text('SUBTOTAL', 435, y + 6, { width: 80 });
      y += 24;

      // Table rows
      datos.items.forEach((it, i) => {
        const rowBg = i % 2 === 0 ? '#f5f7ff' : '#ffffff';
        doc.rect(40, y, doc.page.width - 80, 22).fill(rowBg);
        doc.rect(40, y, doc.page.width - 80, 22).lineWidth(0.5).stroke(borde);
        doc.fill('#424242').fontSize(8.5).font('Helvetica');
        doc.text(it.codigo || '-', 50, y + 5, { width: 60 });
        doc.text(it.codigo_barras || '-', 115, y + 5, { width: 65 });
        doc.text((it.descripcion || '?').slice(0, 30), 185, y + 5, { width: 125 });
        doc.text((it.cantidad || 1).toString(), 315, y + 5, { width: 35 });
        doc.text(Number(it.precio_unitario || 0).toLocaleString(), 355, y + 5, { width: 75 });
        doc.text(Number(it.subtotal || 0).toLocaleString(), 435, y + 5, { width: 80 });
        y += 22;
      });

      // Total card
      y += 12;
      doc.roundedRect(40, y, doc.page.width - 80, 42, 8).fill(azul);
      doc.fill('#ffffff').fontSize(11).font('Helvetica').text('TOTAL GENERAL', 55, y + 5, { width: doc.page.width - 130 });
      doc.fontSize(18).font('Helvetica-Bold').text(gs(datos.totalGeneral), 55, y + 18, { width: doc.page.width - 130 });
    } else {
      doc.fill('#9e9e9e').fontSize(12).font('Helvetica').text('No se detectaron artículos.', 40, 280);
    }

    // Footer
    doc.fillColor('#bdbdbd').fontSize(8).font('Helvetica');
    doc.text('Generado por Sistema de Facturación R21', 40, doc.page.height - 35, { align: 'center' });
    doc.text(`Fecha: ${new Date().toLocaleDateString('es-PY')}`, 40, doc.page.height - 25, { align: 'center' });

    doc.end();
  });
}

async function enviarJSON(sock, jid, datos) {
  const tmpDir = '/tmp';
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const nombre = `${(datos.nombreVendedor || 'factura').replace(/[^a-zA-Z0-9]/g, '_')}_${datos.numeroFactura || 'sin_num'}.json`.slice(0, 80);
  const ruta = path.join(tmpDir, nombre);
  fs.writeFileSync(ruta, JSON.stringify(datos, null, 2), 'utf-8');
  const buffer = fs.readFileSync(ruta);
  await sock.sendMessage(jid, { document: buffer, fileName: nombre, mimetype: 'application/json' });
  fs.unlinkSync(ruta);
}

async function enviarPDF(sock, jid, datos) {
  const buffer = await generarPDFBuffer(datos);
  const nombre = `${(datos.nombreVendedor || 'factura').replace(/[^a-zA-Z0-9]/g, '_')}_${datos.numeroFactura || 'sin_num'}.pdf`.slice(0, 80);
  await sock.sendMessage(jid, { document: buffer, fileName: nombre, mimetype: 'application/pdf' });
}

async function enviarASistema(datos) {
  const res = await fetch(`${BACKEND_URL}/guardar-compartido`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...datos, sucursal: 'WhatsApp', fechaEnvio: new Date().toISOString() }),
  });
  return res.ok;
}

async function enviarALocal(datos) {
  if (!IP_LOCAL_URL) return false;
  const res = await fetch(`${IP_LOCAL_URL}/guardar-compartido`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...datos, sucursal: 'WhatsApp', fechaEnvio: new Date().toISOString() }),
  });
  return res.ok;
}

// ─────────────────────────────────────────────────────────────────
// OPCIÓN 6 — Grabar en la ERP (api.r21system.com)
//
// Replica paso a paso lo que hace la app Flutter:
//   erp_app/lib/screens/factura_proveedor_screen.dart
//     ① _construirPayloadResolverDesdeJson  (L104)  → POST /api/facturas/resolver-json
//     ② _mapearRespuestaResuelta            (L147)
//     ③ guardarFacturaEnBd                  (L349)  → POST /api/facturas/
//   erp_app/lib/screens/factura_proveedor_model.dart  (defaults de fromJson)
//
// Se hace en 2 pasos porque el endpoint "resolver-json" SOLO resuelve los
// códigos (cod_proveedor, cod_empresa, cod_grupo_bien_servicio...), no graba.
// ─────────────────────────────────────────────────────────────────
const ERP_URL = process.env.ERP_URL || 'https://api.r21system.com';

// ① Payload de /api/facturas/resolver-json (mismos nombres de campo que la app)
function construirPayloadResolver(datos) {
  const rawItems = Array.isArray(datos && datos.items) ? datos.items : [];
  const items = rawItems.map((it) => {
    const cant = it.cantidad ?? it.cantidad_compra ?? 1;
    const pUnit = it.precio_unitario ?? it.precio_unitario_compra ?? 0;
    const cantN = Number(cant);
    const pUnitN = Number(pUnit);
    const sub = (it.subtotal !== undefined && it.subtotal !== null)
      ? it.subtotal
      : (isFinite(cantN) && isFinite(pUnitN) ? cantN * pUnitN : 0);
    const barraBruta = it.codigo_barra ?? it.codigo_barras;
    const barra = barraBruta !== undefined && barraBruta !== null ? String(barraBruta).trim() : '';
    return {
      codigo: it.codigo !== undefined && it.codigo !== null ? String(it.codigo) : null,
      descripcion: String(it.descripcion ?? it.desc_compra ?? ''),
      cantidad: cant,
      subtotal: sub,
      precio_compra_real: it.precio_compra_real ?? sub,
      codigo_barras: barra || null,
      codigo_barra: barra || null,
      precio_unitario: pUnit,
    };
  });

  return {
    numeroFactura: String((datos && (datos.numeroFactura ?? datos.nro_factura)) ?? ''),
    fechaEmision: String((datos && (datos.fechaEmision ?? datos.fecha_factura)) ?? ''),
    nombreVendedor: datos && datos.nombreVendedor != null ? String(datos.nombreVendedor) : null,
    rucVendedor: String((datos && datos.rucVendedor) ?? ''),
    rucComprador: datos && datos.rucComprador != null ? String(datos.rucComprador) : null,
    timbrado: String((datos && (datos.timbrado ?? datos.nro_timbrado)) ?? ''),
    totalGeneral: (datos && (datos.totalGeneral ?? datos.total_factura)) ?? 0,
    exenta: (datos && datos.exenta) ?? 0,
    gravada5: (datos && datos.gravada5) ?? 0,
    gravada10: (datos && datos.gravada10) ?? 0,
    sucursal: datos && datos.sucursal != null ? String(datos.sucursal) : null,
    items,
  };
}

// ② Arma el JSON final que va a /api/facturas/ (toJson() + defaults de fromJson)
function construirGuardado(resuelta, payload) {
  const fecha = String(resuelta.fecha_factura ?? payload.fechaEmision ?? '');
  const anioMatch = fecha.match(/(\d{4})/);
  const anho = resuelta.anho ?? (anioMatch ? Number(anioMatch[1]) : new Date().getFullYear());
  const total = resuelta.total_factura ?? payload.totalGeneral ?? 0;
  const monto = resuelta.monto_factura ?? total;

  const resItems = Array.isArray(resuelta.items) ? resuelta.items : [];
  const origItems = Array.isArray(payload.items) ? payload.items : [];
  const num = (v, d) => (v === undefined || v === null ? d : Number(v));

  const detalles = resItems.map((it, i) => {
    const orig = origItems[i] || {};
    const barraBruta = it.codigo_barra ?? it.codigo_barras ?? orig.codigo_barra ?? orig.codigo_barras;
    const barra = barraBruta !== undefined && barraBruta !== null ? String(barraBruta).trim() : '';
    return {
      cod_proveedor: num(resuelta.cod_proveedor, 0),
      cod_tipo_factura: num(resuelta.cod_tipo_factura, 1),
      nro_factura: String(resuelta.nro_factura ?? payload.numeroFactura ?? ''),
      cod_empresa: num(resuelta.cod_empresa, 1),
      anho,
      nro_secuencia: num(it.nro_secuencia, i + 1),
      cod_grupo_bien_servicio: it.cod_grupo_bien_servicio ?? null,
      cod_bien_servicio: it.cod_bien_servicio ?? null,
      desc_compra: String(it.desc_compra ?? it.desc_bien_servicio_bd ?? orig.descripcion ?? ''),
      cantidad_compra: num(it.cantidad_compra ?? orig.cantidad, 0),
      cod_unidad_compra: num(it.cod_unidad_compra, 1),
      precio_unitario_compra: num(it.precio_unitario_compra ?? orig.precio_unitario, 0),
      total_compra_gravada: num(it.total_compra_gravada, 0),
      total_compra_exenta: num(it.total_compra_exenta, 0),
      cod_iva: num(it.cod_iva, 10),
      monto_iva_compra: num(it.monto_iva_compra, 0),
      precion_unit_bonificacion: num(it.precion_unit_bonificacion, 0),
      porc_descuento_detalle: num(it.porc_descuento_detalle, 0),
      precio_compra_real: num(it.precio_compra_real ?? orig.precio_compra_real ?? orig.subtotal, 0),
      cod_interno_proveedor: it.cod_interno_proveedor ?? orig.codigo ?? null,
      codigo_barra: barra || null,
      cod_agencia_stock: num(it.cod_agencia_stock, 1),
      cod_deposito_stock: num(it.cod_deposito_stock, 1),
    };
  });

  const nombreVend = String(resuelta.nombre_vendedor ?? payload.nombreVendedor ?? '');
  const sucursal = String(payload.sucursal ?? '');
  const descFactura = [nombreVend, sucursal].filter((s) => s.trim().length > 0).join(' - ');

  return {
    cod_proveedor: num(resuelta.cod_proveedor, 0),
    cod_tipo_factura: num(resuelta.cod_tipo_factura, 1),
    nro_factura: String(resuelta.nro_factura ?? payload.numeroFactura ?? ''),
    cod_empresa: num(resuelta.cod_empresa, 1),
    anho,
    cod_centro_gasto: null,
    desc_factura: descFactura || null,
    fecha_factura: fecha,
    cod_moneda: 1,
    monto_factura: monto,
    // El modelo de la app manda 0: _mapearRespuestaResuelta no genera
    // total_iva_compra y fromJson cae en su default.
    total_iva_compra: 0,
    monto_descuento: 0,
    total_factura: total,
    cod_agencia_emisora: 1,
    cod_division: 1,
    cod_usuario: 18,
    condicion_venta: 'C',
    comentario_factura: `WhatsApp${sucursal ? ' - ' + sucursal : ''}`,
    nro_deposito: 1,
    tipo_gasto: '1',
    fecha_carga: '',
    anulado: 'N',
    cod_agencia_stock: 1,
    impreso: 'N',
    cod_empleado_responsable: 279,
    hora_carga: '',
    nro_timbrado: String(resuelta.nro_timbrado ?? payload.timbrado ?? ''),
    detalles,
  };
}

// ③ Orquesta: resolver → validar → grabar
async function enviarAErp(datos) {
  const payloadResolver = construirPayloadResolver(datos);

  if (!payloadResolver.numeroFactura || payloadResolver.numeroFactura === 'undefined') {
    return { ok: false, msg: 'No tengo el número de factura, no puedo grabar.' };
  }

  // PASO 1 — resolver códigos
  let r1;
  try {
    r1 = await fetch(`${ERP_URL}/api/facturas/resolver-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadResolver),
    });
  } catch (e) {
    return { ok: false, msg: `No pude conectar con la ERP: ${e.message}` };
  }

  const texto1 = await r1.text();
  let resuelta;
  try {
    resuelta = JSON.parse(texto1);
  } catch {
    return { ok: false, msg: `La ERP respondio algo raro (HTTP ${r1.status}).` };
  }
  if (!r1.ok) {
    const detalle = (resuelta && resuelta.detail) ? JSON.stringify(resuelta.detail) : texto1.slice(0, 300);
    return { ok: false, msg: `La ERP rechazo la factura (HTTP ${r1.status}): ${detalle}` };
  }

  // PASO 2 — misma validacion que guardaFacturaEnBd (L353)
  const codProv = Number((resuelta && resuelta.cod_proveedor) || 0);
  if (codProv <= 0 || (resuelta && resuelta.proveedor_encontrado === false)) {
    return {
      ok: false,
      msg: 'No encontre ese proveedor en la ERP (codigo 0). Fijate el RUC del vendedor y carga el proveedor antes de grabar.',
    };
  }

  // Aviso informativo si algun articulo no esta en la BD de la ERP
  const resItems = Array.isArray(resuelta.items) ? resuelta.items : [];
  const sinResolver = resItems.filter(
    (it) => it.cod_grupo_bien_servicio === null || it.cod_grupo_bien_servicio === undefined
        || it.cod_bien_servicio === null || it.cod_bien_servicio === undefined,
  );

  // PASO 3 — grabar
  const payloadFinal = construirGuardado(resuelta, payloadResolver);
  let r2;
  try {
    r2 = await fetch(`${ERP_URL}/api/facturas/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadFinal),
    });
  } catch (e) {
    return { ok: false, msg: `Fallo al grabar en la ERP: ${e.message}` };
  }

  const texto2 = await r2.text();
  if (!r2.ok && r2.status !== 201) {
    let detalle = texto2.slice(0, 300);
    try {
      const d = JSON.parse(texto2);
      if (d.detail) detalle = JSON.stringify(d.detail);
    } catch {}
    return { ok: false, msg: `La ERP no grabo (HTTP ${r2.status}): ${detalle}` };
  }

  const aviso = sinResolver.length > 0
    ? `\nAviso: ${sinResolver.length} articulo(s) no estan en tu BD de la ERP.`
    : '';
  return {
    ok: true,
    msg: `Grabado en la ERP — Factura ${payloadFinal.nro_factura} | Proveedor ${payloadFinal.cod_proveedor} (${resuelta.nom_proveedor || 'ok'}) | ${payloadFinal.detalles.length} articulo(s) | ${Number(payloadFinal.total_factura).toLocaleString()} Gs${aviso}`,
  };
}

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const SUPABASE_TABLE = 'auth';

async function supabaseGuardar(data) {
  // Supabase primero (si vuelve a funcionar, se usa). Si falla, NO se corta:
  // hay que caer en el backend o el auth nunca se guarda y hay que escanear
  // el QR de nuevo en cada reinicio.
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates',
        },
        body: JSON.stringify({ id: 1, data }),
      });
      if (res.ok) return true;
    } catch (e) {
      console.log('Supabase no disponible, guardo en el backend:', e.message);
    }
  }
  // fallback: guardar en el backend
  try {
    const res = await fetch(`${BACKEND_URL}/auth-guardar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth: data }),
    });
    return res.ok;
  } catch (e) {
    console.log('No se pudo guardar el auth en el backend:', e.message);
    return false;
  }
}

async function supabaseCargar() {
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?id=eq.1&select=data`, {
        headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` },
      });
      if (res.ok) {
        const rows = await res.json();
        if (rows && rows.length > 0 && rows[0].data) return rows[0].data;
      }
    } catch (e) {
      console.log('Supabase no disponible, cargo del backend:', e.message);
    }
  }
  // fallback: cargar del backend
  try {
    const res = await fetch(`${BACKEND_URL}/auth-cargar`);
    const data = await res.json();
    if (data.status === 'ok' && data.auth) return data.auth;
  } catch (e) {
    console.log('No se pudo cargar el auth del backend:', e.message);
  }
  return null;
}

async function cargarAuthRemoto() {
  try {
    const authStr = await supabaseCargar();
    if (!authStr) return false;
    const archivos = JSON.parse(authStr);
    if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });
    for (const [nombre, contenido] of Object.entries(archivos)) {
      fs.writeFileSync(path.join(AUTH_DIR, nombre), Buffer.from(contenido, 'base64'));
    }
    console.log('Auth cargado de Supabase/backend');
    return true;
  } catch (e) {
    console.log('No hay auth remoto:', e.message);
  }
  return false;
}

async function guardarAuthRemoto() {
  try {
    if (!fs.existsSync(AUTH_DIR)) return;
    const archivos = {};
    for (const f of fs.readdirSync(AUTH_DIR)) {
      archivos[f] = fs.readFileSync(path.join(AUTH_DIR, f)).toString('base64');
    }
    const ok = await supabaseGuardar(JSON.stringify(archivos));
    console.log(ok ? 'Auth guardado en Supabase' : 'Error guardando auth');
  } catch (e) {
    console.log('Error guardando auth remoto:', e.message);
  }
}

// ─── Versión de WhatsApp Web ──────────────────────────────────────────────
// Baileys 7.0.0-rc13 mandaba [2,3000,1035194821] y WhatsApp lo rechazaba con
// status 405 "Connection Failure": el socket se caía ANTES de emitir el QR y
// entraba en un loop de reconexión infinito (Baileys issue #2731).
// Por eso se pide la versión en vivo a web.whatsapp.com, y si eso falla se
// usa un fallback conocido bueno.
const WA_VERSION_FALLBACK = [2, 3000, 1044015310];

async function resolverVersionWA() {
  if (process.env.WA_VERSION) {
    const partes = process.env.WA_VERSION.split('.').map(Number);
    if (partes.length === 3 && partes.every((n) => Number.isFinite(n))) {
      console.log(`WA version desde WA_VERSION: [${partes.join(',')}]`);
      return partes;
    }
  }
  try {
    const { version, isLatest } = await fetchLatestWaWebVersion();
    console.log(`WA version en vivo: [${version.join(',')}] (latest: ${isLatest})`);
    return version;
  } catch (e) {
    console.log(`No se pudo pedir la version de WA (${e.message}). Usando fallback [${WA_VERSION_FALLBACK.join(',')}]`);
    return WA_VERSION_FALLBACK;
  }
}

async function obtenerEstadisticas() {
  const res = await fetch(`${BACKEND_URL}/listar/WhatsApp`);
  const { archivos = [] } = await res.json();
  if (archivos.length === 0) return { total: 0, cantidad: 0, facturas: [] };

  const facturas = [];
  for (const nombre of archivos) {
    try {
      const r = await fetch(`${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(nombre)}`);
      const datos = await r.json();
      facturas.push(datos);
    } catch {}
  }

  let totalGeneral = 0;
  let maxMonto = 0;
  let facturaMax = null;
  const porVendedor = {};

  for (const f of facturas) {
    const monto = Number(f.totalGeneral || 0);
    totalGeneral += monto;
    if (monto > maxMonto) { maxMonto = monto; facturaMax = f; }
    const v = f.nombreVendedor || 'Desconocido';
    porVendedor[v] = (porVendedor[v] || 0) + monto;
  }

  return {
    cantidad: facturas.length,
    total: totalGeneral,
    promedio: facturas.length ? Math.round(totalGeneral / facturas.length) : 0,
    maxMonto,
    facturaMax,
    porVendedor,
    facturas,
  };
}

async function verificarAlertasPrecio(items) {
  if (!items || items.length === 0) return [];
  const res = await fetch(`${BACKEND_URL}/listar/WhatsApp`);
  const { archivos = [] } = await res.json();
  if (archivos.length === 0) return [];

  const historial = {};
  for (const nombre of archivos.slice(-20)) {
    try {
      const r = await fetch(`${BACKEND_URL}/descargar/WhatsApp/${encodeURIComponent(nombre)}`);
      const datos = await r.json();
      if (datos.items) for (const it of datos.items) {
        const key = (it.descripcion || '').toLowerCase().trim();
        if (key && it.precio_unitario) historial[key] = Number(it.precio_unitario);
      }
    } catch {}
  }

  const alertas = [];
  for (const it of items) {
    const key = (it.descripcion || '').toLowerCase().trim();
    if (key && historial[key] && historial[key] !== Number(it.precio_unitario)) {
      alertas.push(`${it.descripcion}: antes ${Number(historial[key]).toLocaleString()} Gs, ahora ${Number(it.precio_unitario).toLocaleString()} Gs`);
    }
  }
  return alertas;
}

async function iniciarBot() {
  const savedFacturas = await supabaseCargarFacturas();
  if (savedFacturas) {
    Object.assign(facturasDB, savedFacturas);
    console.log('FacturasDB cargado de Supabase');
  }
  await cargarAuthRemoto();
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  // ── Fix grupos invisibles (sender keys) ────────────────────────────────────
  // La memoria 'sender-key-memory' puede quedar vieja: dice que todos los
  // miembros ya tienen la clave del bot cuando ya no es así (la clave cambió
  // tras reinicios de sesión), y Baileys se saltea el reparto → "0 devices" →
  // el mensaje al grupo lo recibe nadie puede descifrar (invisible).
  // Se limpia SOLO esta memoria al arrancar para forzar el re-reparto en el
  // próximo mensaje al grupo. No toca sesiones, credenciales ni conversaciones.
  try {
    let clavesLimpiadas = 0;
    for await (const gid of state.keys.listIds('sender-key-memory')) {
      await state.keys.set({ 'sender-key-memory': { [gid]: null } });
      clavesLimpiadas++;
    }
    if (clavesLimpiadas) {
      console.log(`🧹 Memoria de sender keys de ${clavesLimpiadas} grupo(s) limpiada → se vuelve a repartir la clave`);
    }
  } catch (e) {
    console.log('No se pudo limpiar sender-key-memory:', e.message);
  }

  const sock = makeWASocket({
    auth: state,
    version: await resolverVersionWA(),
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLink: true,
    // Debug para el diagnóstico de notificaciones: si el bug de Baileys #2553
    // se dispara, aparece "updated pushName" en los logs de Render.
    logger: pino({ level: 'debug' }),
  });

  sockGlobal = sock; // lo usan las rutas /agente/* del servidor HTTP

  console.log('[NOTIF] parche Baileys #2553 activo (presence normalizado)');

  // ── Workaround Baileys #2553 — notificaciones del celular ────────────────
  // En cada 'creds.update' PARCIAL (sin nombre de usuario), Baileys manda un
  // <presence/> sin tipo, que WhatsApp lee como "disponible / en línea".
  // Como eso pasa en cada actualización de claves, la cuenta queda 24/7
  // "en línea" y WhatsApp DEJA DE MANDAR las notificaciones push al celular
  // (los mensajes llegan sin leer, pero sin banner). Por eso el bot, aunque
  // tenga markOnlineOnConnect: false, igual te dejaba en línea.
  // El fix oficial de Baileys todavía no entró, así que acá normalizamos el
  // evento: le pegamos el `me` guardado para que la comparación interna no
  // dispare el presence. Si Baileys lo arregla en una versión futura, este
  // parche queda inocuo (no hace nada).
  const emitOriginal = sock.ev.emit.bind(sock.ev);
  let ultimoAvisoNormalizado = 0;
  sock.ev.emit = (evento, data) => {
    if (evento === 'creds.update' && data && typeof data === 'object') {
      const nombreActual = state.creds && state.creds.me ? state.creds.me.name : undefined;
      const nombreEnUpdate = data.me ? data.me.name : undefined;
      // ── Capa B: el update trae un nombre NUEVO (llegada en sesión recién
      // escaneada o cambio de perfil). Baileys lo compara, ve "distinto" y
      // manda <presence> SIN tipo = "en línea" → WhatsApp corta los push.
      // Pre-asignamos el nombre en state.creds.me para que la comparación
      // interna coincida y NO dispare el presence, y enseguida afirmamos
      // 'unavailable' para dejar la cuenta comprobadamente offline.
      if (typeof nombreEnUpdate === 'string' && nombreEnUpdate !== nombreActual) {
        if (state.creds && state.creds.me) {
          state.creds.me = { ...state.creds.me, ...data.me };
          console.log(`[NOTIF] nombre "${nombreEnUpdate}" recibido → sin <presence> (Baileys #2553)`);
          const resultado = emitOriginal(evento, data);
          sock.sendPresenceUpdate('unavailable').catch(() => {});
          return resultado;
        }
        // Sin me en creds todavía: se deja pasar, pero se afirma offline
        // apenas termina de procesarse (el presence suelto queda neutralizado).
        console.log(`[NOTIF] nombre "${nombreEnUpdate}" en creds frescas → forzando offline (Baileys #2553)`);
        const resultado = emitOriginal(evento, data);
        setTimeout(() => sock.sendPresenceUpdate('unavailable').catch(() => {}), 300);
        return resultado;
      }
      // Updates PARCIALES (sin nombre): se normalizan con el nombre guardado
      // para que la comparación interna no dispare el presence (Baileys #2553).
      if (typeof nombreActual === 'string' && typeof nombreEnUpdate !== 'string') {
        const me = data.me
          ? { ...state.creds.me, ...data.me, name: nombreActual }
          : state.creds.me;
        if (Date.now() - ultimoAvisoNormalizado > 60000) {
          ultimoAvisoNormalizado = Date.now();
          console.log('[NOTIF] creds.update parcial normalizado → no se manda <presence/> (Baileys #2553)');
        }
        return emitOriginal(evento, { ...data, me });
      }
    }
    return emitOriginal(evento, data);
  };

  // Diagnóstico: cada presence pedido (conectado = unavailable) queda en log.
  const presenciaOriginal = sock.sendPresenceUpdate.bind(sock);
  sock.sendPresenceUpdate = async (tipo, jid) => {
    console.log(`[NOTIF] sendPresenceUpdate: ${tipo}`);
    return presenciaOriginal(tipo, jid);
  };

  // ── Capa A: al abrir la conexión, forzar la cuenta a "offline" ────────────
  // Baileys ya intenta su propio 'unavailable' con markOnlineOnConnect:false,
  // pero lo descarta si todavía no hay nombre en creds (guard interno). Acá
  // reintentamos unos segundos hasta que el nombre esté y quede afuera.
  async function forzarOfflineAlConectar(intento = 0) {
    try {
      const conNombre = state.creds && state.creds.me && typeof state.creds.me.name === 'string';
      if (conNombre) {
        await sock.sendPresenceUpdate('unavailable');
        console.log('[NOTIF] cuenta forzada a offline al conectar');
        return;
      }
      if (intento < 15) setTimeout(() => forzarOfflineAlConectar(intento + 1), 2000);
    } catch (e) {
      console.log('[NOTIF] forzar offline falló:', e && e.message);
    }
  }

  // ── Capa C: watchdog cada 10 minutos ──────────────────────────────────────
  // Aunque algún camino desconocido deje la cuenta "en línea", en ≤10 min se
  // vuelve a afirmar 'unavailable' (idempotente e inofensivo: si tu celular
  // está usando WhatsApp, el "available" del teléfono manda igual).
  if (watchdogOffline) clearInterval(watchdogOffline);
  watchdogOffline = setInterval(() => {
    try {
      if (state.creds && state.creds.me && typeof state.creds.me.name === 'string') {
        sock.sendPresenceUpdate('unavailable').catch(() => {});
      }
    } catch {}
  }, 10 * 60 * 1000);

  sock.ev.on('creds.update', saveCreds);

  const origSend = sock.sendMessage.bind(sock);
  sock.sendMessage = (...args) => origSend(...args).then(r => { if (r?.key?.id) sentIds.add(r.key.id); return r; });

  // El cuerpo del manejador vive en una funcion aparte para poder envolverlo
  // en try/catch: antes cualquier error inesperado mataba el handler y el
  // bot dejaba de responder SIN avisar nada por WhatsApp.
  async function manejarMensaje({ messages, type }) {
    const msg = messages[0];
    if (!msg.key || sentIds.has(msg.key.id) || type !== 'notify') return;

    const jid = msg.key.remoteJid;
    // caption/texto se declaran ANTES de usarlos: referenciarlos arriba
    // provoca ReferenceError (TDZ) y el handler moría sin responder nunca.
    const caption = msg.message?.imageMessage?.caption || '';
    const texto = (msg.message?.conversation || msg.message?.extendedTextMessage?.text || caption || '').trim();
    const lower = texto.toLowerCase();
    console.log(`[MSG] JID: ${jid} | De: ${msg.pushName || '?'} | Texto: ${(texto || '').slice(0, 50)}`);
    if (jid.endsWith('@g.us')) {
      try {
        const metadata = await sock.groupMetadata(jid);
        console.log(`[GRUPO] Nombre: ${metadata.subject} | JID: ${jid}`);
      } catch {}
    }

    const activo = usuarios[jid] && usuarios[jid].activo;
    const esperandoUser = usuarios[jid] && usuarios[jid].esperandoUsuario;

    // Inactive: SOLO se activa con "hola bot" (regex exacta).
    // Antes se consultaba a OpenAI con intent ACTIVATE y el modelo podia
    // activar el bot por su cuenta ante cualquier frase ("buenas",
    // "quiero usar el bot", ...). Ahora el unico camino es "hola bot".
    if (!activo && !esperandoUser) {
      if (/^hola bot\b/i.test(lower)) {
        usuarios[jid] = { esperandoUsuario: true };
        await sock.sendMessage(jid, { text: 'Che, decime tu usuario (sucursal) para activar el bot.' });
      }
      return;
    }

    if (esperandoUser) {
      if (/^(chau|gracias|adios?)\s*(bot)?$/.test(lower) || lower === 'terminamos') {
        delete usuarios[jid];
        await sock.sendMessage(jid, { text: 'Bueno, cuando quieras activar decime nomas.' });
        return;
      }
      const encontrada = SUCURSALES_VALIDAS.find(s => s.toLowerCase() === lower);
      if (encontrada) {
        usuarios[jid] = { activo: true, sucursal: encontrada };
        const gpt = await interpretarGPT(texto, { estado: 'esperando_usuario', username: encontrada }, jid);
        // El aviso de activacion es OBLIGATORIO: la respuesta de GPT va
        // aparte, para que nunca pise el mensaje de confirmacion.
        const avisoActivo = `✅ Bot activado — usuario: ${encontrada}. Mandame la foto de la factura.`;
        await sock.sendMessage(jid, { text: gpt?.respuesta ? `${avisoActivo}\n\n${gpt.respuesta}` : avisoActivo });
      } else {
        const gpt = await interpretarGPT(texto, { estado: 'esperando_usuario' }, jid);
        if (gpt?.intent === 'SET_USERNAME' && gpt.username) {
          usuarios[jid] = { activo: true, sucursal: gpt.username };
          // Mismo criterio: el aviso manda, GPT acompaña.
          const avisoActivo = `✅ Bot activado — usuario: ${gpt.username}. Mandame la foto de la factura.`;
          await sock.sendMessage(jid, { text: gpt.respuesta ? `${avisoActivo}\n\n${gpt.respuesta}` : avisoActivo });
        } else {
          await sock.sendMessage(jid, { text: gpt?.respuesta || 'Usuario no existe.' });
        }
      }
      return;
    }

    if (activo && (/^(chau|gracias|adios?)\s*(bot)?$/.test(lower) || lower === 'terminamos')) {
      const gpt = await interpretarGPT(texto, { estado: 'activo' }, jid);
      delete usuarios[jid];
      // Aviso obligatorio tambien al apagarse (lo que diga GPT va aparte).
      const avisoInactivo = '🛑 Bot desactivado. Para prenderlo de nuevo: "hola bot".';
      await sock.sendMessage(jid, { text: gpt?.respuesta ? `${avisoInactivo}\n\n${gpt.respuesta}` : avisoInactivo });
      return;
    }

    // ── Fase 1: modo agente — "agente" prende, "normal" apaga ──
    // En modo agente el texto NO pasa por interpretarGPT: va a la cola y lo
    // responde OpenCode vía relay. Las fotos siguen yendo al flujo de facturas.
    if (activo && !msg.message?.imageMessage && texto) {
      if (!modoAgente[jid] && (lower === 'agente' || lower === 'modo agente')) {
        modoAgente[jid] = true;
        await sock.sendMessage(jid, { text: '🧠 Modo agente ACTIVADO. Ya hablás con tu asistente: preguntas, vencimientos, sistema, el negocio, lo que se te ocurra. Para volver al bot de facturas: "normal".' });
        return;
      }
      if (modoAgente[jid] && (lower === 'normal' || lower === 'bot normal')) {
        modoAgente[jid] = false;
        await sock.sendMessage(jid, { text: '🤖 Modo normal. Volviste al bot de facturas (opciones 1-7).' });
        return;
      }
      if (modoAgente[jid]) {
        colaAgente.push({
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
          jid, texto, ts: Date.now(), estado: 'pendiente', intentos: 0
        });
        guardarCola();
        console.log(`[AGENTE] cola → ${jid.split('@')[0]}: ${texto.slice(0, 60)}`);
        try { await sock.sendMessage(jid, { react: { text: '🧠', key: msg.key } }); } catch {}
        return;
      }
    }

    // Foto en modo agente: un chequeo barato decide si es factura. Si lo es,
    // Opus la extrae y el agente recibe la extracción (+ la foto) para
    // razonar con ella; si no lo es —o falla— va solo la foto, como siempre.
    // En modo normal no cambia nada: la foto se analiza barato y el escaneo
    // completo (Opus) solo corre si pide "escaneá".
    if (activo && modoAgente[jid] && msg.message?.imageMessage) {
      try {
        const buffer = await descargarImagen(msg);
        const idFoto = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        fs.mkdirSync(path.join(__dirname, 'adjuntos'), { recursive: true });
        const archivo = path.join('adjuntos', `${idFoto}.jpg`);
        fs.writeFileSync(path.join(__dirname, archivo), buffer);

        let textoFoto = caption || '📷 Te mando una foto.';
        let extrajo = false;
        if (await esFacturaBarato(buffer)) {
          try {
            await sock.sendMessage(jid, { react: { text: '🔬', key: msg.key } });
            const datos = await procesarFactura(buffer, usuarios[jid]?.sucursal);
            if (datos && !datos.error) {
              textoFoto += `\n\n📊 Extracción automática (Opus 5.5):\n${JSON.stringify(datos, null, 2)}`;
              extrajo = true;
            } else {
              console.log(`[AGENTE] extracción Opus falló: ${datos?.error || 'sin datos'}`);
              textoFoto += `\n\n⚠️ La extracción automática falló: ${datos?.error || 'error desconocido'}. Te mando solo la foto.`;
            }
          } catch (e) {
            console.log(`[AGENTE] extracción Opus error: ${e.message}`);
            textoFoto += `\n\n⚠️ La extracción automática falló: ${e.message}. Te mando solo la foto.`;
          }
        }

        colaAgente.push({
          id: idFoto, jid, texto: textoFoto,
          ts: Date.now(), estado: 'pendiente', intentos: 0, archivo
        });
        guardarCola();
        console.log(`[AGENTE] cola foto → ${jid.split('@')[0]} (${buffer.length} bytes${extrajo ? ' + extracción Opus' : ''})`);
        try { await sock.sendMessage(jid, { react: { text: '🧠', key: msg.key } }); } catch {}
      } catch (e) {
        console.log('[AGENTE] error guardando foto:', e.message);
        await sock.sendMessage(jid, { text: '❌ No pude guardar la foto, probá de nuevo.' });
      }
      return;
    }

    // Re-activate options for any natural request when datos exist but pendiente is off
    if (usuarios[jid] && usuarios[jid].datos && !usuarios[jid].pendiente && texto) {
      const gpt = await interpretarGPT(texto, { estado: 'activo_con_datos', tieneDatos: true }, jid);
      if (gpt && ['SHOW_DETAIL','GET_JSON','GET_PDF','SEND_TO_SYSTEM','SEND_TO_LOCAL','GRABAR_ERP','EDITAR_ITEM'].includes(gpt.intent)) {
        usuarios[jid].pendiente = true;
      }
    }

    if (!activo) return;

    // ── Escaneo bajo demanda ──
    // La foto llegó y se analizó barato; el Opus + facturasDB + opciones
    // solo corre cuando lo pide explícitamente ("escaneá").
    if (texto && /escane/i.test(texto)) {
      const buf = ultimasFotos.get(jid);
      if (!buf) {
        await sock.sendMessage(jid, { text: 'Mandame primero la foto que querés escanear.' });
        return;
      }
      await sock.sendMessage(jid, { text: 'Escaneando, dame un segundo...' });
      try {
        const datos = await procesarFactura(buf, usuarios[jid]?.sucursal);

        if (datos && !datos.error) {
          const dbSuc = (usuarios[jid]?.sucursal || 'General').replace(' ', '_');
          if (!facturasDB[dbSuc]) facturasDB[dbSuc] = {};
          const v = (datos.nombreVendedor || 'Desconocido').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 40);
          const n = (datos.numeroFactura || 'SIN_NUM').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 20);
          const ts = Date.now();
          const fname = `${v}_${n}_${ts}.json`;
          datos._usuario = jid.split('@')[0].replace(/[^0-9]/g, '');
          facturasDB[dbSuc][fname] = datos;
          guardarFacturasDB();
          cacheSuc = dbSuc;
        }

        if (!datos || datos.error) {
          await sock.sendMessage(jid, { text: `Algo salio mal: ${datos?.error || 'no se pudieron extraer datos'}` });
          return;
        }

        usuarios[jid] = { ...usuarios[jid], datos, pendiente: true };
        await sock.sendMessage(jid, { text: formatearResultado(datos) });
      } catch (e) {
        await sock.sendMessage(jid, { text: `Upa, algo salio mal: ${e.message}` });
      }
      return;
    }

    if (msg.message?.imageMessage) {
      await sock.sendMessage(jid, { text: 'Dale, dejame ver...' });

      try {
        const buffer = await descargarImagen(msg);
        // Escaneo bajo demanda: guardamos la foto y solo analizamos barato.
        // El escaneo completo (Opus + sistema) corre si después pide "escaneá".
        ultimasFotos.set(jid, buffer);
        const breve = await analizarFotoBarato(buffer);
        await sock.sendMessage(jid, {
          text: `${breve || 'Foto guardada.'}\n\n💡 Cuando quieras el escaneo completo con búsqueda en el sistema, decime *escaneá*.`,
        });
      } catch (e) {
        await sock.sendMessage(jid, { text: `Upa, algo salio mal: ${e.message}` });
      }
      return;
    }

    // Options: handle both numbers and natural language
    if (usuarios[jid] && usuarios[jid].pendiente && texto) {
      const datos = usuarios[jid].datos;

      // ── Edición de ítems (opción 7) ──
      // Se intercepta ANTES de parseInt: "2 cantidad 5" parseInt lo leería
      // como la opción 2 y mandaría a bajar el JSON por error.
      const mEdicion = parseEdicionTexto(texto);
      if (mEdicion) {
        const resEdicion = editarItem(datos, mEdicion.item, mEdicion.campo, mEdicion.valor);
        await sock.sendMessage(jid, { text: resEdicion.msg });
        return;
      }
      // Si el mensaje huele a una edición pero no se pudo entender, NO lo
      // dejamos caer en parseInt (podría leer "6 cantidad 8 item 1" como la
      // opción 6 y grabar la factura sin editar). Mandamos la ayuda nomás.
      if (/\d/.test(texto) && /\b(cantidad|cant|precio|pu|total)\b/i.test(texto)) {
        await sock.sendMessage(jid, { text: formatearAyudaEdicion(datos) });
        return;
      }
      if (/^\s*(listo|listoo|ok|termine|terminado|volver|menu)\s*$/i.test(texto)) {
        await sock.sendMessage(jid, { text: formatearResultado(datos) });
        return;
      }

      // Solo un 1-7 solito vale como opción directa; el resto tiene que
      // interpretarlo el GPT. Así ningún texto suelto dispara un grabado.
      let opcion = /^\s*[1-7]\s*$/.test(texto) ? parseInt(texto, 10) : null;
      let gptResponse = null;

      if (!/^[1-7]$/.test(texto)) {
        const gpt = await interpretarGPT(texto, { estado: 'opciones', tieneDatos: true }, jid);
        if (gpt && ['SHOW_DETAIL','GET_JSON','GET_PDF','SEND_TO_SYSTEM','SEND_TO_LOCAL','GRABAR_ERP','EDITAR_ITEM'].includes(gpt.intent)) {
          opcion = { SHOW_DETAIL: 1, GET_JSON: 2, GET_PDF: 3, SEND_TO_SYSTEM: 4, SEND_TO_LOCAL: 5, GRABAR_ERP: 6, EDITAR_ITEM: 7 }[gpt.intent];
          gptResponse = gpt.respuesta;
        }
      }

      if (!opcion || opcion < 1 || opcion > 7) return;

      if (!gptResponse) await sock.sendMessage(jid, { text: 'Dame un segundo...' });

      try {
        switch (opcion) {
          case 1:
            await sock.sendMessage(jid, { text: gptResponse || formatearDetalle(datos) });
            break;
          case 2:
            await enviarJSON(sock, jid, datos);
            const jsonStr = JSON.stringify(datos, null, 2);
            const jsonTruncado = jsonStr.length > 4000 ? jsonStr.slice(0, 4000) + '\n...' : jsonStr;
            await sock.sendMessage(jid, { text: gptResponse || `JSON:\n\`\`\`\n${jsonTruncado}\n\`\`\`` });
            break;
          case 3:
            await enviarPDF(sock, jid, datos);
            if (gptResponse) await sock.sendMessage(jid, { text: gptResponse });
            break;
          case 4:
            const ok = await enviarASistema(datos);
            await sock.sendMessage(jid, { text: gptResponse || (ok ? 'Listo, ya quedo guardado en el sistema.' : 'No se pudo guardar, fijate si el sistema esta bien.') });
            delete usuarios[jid].pendiente;
            const alertas4 = await verificarAlertasPrecio(datos.items);
            if (alertas4.length > 0) {
              await sock.sendMessage(jid, { text: 'Ojo, algunos precios cambiaron respecto a facturas anteriores:\n' + alertas4.join('\n') });
            }
            break;
          case 5:
            if (!IP_LOCAL_URL) {
              await sock.sendMessage(jid, { text: 'No hay URL local configurada.' });
            } else {
              const lok = await enviarALocal(datos);
              await sock.sendMessage(jid, { text: gptResponse || (lok ? 'Enviado a carpeta compartida.' : 'No se pudo enviar a la carpeta compartida.') });
            }
            delete usuarios[jid].pendiente;
            const alertas5 = await verificarAlertasPrecio(datos.items);
            if (alertas5.length > 0) {
              await sock.sendMessage(jid, { text: 'Ojo, algunos precios cambiaron respecto a facturas anteriores:\n' + alertas5.join('\n') });
            }
            break;
          case 6: {
            await sock.sendMessage(jid, { text: 'Yendo a la ERP, dame un segundo...' });
            let resErp;
            try {
              resErp = await enviarAErp(datos);
            } catch (e) {
              resErp = { ok: false, msg: `Se rompio algo: ${e.message}` };
            }
            await sock.sendMessage(jid, {
              text: `${resErp.ok ? '✅' : '❌'} ${resErp.msg}\n\n${gptResponse || ''}`.trim(),
            });
            // Si fallo, dejamos la factura pendiente para poder reintentar con "6".
            if (resErp.ok) delete usuarios[jid].pendiente;
            break;
          }
          case 7:
            await sock.sendMessage(jid, { text: formatearAyudaEdicion(datos) });
            usuarios[jid].editando = true;
            break;
        }
      } catch (e) {
        await sock.sendMessage(jid, { text: `Upa, error: ${e.message}` });
      }
      return;
    }

    // Stats / historial queries + fallback for active users
    if (activo && texto) {
      const gpt = await interpretarGPT(texto, { estado: 'activo', puedeConsultarStats: true }, jid);
      if (gpt?.intent === 'GET_LINK') {
        await sock.sendMessage(jid, { text: gpt.respuesta || 'El dashboard está en https://whatsapp-facturas-bot.onrender.com' });
        return;
      }
      if (gpt?.intent === 'STATS') {
        await sock.sendMessage(jid, { text: 'Dame un segundo, voy a buscar...' });
        try {
          const stats = await obtenerEstadisticas();
          if (stats.cantidad === 0) {
            await sock.sendMessage(jid, { text: 'Todavia no hay facturas guardadas en el sistema.' });
          } else {
            const topVendedores = Object.entries(stats.porVendedor)
              .sort((a, b) => b[1] - a[1]).slice(0, 3)
              .map(([v, t]) => `${v}: ${Number(t).toLocaleString()} Gs`).join('\n');
            const msg = `Tenes ${stats.cantidad} facturas guardadas.\nTotal acumulado: ${stats.total.toLocaleString()} Gs\nPromedio por factura: ${stats.promedio.toLocaleString()} Gs\n\nTop vendedores:\n${topVendedores}`;
            await sock.sendMessage(jid, { text: gpt.respuesta || msg });
          }
        } catch (e) {
          await sock.sendMessage(jid, { text: `No pude consultar las estadisticas: ${e.message}` });
        }
        return;
      }

      // Fallback: si GPT respondió algo (CHAT, etc.) y no entró en ningún otro handler
      if (gpt?.respuesta) {
        await sock.sendMessage(jid, { text: gpt.respuesta });
        return;
      }
    }
  }

  // Todo error no controlado avisa por WhatsApp en vez de morir en silencio.
  sock.ev.on('messages.upsert', async (payload) => {
    try {
      await manejarMensaje(payload);
    } catch (err) {
      const detalle = err && err.message ? err.message : String(err);
      console.error('[BOT] ERROR no controlado:', (err && err.stack) || err);
      try {
        const jidError = payload?.messages?.[0]?.key?.remoteJid;
        if (jidError) {
          await sock.sendMessage(jidError, {
            text: `⚠️ Se produjo un error y no pude terminar: ${detalle}`,
          });
        }
      } catch (e2) {
        console.error('[BOT] No se pudo avisar el error:', e2 && e2.message);
      }
    }
  });

  sock.ev.on('connection.update', ({ connection, qr, lastDisconnect }) => {
    if (qr) {
      ultimoQR = qr;
      const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=500x500&data=${encodeURIComponent(qr)}`;
      console.log('🔐 Escaneá el QR en:');
      console.log(`   https://whatsapp-facturas-bot.onrender.com/qr`);
      console.log(`   O directo: ${qrUrl}`);
      console.log('   (También en http://localhost:' + PORT + '/qr si estás en local)');
      estadoConexion = 'conectando';
    }
    if (connection === 'open') {
      console.log('✅ Bot conectado a WhatsApp');
      estadoConexion = 'conectado';
      ultimoQR = null;
      reconnectAttempts = 0;
      guardarAuthRemoto();
      // Capa A: cada reconexión fuerza la cuenta a offline (log en [NOTIF]).
      forzarOfflineAlConectar();
    }
    if (connection === 'close') {
      if (watchdogOffline) { clearInterval(watchdogOffline); watchdogOffline = null; }
      reconnectAttempts++;
      const delay = Math.min(5000 * reconnectAttempts, 120000);
      console.log(`❌ Conexión cerrada, reconectando en ${delay / 1000}s... (intento ${reconnectAttempts})`);
      estadoConexion = 'desconectado';
      setTimeout(iniciarBot, delay);
    }
  });
}

iniciarBot();

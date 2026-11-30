/* ============================================================================
 * fts15-bridge — capa FTS15 para el motor WebGL2 (pasto/campo)
 * ----------------------------------------------------------------------------
 * El motor dibuja el campo con 3 draw calls; esta capa le da el estado del
 * juego en vez de la demo de balón y 22 actores aleatorios.
 *
 * En el juego actual (libFTS15.so nativo, sin WebView) este puente NO se usa:
 * ver web3d/src/adapter_android.java y docs/web3d_motor.md.
 *
 * Modos:
 *   demo     (por defecto)  el motor corre solo, igual que pasto_webgl.html
 *   bridge                  el estado llega por mensajes: {t:'fts',v:1,type:...}
 *
 * Transportes, en orden de preferencia:
 *   1. window.postMessage  (iframe dentro de la app / WebView)
 *   2. BroadcastChannel('fts15')  (misma máquina, pestañas distintas)
 *   3. window.__FTS15__.push(estado)  (en la misma página, sin mensajes)
 *
 * No toca shaders ni geometría: solo mueve S, Q, ACT, BAL y la cámara.
 * ========================================================================== */
"use strict";

const VERSION = 1;
const TICK_WARN_MS = 250;      // si el juego deja de enviar, el pasto vuelve al viento solo

/* ---------------------------------------------------------------- sanitizar */
const num = (v, lo, hi, def) => {
  const n = typeof v === "number" ? v : Number(v);
  if (!isFinite(n)) return def;
  return n < lo ? lo : n > hi ? hi : n;
};

/** Valida y recorta un estado que llega de fuera. Devuelve null si no sirve. */
function saneaEstado(st) {
  if (!st || typeof st !== "object") return null;
  const out = { ball: null, players: [], env: {}, settings: {}, camera: null };
  if (st.ball && typeof st.ball === "object") {
    const b = st.ball;
    out.ball = {
      x: num(b.x, -60, 60, 0), y: num(b.y, -1, 40, 0.11), z: num(b.z, -80, 80, 0),
      vx: num(b.vx, -40, 40, 0), vy: num(b.vy, -40, 40, 0), vz: num(b.vz, -40, 40, 0),
    };
  }
  if (Array.isArray(st.players)) {
    for (const p of st.players) {
      if (!p || typeof p !== "object") continue;
      const id = p.i === undefined ? out.players.length : num(p.i, 0, 21, 0) | 0;
      if (out.players.some((q) => q.i === id)) continue;      // ids repetidos fuera
      out.players.push({
        i: id,
        x: num(p.x, -60, 60, 0), z: num(p.z, -80, 80, 0),
        dir: num(p.dir, -Math.PI * 4, Math.PI * 4, 0),
        spd: num(p.spd, 0, 12, 0),
        team: num(p.team, 0, 1, 0) | 0,
        y: num(p.y, 0, 3, 0),
      });
    }
  }
  if (st.env && typeof st.env === "object") {
    out.env.rain = !!st.env.rain;
    out.env.wind = num(st.env.wind, 0, 1, 0.35);
    out.env.time = num(st.env.time, 0, 1e6, 0);
  }
  if (st.settings && typeof st.settings === "object") {
    const s = st.settings;
    out.settings.N = num(s.N, 5000, 1000000, 150000);
    out.settings.H = num(s.H, 0.05, 0.45, 0.2);
    out.settings.C = num(s.C, 20, 160, 70);
    out.settings.preset = typeof s.preset === "string" ? s.preset : "";
  }
  if (st.camera && typeof st.camera === "object") {
    out.camera = {
      yaw: num(st.camera.yaw, -Math.PI * 8, Math.PI * 8, 0.55),
      pitch: num(st.camera.pitch, 0.08, 1.4, 0.4),
      dist: num(st.camera.dist, 8, 170, 58),
      auto: !!st.camera.auto,
    };
  }
  return out;
}

/** Sobre de mensaje. tipo: intro | state | input | bye */
function sobre(type, payload) {
  return { t: "fts", v: VERSION, type, ...payload };
}

/* -------------------------------------------------------- puente hacia el motor */
/**
 * Conecta la capa con el motor expuesto en `window.__FTS15__`.
 * Devuelve { ok, api } — si el motor no está, ok:false y api queda inerte.
 */
function conectarMotor(win) {
  const e = win.__FTS15__;
  if (!e || !e.S || !e.ACT) return { ok: false, api: null };

  let modoPuente = false;
  let ultimoMs = 0;
  const destinos = new Map();          // i -> {x, z, spd}

  const api = {
    get modo() { return modoPuente ? "bridge" : "demo"; },

    /** Pasa a modo puente: el motor deja de mover actores por su cuenta. */
    activar(on) {
      modoPuente = !!on;
      e.setNpc(!on);                   // false = no simular actores; true = demo
      e.setCamera(`auto`, on ? false : true);
      return api;
    },

    /** Aplica un estado ya saneado. dt en segundos. */
    aplicar(st, dt) {
      if (!st) return api;
      // Si el juego nunca mando 'intro', el primer estado tambien apaga la simulacion
      // interna: si no, los actores de la demo pelean con los del juego.
      if (!modoPuente) api.activar(true);
      ultimoMs = Date.now();

      const S = e.S;
      if (st.settings.N !== undefined) S.N = st.settings.N;
      if (st.settings.H !== undefined) S.H = st.settings.H;
      if (st.settings.C !== undefined) S.C = st.settings.C;
      if (st.env.wind !== undefined) S.W = st.env.wind;
      if (st.env.rain !== undefined) S.rain = st.env.rain;
      if (st.camera) {
        e.setCamera(st.camera.yaw, st.camera.pitch, st.camera.dist);
        S.rot = !!st.camera.auto;
      }

      for (const p of st.players) {
        destinos.set(p.i, { x: p.x, z: p.z, spd: p.spd, dir: p.dir });
        const A = e.ACT;
        if (p.i >= A.n) continue;
        const dx = p.x - A.x[p.i], dz = p.z - A.z[p.i];
        const dist = Math.hypot(dx, dz);
        if (dist > 6) {                                 // salto grande: teletransporte
          A.x[p.i] = p.x; A.z[p.i] = p.z; A.paso[p.i] = 0;
        } else if (dist > 0.01) {
          const k = Math.min(1, dt * 14);               // suavizado corto, sin arrastre
          A.x[p.i] += dx * k; A.z[p.i] += dz * k;
        }
        A.v[p.i] = p.spd;
        if (p.spd > 0.6) {
          A.paso[p.i] += dt * p.spd * 0.60;
          if (A.paso[p.i] > 1) {
            A.paso[p.i] -= 1;
            if (e.S.splash) e.splashPisada(A.x[p.i], A.z[p.i], Math.min(1, p.spd / 7.5));
          }
        }
      }

      if (st.ball) {
        const b = st.ball, B = e.BAL;
        if (b.vy < -4 && B.y > 0.15 && b.y <= 0.12) {    // caída seca = impacto
          if (e.S.splash) e.splashImpacto(b.x, 0.02, b.z, Math.min(1.7, -b.vy / 7.5));
        }
        B.x = b.x; B.y = b.y; B.z = b.z;
        B.vx = b.vx; B.vy = b.vy; B.vz = b.vz;
      }
      return api;
    },

    /** Si el juego se calla, el motor retoma el control visual. */
    vigilar(ahoraMs) {
      if (modoPuente && ahoraMs - ultimoMs > TICK_WARN_MS * 4) api.activar(false);
      return api;
    },

    /** Entrada única para quien inyecta JSON (adaptador Android/WebView, panel de pruebas). */
    recibir(estado) { return api.aplicar(saneaEstado(estado), 1 / 60); },

    /** Eventos sueltos del juego (gol, patada, bote) → partículas. */
    evento(nombre, d) {
      const S = e.S, p = d || {};
      if (!S.splash) return api;
      switch (nombre) {
        case "gol": e.splashImpacto(num(p.x, -60, 60, 0), 0.02, num(p.z, -80, 80, 0), 1.7); break;
        case "patada": e.splashImpacto(num(p.x, -60, 60, 0), 0.02, num(p.z, -80, 80, 0), num(p.fuerza, 0, 2, 0.8)); break;
        case "bote": e.splashPisada(num(p.x, -60, 60, 0), num(p.z, -80, 80, 0), num(p.fuerza, 0, 1, 0.5)); break;
        case "lluvia": e.splashLluvia(num(p.x, -60, 60, 0), num(p.z, -80, 80, 0)); break;
        default: break;
      }
      return api;
    },
  };
  return { ok: true, api };
}

/* ------------------------------------------------------------------ arranque */
function arrancar(win) {
  const doc = win.document;
  const qs = (k) => new URLSearchParams(win.location.search).get(k);
  const sinHud = qs("hud") === "0";
  if (sinHud) {
    for (const id of ["hud", "panel"]) {
      const el = doc.getElementById(id);
      if (el) el.style.display = "none";
    }
  }

  const motor = conectarMotor(win);
  if (!motor.ok) return { ok: false, motivo: "motor no encontrado (falta window.__FTS15__)" };

  const { api } = motor;
  let ultimoTick = performance.now();
  let frames = 0, fps = 0, t0 = performance.now();

  const recibir = (data) => {
    if (!data || data.t !== "fts") return;
    if (data.v !== VERSION) { console.warn("[fts] version distinta:", data.v, "esperada", VERSION); }
    switch (data.type) {
      case "state": {
        const st = saneaEstado(data.state);
        if (st) api.aplicar(st, 1 / 60);
        break;
      }
      case "evento": api.evento(data.nombre, data.datos); break;
      case "intro": api.activar(true); break;
      case "bye": api.activar(false); break;
      default: break;
    }
  };

  /* 1. postMessage (iframe / WebView con JS habilitado) */
  win.addEventListener("message", (ev) => {
    const d = ev.data;
    if (typeof d === "string") { try { return recibir(JSON.parse(d)); } catch { return; } }
    recibir(d);
  });

  /* 2. BroadcastChannel (misma máquina, otra pestaña o el panel de pruebas) */
  let canal = null;
  try {
    if (typeof win.BroadcastChannel === "function") {
      canal = new win.BroadcastChannel("fts15");
      canal.onmessage = (ev) => recibir(ev.data);
    }
  } catch (e) { canal = null; }

  /* 3. empujón directo desde la misma página */
  win.__FTS15_PUSH__ = (estado) => recibir(sobre("state", { state: estado }));

  /* latido: FPS del motor y vigilancia del tick */
  const latir = () => {
    frames++;
    const now = performance.now();
    if (now - t0 >= 500) { fps = Math.round(1000 * frames / (now - t0)); frames = 0; t0 = now; }
    api.vigilar(now);
    ultimoTick = now;
    win.requestAnimationFrame(latir);
  };
  win.requestAnimationFrame(latir);

  /* anuncio hacia arriba, para que el juego sepa a quién hablarle */
  try {
    if (win.parent && win.parent !== win) {
      win.parent.postMessage(sobre("intro", { listo: true, fps: 0, motor: "webgl2", version: VERSION }), "*");
    }
    if (canal) canal.postMessage(sobre("intro", { listo: true, version: VERSION }));
  } catch (e) { /* sin padre accesible: seguimos en modo demo */ }

  return {
    ok: true,
    api,
    recibir,
    estado: () => ({ modo: api.modo, fps, version: VERSION }),
  };
}

/* Exporta para node (pruebas) y arranca solo en navegador. */
if (typeof module !== "undefined" && module.exports) {
  module.exports = { VERSION, saneaEstado, sobre, conectarMotor, arrancar, TICK_WARN_MS };
}
if (typeof window !== "undefined" && typeof window.__FTS15__ !== "undefined") {
  window.FTS15 = arrancar(window);
}

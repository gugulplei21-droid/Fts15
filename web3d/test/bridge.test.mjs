/* Pruebas del puente FTS15 sin navegador: se ejecuta con `node --test web3d/test/`
 * No sustituyen a probar en el móvil; validan contratos (saneado, modos, colores,
 * partículas) y que el bundle generado sea consistente.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const aquí = path.dirname(fileURLToPath(import.meta.url));
const raíz = path.resolve(aquí, "..");
const require = createRequire(import.meta.url);
const { saneaEstado, VERSION, sobre } = require(path.join(raíz, "src/bridge.js"))

/* ---------- motor simulado: imita exactamente la API de window.__FTS15__ ---------- */
function motorFalso() {
  const llamadas = { splashPisada: 0, splashImpacto: 0, splashLluvia: 0, setCamera: 0, setNpc: [] };
  const e = {
    S: { N: 150000, H: 0.2, C: 70, W: 0.35, rain: true, rot: true, splash: true, R: 3, I: 1, auto: true },
    Q: { key: "equil", res: 0.85, resBase: 0.85, rainN: 3000, pN: 24000, warm: 1.2 },
    ACT: {
      n: 22,
      x: new Float32Array(22), z: new Float32Array(22), ax: new Float32Array(22),
      az: new Float32Array(22), paso: new Float32Array(22), v: new Float32Array(22),
    },
    BAL: { x: 0, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0, prox: 1.4 },
    sim: true,
    setNpc(on) { e.sim = !!on; llamadas.setNpc.push(!!on); },
    setCamera(y, p, d) {
      llamadas.setCamera++;
      if (typeof d === "number") e.cam = { y, p, d };
    },
    splashImpacto() { llamadas.splashImpacto++; },
    splashPisada() { llamadas.splashPisada++; },
    splashLluvia() { llamadas.splashLluvia++; },
  };
  return { e, llamadas };
}

/* ---------- cargar el puente con un window falso ---------- */
function cargarPuente(motor) {
  const ruta = path.join(raíz, "src/bridge.js");
  const fuente = fs.readFileSync(ruta, "utf8");
  const ventana = {
    __FTS15__: motor,
    postMessage() {},
    parent: null,
    location: { search: "" },
    document: { getElementById: () => null },
    addEventListener() {},
    requestAnimationFrame() {},
    performance: { now: () => 0 },
  };
  // eslint-disable-next-line no-new-func
  const fábrica = new Function("window", "module", "performance", fuente);
  const módulo = { exports: {} };
  fábrica(ventana, módulo, { now: () => 0 });
  return { módulo: módulo.exports, ventana };
}

/* ------------------------------------------------------------- pruebas ----- */

test("saneaEstado rechaza basura y no lanza", () => {
  for (const malo of [null, undefined, 0, "", "x", [], { players: "x" }]) {
    const st = saneaEstado(malo);
    assert.ok(st === null || typeof st === "object");
  }
});

test("saneaEstado recorta números fuera de rango y acepta NaN", () => {
  const st = saneaEstado({
    ball: { x: 1e9, y: NaN, z: -1e9, vx: "3", vy: 0, vz: 0 },
    players: [
      { i: 0, x: 999, z: -999, spd: 1e6, dir: 0, team: 1 },
      { i: 0, x: 1, z: 1 },                       // id repetido: se descarta
      { i: 5, x: 0, z: 0, spd: 3, team: 9 },      // team fuera de rango
      { i: "no", x: 0, z: 0 },                    // id no numérico
    ],
    env: { rain: "sí", wind: -5 },
    settings: { N: 9e9, H: -1, C: 500 },
    camera: { yaw: 0, pitch: 99, dist: 1 },
  });
  assert.equal(st.ball.x, 60);
  assert.equal(st.ball.z, -80);
  assert.equal(st.ball.y, 0.11);                  // NaN → valor por defecto
  assert.equal(st.players.length, 2);
  assert.equal(st.players[0].x, 60);
  assert.equal(st.players[0].spd, 12);
  assert.equal(st.players[1].team, 1);
  assert.equal(st.env.rain, true);
  assert.equal(st.env.wind, 0);
  assert.equal(st.settings.N, 1000000);
  assert.equal(st.settings.H, 0.05);
  assert.equal(st.settings.C, 160);
  assert.equal(st.camera.pitch, 1.4);
  assert.equal(st.camera.dist, 8);
});

test("aplicar() mueve actores, suaviza y dispara pisadas", () => {
  const { e, llamadas } = motorFalso();
  const { módulo } = cargarPuente(e);
  const api = módulo.conectarMotor({ __FTS15__: e }).api;

  const estado = saneaEstado({
    players: [{ i: 3, x: 2, z: 0, spd: 6, dir: 0, team: 0, y: 0 }],   // 2 m: se suaviza
    settings: { N: 250000 },
    env: { wind: 0.8 },
  });
  for (let k = 0; k < 30; k++) api.aplicar(estado, 1 / 60);   // medio segundo corriendo

  assert.equal(e.S.N, 250000, "el ajuste de pasto llega al motor");
  assert.equal(e.S.W, 0.8, "el viento llega al motor");
  assert.equal(e.sim, false, "el motor deja de simular actores");
  assert.ok(e.ACT.x[3] > 0 && e.ACT.x[3] < 2, "el actor se acerca, no salta");
  assert.ok(llamadas.splashPisada >= 1, "la pisada generó partículas");
  assert.equal(api.modo, "bridge");
});

test("salto grande = teletransporte sin partículas de pisada acumuladas", () => {
  const { e, llamadas } = motorFalso();
  const { módulo } = cargarPuente(e);
  const api = módulo.conectarMotor({ __FTS15__: e }).api;

  api.aplicar(saneaEstado({ players: [{ i: 0, x: 40, z: 40, spd: 8 }] }), 1 / 60);
  assert.equal(e.ACT.x[0], 40);
  assert.equal(e.ACT.z[0], 40);
  assert.equal(llamadas.splashPisada, 0, "teletransporte no ensucia con pisadas");
});

test("caída del balón genera impacto; el estado del balón se copia", () => {
  const { e, llamadas } = motorFalso();
  const { módulo } = cargarPuente(e);
  const api = módulo.conectarMotor({ __FTS15__: e }).api;

  e.BAL.y = 0.6;                                  // venía alto
  api.aplicar(saneaEstado({ ball: { x: 2, y: 0.11, z: -3, vy: -7, vx: 1, vz: 0 } }), 1 / 60);
  assert.equal(llamadas.splashImpacto, 1);
  assert.equal(e.BAL.x, 2);
  assert.equal(e.BAL.vy, -7);
});

test("evento() respeta el interruptor de partículas", () => {
  const { e, llamadas } = motorFalso();
  const { módulo } = cargarPuente(e);
  const api = módulo.conectarMotor({ __FTS15__: e }).api;

  api.evento("gol", { x: 0, z: 0 });
  api.evento("patada", { x: 1, z: 1, fuerza: 1.2 });
  api.evento("bote", { x: 0, z: 0, fuerza: 0.5 });
  api.evento("lluvia", { x: 0, z: 0 });
  api.evento("desconocido", {});
  assert.equal(llamadas.splashImpacto, 2);
  assert.equal(llamadas.splashPisada, 1);
  assert.equal(llamadas.splashLluvia, 1);

  e.S.splash = false;
  api.evento("gol", { x: 0, z: 0 });
  assert.equal(llamadas.splashImpacto, 2, "con partículas apagadas no se generan");
});

test("vigilar() devuelve el control al motor si el juego se calla", () => {
  const { e } = motorFalso();
  const { módulo } = cargarPuente(e);
  const api = módulo.conectarMotor({ __FTS15__: e }).api;

  api.aplicar(saneaEstado({ players: [{ i: 1, x: 1, z: 1, spd: 1 }] }), 1 / 60);
  assert.equal(e.sim, false);
  api.vigilar(Date.now() + módulo.TICK_WARN_MS * 10);
  assert.equal(e.sim, true, "sin tick del juego, la demo vuelve a moverse");
  assert.equal(api.modo, "demo");
});

test("conectarMotor falla limpio si el motor no está", () => {
  const { módulo } = cargarPuente(undefined);
  assert.equal(módulo.conectarMotor({}).ok, false);
});

test("sobre() usa el protocolo esperado", () => {
  const m = sobre("state", { state: { a: 1 } });
  assert.deepEqual(m, { t: "fts", v: VERSION, type: "state", state: { a: 1 } });
});

/* --------------------------- consistencia del bundle ----------------------- */
test("el bundle compilado está al día y no arrastra la inyección de Cloudflare", () => {
  const html = fs.readFileSync(path.join(raíz, "dist/fts15_webgl.html"), "utf8");
  assert.ok(html.includes("window.__FTS15__"), "expone la API del motor");
  assert.ok(html.includes("arrancar(window)"), "arranca el puente");
  assert.ok(!html.includes("__CUERPO__"), "sin marcadores de plantilla");
  assert.ok(!/_cf_chl|challenge-platform/.test(html), "sin Cloudflare");
  assert.ok(html.length > 30000, "el motor va dentro, no es un HTML vacío");
});

test("los 8 shaders están presentes en el bundle (el pasto no puede romperse)", () => {
  const html = fs.readFileSync(path.join(raíz, "dist/fts15_webgl.html"), "utf8");
  for (const nombre of ["GV", "GF", "PV", "PF", "RV", "RF", "SPV", "SPF"]) {
    assert.ok(html.includes(`const ${nombre}=\`#version 300 es`), `falta el shader ${nombre}`);
  }
  assert.equal((html.match(/#version 300 es/g) || []).length, 8, "exactamente 8 programas GLSL");
});

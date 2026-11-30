#!/usr/bin/env python3
"""Compila los modulos de web3d/ en un solo HTML autocontenido (sin red).

Uso:
    python3 web3d/build.py            # genera web3d/dist/fts15_webgl.html
    python3 web3d/build.py --check    # solo verifica que dist este al dia

Por que un solo archivo: un WebView/WebView2 carga file:// sin CORS y sin
necesidad de servidor, y el HTML se puede meter tal cual en assets/ del APK.
"""

import hashlib
import pathlib
import re
import sys

RAIZ = pathlib.Path(__file__).resolve().parent
SRC = RAIZ / "src"
DIST = RAIZ / "dist" / "fts15_webgl.html"

# Los 8 shaders deben llegar al bundle byte por byte.
SHADERS = ["GV", "GF", "PV", "PF", "RV", "RF", "SPV", "SPF"]


def leer(nombre):
    return (SRC / nombre).read_text(encoding="utf-8")


def quitar_exports(js):
    return re.sub(r"^export\s+", "", js, flags=re.M)


def compilar():
    engine = leer("engine.js")
    shaders = leer("shaders.js")
    bridge = leer("bridge.js")

    if "window.__FTS15__" not in engine:
        sys.exit("ERROR: engine.js no expone window.__FTS15__ (¿se perdio el parche de la API?)")

    # 1. Los shaders deben estar tambien dentro de engine.js: si no, alguien edito
    #    solo uno de los dos sitios y el bundle mentiria.
    for nombre in SHADERS:
        m = re.search(r"export const %s = `(.*?)`;" % nombre, shaders, re.S)
        if not m:
            sys.exit("ERROR: falta el shader %s en shaders.js" % nombre)
        literal = "const %s=`%s`;" % (nombre, m.group(1))
        if literal not in engine:
            sys.exit("ERROR: el shader %s de shaders.js no coincide con engine.js" % nombre)

    cuerpo = "\n".join([
        "/* ===== engine.js (motor WebGL2: campo, pasto, lluvia, agua) ===== */",
        engine.strip(),
        "",
        "/* ===== bridge.js (capa FTS15: estado del juego) ===== */",
        quitar_exports(bridge).strip(),
        "",
    ])

    return plantilla(cuerpo)


def plantilla(cuerpo):
    return ("""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>FTS15 · Motor WebGL2 (campo y pasto)</title>
<style>
  html,body{margin:0;height:100%;background:#0b0f14;overflow:hidden;font:13px/1.45 system-ui,Segoe UI,Roboto,sans-serif;color:#e8f0e8}
  #gl{position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none}
  #hud{position:fixed;left:10px;top:10px;background:rgba(8,12,10,.72);border:1px solid #2c4030;border-radius:10px;padding:10px 12px;backdrop-filter:blur(6px);max-width:300px}
  #hud h1{margin:0 0 6px;font-size:14px;letter-spacing:.4px;color:#9fe08a}
  #hud .row{display:flex;justify-content:space-between;gap:14px}
  #hud b{color:#fff;font-variant-numeric:tabular-nums}
  #panel{position:fixed;right:10px;top:10px;background:rgba(8,12,10,.72);border:1px solid #2c4030;border-radius:10px;padding:10px 12px;backdrop-filter:blur(6px);width:250px}
  #panel label{display:block;margin:8px 0 2px;color:#b9d4ad;font-size:12px}
  #panel input[type=range]{width:100%}
  #panel .chk{display:flex;align-items:center;gap:8px;margin-top:8px}
  #err{position:fixed;inset:0;display:none;place-items:center;background:#120b0b;color:#ffb4b4;font-size:16px;text-align:center;padding:30px}
  .tag{display:inline-block;background:#1d2a1c;border:1px solid #35502f;border-radius:6px;padding:1px 7px;margin-left:6px;font-size:11px;color:#bfe6a8}
  #panel .presets{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
  #panel .presets button{flex:1 1 30%;background:#16241a;border:1px solid #33512f;color:#cfe6bf;border-radius:7px;padding:6px 2px;font-size:11.5px;cursor:pointer}
  #panel .presets button.on{background:#2c5a2a;border-color:#7fc96a;color:#fff;font-weight:600}
  #panel .presets button:active{transform:scale(.96)}
  #hud b.ok{color:#8ef07a} #hud b.warn{color:#ffd479} #hud b.bad{color:#ff9a8a}
  #panel .hint{margin-top:9px;color:#8fae86;font-size:11px;border-top:1px solid #2c4030;padding-top:7px}
</style>
</head>
<body>
<canvas id="gl"></canvas>
<div id="hud">
  <h1>MOTOR HTML / WebGL2 <span class="tag">pasto instanciado</span></h1>
  <div class="row"><span>Ramilletes</span><b id="hClumps">–</b></div>
  <div class="row"><span>Briznas (×6)</span><b id="hBlades">–</b></div>
  <div class="row"><span>Triángulos</span><b id="hTris">–</b></div>
  <div class="row"><span>Partículas de agua</span><b id="hPart">0</b></div>
  <div class="row"><span>Dibujados (draw calls)</span><b id="hCalls">3</b></div>
  <div class="row"><span>FPS</span><b id="hFps">–</b></div>
  <div class="row"><span>Cuadro</span><b id="hMs">–</b></div>
  <div class="row"><span>Resolución</span><b id="hRes">–</b></div>
  <div class="row"><span>Gobernador</span><b id="hGov">midiendo…</b></div>
  <div class="row"><span>Cámara</span><b id="hCam">arrastra / pellizca</b></div>
</div>
<div id="panel">
  <label>Preset de calidad</label>
  <div class="presets" id="presets"></div>
  <label>Ramilletes instanciados: <b id="vN">–</b></label>
  <input id="sN" type="range" min="5000" max="1000000" step="5000" value="150000">
  <label>Altura de brizna: <b id="vH">0.20 m</b></label>
  <input id="sH" type="range" min="0.05" max="0.45" step="0.01" value="0.20">
  <label>Viento: <b id="vW">0.35</b></label>
  <input id="sW" type="range" min="0" max="1" step="0.05" value="0.35">
  <label>Anillos de densidad: <b id="vR">3</b></label>
  <input id="sR" type="range" min="0" max="6" step="1" value="3">
  <label>Distancia de corte (m): <b id="vC">70</b></label>
  <input id="sC" type="range" min="20" max="160" step="5" value="70">
  <label>Intensidad del agua: <b id="vI">1.00</b></label>
  <input id="sI" type="range" min="0.25" max="3" step="0.05" value="1">
  <div class="chk"><input id="cRain" type="checkbox" checked><label for="cRain" style="margin:0">Lluvia</label></div>
  <div class="chk"><input id="cSplash" type="checkbox" checked><label for="cSplash" style="margin:0">Partículas de agua (impacto + pisadas)</label></div>
  <div class="chk"><input id="cRot" type="checkbox" checked><label for="cRot" style="margin:0">Giro automático de cámara</label></div>
  <div class="chk"><input id="cAuto" type="checkbox" checked><label for="cAuto" style="margin:0">Calidad automática (60 FPS)</label></div>
  <button id="btnFull" style="margin-top:9px;width:100%;background:#16241a;border:1px solid #33512f;color:#cfe6bf;border-radius:7px;padding:7px;font-size:12px;cursor:pointer">Pantalla completa</button>
  <div class="hint">Tres llamadas de dibujo para todo el pasto: la GPU replica cada ramillete. Si el móvil baja de 52 FPS, el gobernador recorta resolución y después pasto.</div>
</div>
<div id="err"></div>
<script>
__CUERPO__
</script>
</body>
</html>
""".replace("__CUERPO__", cuerpo))


def main():
    html = compilar()
    huella = hashlib.sha256(html.encode("utf-8")).hexdigest()

    if "--check" in sys.argv:
        if not DIST.exists():
            sys.exit("ERROR: falta %s (ejecuta python3 web3d/build.py)" % DIST.name)
        actual = DIST.read_text(encoding="utf-8")
        if actual != html:
            sys.exit("ERROR: dist desactualizado respecto a src/ (recompila)")
        print("dist al dia:", huella[:16], "·", len(html.encode("utf-8")), "bytes")
        return 0

    DIST.parent.mkdir(parents=True, exist_ok=True)
    DIST.write_text(html, encoding="utf-8")
    print("generado: %s" % DIST.relative_to(RAIZ.parent))
    print("  bytes:  %d" % len(html.encode("utf-8")))
    print("  sha256: %s" % huella)
    return 0


if __name__ == "__main__":
    sys.exit(main())

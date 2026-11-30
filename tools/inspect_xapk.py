#!/usr/bin/env python3
"""Analiza un .xapk (zip de APKs) sin apktool.

Uso:
    python3 tools/inspect_xapk.py FTS15.xapk

Reporta:
  1. Contenido del xapk: APKs, OBB, manifest.json.
  2. Por cada APK: ABIs y librerias nativas.
  3. Por cada libFTS15.so: sha256, arquitectura y si coincide con el APK base
     ya verificado (para saber si el mod cambia el binario).
  4. Prologos de los simbolos que usan los hooks y banderas GFXRENDER.
  5. Otras librerias .so (posibles mods ajenos: dobbys, frida, shadowhook...).
  6. Estado del smali de MainActivity (dentro del dex no se puede; se avisa).

Reutiliza la lectura ELF de tools/inspect_apk.py.
"""

import hashlib
import importlib.util
import io
import json
import os
import re
import sys
import zipfile

AQUI = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("inspect_apk", os.path.join(AQUI, "inspect_apk.py"))
IA = importlib.util.module_from_spec(spec)
spec.loader.exec_module(IA)

# Hashes del APK base ya verificados (Release apk). Si el mod cambia el binario,
# estos no coinciden y hay que volver a validar prologos y banderas.
BASE = {
    "armeabi-v7a": "5cba7b90d8815f25f54c18774e77ae19f12e5e695de2b8c8035118b6ea72e19b",
    "x86": "a052f1b78c1f98de2489b060c24e8594726eef4ec6e8cfb49defe21fbb0b2a38",
}

# Librerias de mods conocidos: si aparecen, el xapk ya trae un hook puesto.
MODS = re.compile(r"dobby|shadowhook|substrate|frida|xhook|whale|bhook|menuhook|equiposk23|sandhook|inlinehook", re.I)


def hdr(t):
    print("\n== %s ==" % t)


def abrir_zip(data):
    try:
        return zipfile.ZipFile(io.BytesIO(data))
    except Exception as exc:                       # noqa: BLE001
        print("  ERROR: no es un zip valido: %s" % exc)
        return None


def listar_xapk(ruta):
    size = os.path.getsize(ruta)
    hdr("XAPK")
    print("  archivo: %s" % os.path.basename(ruta))
    print("  tamano:  %d bytes (%.1f MiB)" % (size, size / 1048576.0))
    with open(ruta, "rb") as f:
        cabecera = f.read(4)
    print("  firma:   %s" % cabecera.hex())
    with open(ruta, "rb") as f:
        h = hashlib.sha256()
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    print("  sha256:  %s" % h.hexdigest())
    if cabecera[:2] != b"PK":
        print("  ERROR: no empieza con PK; puede ser HTML de la pagina de Drive")
        return None

    z = zipfile.ZipFile(ruta)
    nombres = z.namelist()
    apks = [n for n in nombres if n.lower().endswith(".apk")]
    obb = [n for n in nombres if n.lower().endswith(".obb")]
    man = [n for n in nombres if n.lower().endswith("manifest.json")]
    hdr("Contenido del xapk")
    print("  entradas: %d | APKs: %d | OBB: %d | manifest.json: %d" % (len(nombres), len(apks), len(obb), len(man)))
    for n in apks:
        print("    %9.1f MiB  %s" % (z.getinfo(n).file_size / 1048576.0, n))
    for n in obb:
        print("    %9.1f MiB  %s (obb)" % (z.getinfo(n).file_size / 1048576.0, n))
    IA.summary("xapk: %d entradas, %d APKs, %d OBB", len(nombres), len(apks), len(obb))

    if man:
        try:
            m = json.loads(z.read(man[0]).decode("utf-8", "replace"))
            hdr("manifest.json del xapk")
            for k in ("package_name", "name", "version_name", "version_code", "min_sdk_version",
                      "target_sdk_version", "total_size", "split_apks"):
                if k in m:
                    print("  %-18s %s" % (k, json.dumps(m[k])[:160]))
            for k in ("package_name", "version_name", "version_code"):
                if k in m:
                    IA.summary("xapk %s = %s", k, m[k])
        except Exception as exc:                   # noqa: BLE001
            print("  manifest.json ilegible: %s" % exc)
    return z, apks


def analizar_apk(z, nombre):
    data = z.read(nombre)
    hdr("APK: %s (%.1f MiB)" % (nombre, len(data) / 1048576.0))
    zh = abrir_zip(data)
    if zh is None:
        return
    nombres = zh.namelist()
    libs = sorted(n for n in nombres if n.startswith("lib/") and n.endswith(".so"))
    abis = {}
    for n in libs:
        abis.setdefault(n.split("/")[1], []).append(n)
    print("  entradas: %d | .so: %d | ABIs: %s" % (len(nombres), len(libs), ", ".join(sorted(abis)) or "ninguna"))

    otros = []
    for n in libs:
        datos = zh.read(n)
        sha = hashlib.sha256(datos).hexdigest()
        abi = n.split("/")[1]
        base = os.path.basename(n)
        if base == "libFTS15.so":
            igual = BASE.get(abi)
            estado = "IDENTICO al APK base" if igual == sha else ("DISTINTO del base" if igual else "sin referencia")
            print("\n  %s" % n)
            print("    sha256: %s (%d bytes) -> %s" % (sha, len(datos), estado))
            IA.summary("%s %s sha256 %s (%s)", nombre, n, sha[:16], estado)
            try:
                e = IA.Elf(datos)
            except Exception as exc:               # noqa: BLE001
                print("    ELF ilegible: %s" % exc)
                continue
            print("    maquina: %s flags=%#010x" % (IA.MACHINES.get(e.machine, e.machine), e.flags))
            IA.report_symbols(e, n)
            IA.graph_graphics(e, n)
        else:
            otros.append((n, sha, len(datos)))
    if otros:
        hdr("Otras librerias nativas (posibles mods)")
        for n, sha, ln in otros:
            marca = " <-- MOD conocido" if MODS.search(n) else ""
            print("  %-46s %9.1f KiB  %s%s" % (n, ln / 1024.0, sha[:16], marca))
            if MODS.search(n):
                IA.summary("mod ajeno detectado: %s (%s)", n, sha[:16])

    # smali/dex
    dex = [n for n in nombres if n.endswith(".dex")]
    assets_html = [n for n in nombres if n.startswith("assets/") and n.endswith((".html", ".js"))]
    print("\n  dex: %d | html/js en assets: %d" % (len(dex), len(assets_html)))
    if assets_html:
        for n in assets_html[:20]:
            print("    %s" % n)
        IA.summary("%s: %d html/js en assets (¿ya trae WebView?)", nombre, len(assets_html))


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    ruta = sys.argv[1]
    res = listar_xapk(ruta)
    if not res:
        return 1
    z, apks = res
    if not apks:
        print("  no hay APKs dentro")
        return 1
    for a in apks:
        analizar_apk(z, a)

    hdr("RESUMEN")
    for linea in IA.SUMMARY:
        print("  " + linea)
    print("\nFIN DEL INFORME XAPK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

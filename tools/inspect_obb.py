#!/usr/bin/env python3
"""Inventaria un .obb (zip de recursos) de FTS15.

Uso:
    python3 tools/inspect_obb.py main.59.com.firsttouchgames.fts15.obb [--top 40]

Interesa saber, para el motor WebGL:
  * cuánto ocupa cada familia de recursos (texturas, modelos, audio, vídeo...),
  * si hay shaders precompilados (.glsl/.frag/.vert/.spv),
  * si hay escenas/estadios y qué nombres tienen (para la cámara y el pasto),
  * si el .obb está "parcheado" (assets recientes/tamaños raros).

No necesita apktool ni red: es un zip y se lee con zipfile.
"""

import collections
import os
import re
import sys
import zipfile

EXT_FAMILIA = {
    ".png": "textura", ".jpg": "textura", ".jpeg": "textura", ".webp": "textura",
    ".ktx": "textura comprimida", ".pkm": "textura comprimida", ".astc": "textura comprimida",
    ".dds": "textura comprimida", ".pvr": "textura comprimida",
    ".ogg": "audio", ".mp3": "audio", ".wav": "audio", ".fsb": "audio",
    ".mp4": "video", ".bk2": "video", ".bik": "video",
    ".glsl": "shader", ".frag": "shader", ".vert": "shader", ".spv": "shader",
    ".json": "datos", ".xml": "datos", ".csv": "datos", ".bin": "datos", ".dat": "datos",
    ".txt": "datos", ".ini": "datos", ".cfg": "datos",
    ".model": "modelo", ".mesh": "modelo", ".obj": "modelo", ".xgs": "modelo",
}

INTERES = re.compile(r"pitch|grass|stadium|field|campo|cesped|césped|kit|player|ball|"
                     r"texture|shader|scene|light|sky|weather", re.I)


def hdr(t):
    print("\n== %s ==" % t)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    ruta = sys.argv[1]
    top = 40
    if "--top" in sys.argv:
        top = int(sys.argv[sys.argv.index("--top") + 1])

    total = os.path.getsize(ruta)
    hdr("OBB")
    print("  archivo: %s" % os.path.basename(ruta))
    print("  tamano:  %d bytes (%.1f MiB)" % (total, total / 1048576.0))

    try:
        z = zipfile.ZipFile(ruta)
    except Exception as exc:                        # noqa: BLE001
        print("  ERROR: no es un zip legible: %s" % exc)
        return 1

    infos = z.infolist()
    archivos = [i for i in infos if not i.is_dir()]
    comp = sum(i.compress_size for i in archivos)
    plano = sum(i.file_size for i in archivos)
    print("  entradas: %d (%d archivos, %d carpetas)" % (len(infos), len(archivos),
                                                         len(infos) - len(archivos)))
    print("  comprimido: %.1f MiB | descomprimido: %.1f MiB (%.1f%%)"
          % (comp / 1048576.0, plano / 1048576.0,
             (100.0 * comp / plano) if plano else 0))
    print("  comentario: %r" % (z.comment[:80] if z.comment else b""))
    print("RESUMEN|obb: %d archivos, %.1f MiB comprimidos, %.1f MiB reales"
          % (len(archivos), comp / 1048576.0, plano / 1048576.0))

    # ---- familias por extension
    fam = collections.defaultdict(lambda: [0, 0])
    for i in archivos:
        ext = os.path.splitext(i.filename)[1].lower()
        f = EXT_FAMILIA.get(ext, "otro (%s)" % (ext or "sin extension"))
        fam[f][0] += 1
        fam[f][1] += i.file_size

    hdr("Familias de recursos (por tamano descomprimido)")
    print("  %-26s %6s %12s %7s" % ("familia", "files", "MiB", "%"))
    for f, (n, b) in sorted(fam.items(), key=lambda kv: -kv[1][1])[:14]:
        print("  %-26s %6d %12.1f %6.1f%%" % (f, n, b / 1048576.0, 100.0 * b / plano if plano else 0))
        if f in ("textura", "modelo", "shader", "audio"):
            print("RESUMEN|obb %s: %d archivos, %.1f MiB" % (f, n, b / 1048576.0))

    # ---- extensiones raras
    exts = collections.Counter(os.path.splitext(i.filename)[1].lower() for i in archivos)
    hdr("Extensiones mas comunes")
    for e, n in exts.most_common(15):
        print("  %-10s %5d" % (e or "(sin)", n))

    # ---- shaders
    shaders = [i.filename for i in archivos
               if os.path.splitext(i.filename)[1].lower() in (".glsl", ".frag", ".vert", ".spv")]
    hdr("Shaders precompilados / fuentes GLSL")
    if shaders:
        for n in shaders[:40]:
            print("    " + n)
        print("RESUMEN|obb: %d shaders en el obb (¡el juego compila shaders propios!)" % len(shaders))
    else:
        print("    ninguno: los shaders van compilados dentro de libFTS15.so")
        print("RESUMEN|obb: sin .glsl/.spv -> shaders dentro del .so")

    # ---- lo que interesa del campo
    hdr("Recursos relacionados con campo/pasto/estadio")
    hits = sorted((i for i in archivos if INTERES.search(i.filename)),
                  key=lambda i: -i.file_size)
    for i in hits[:top]:
        print("  %8.2f MiB  %s" % (i.file_size / 1048576.0, i.filename))
    if hits:
        print("RESUMEN|obb: %d recursos de campo/estadio/texturas" % len(hits))
    else:
        print("  ninguno con esos nombres")

    # ---- los mas grandes
    hdr("Archivos mas grandes")
    for i in sorted(archivos, key=lambda x: -x.file_size)[:top]:
        print("  %8.2f MiB  %s" % (i.file_size / 1048576.0, i.filename))

    # ---- huellas de mod: fechas y tamano dentro del zip
    fechas = collections.Counter(i.date_time[:3] for i in archivos)
    hdr("Fechas de los archivos (para detectar parches)")
    for f, n in sorted(fechas.items(), reverse=True)[:10]:
        print("  %04d-%02d-%02d %5d archivos" % (f[0], f[1], f[2], n))

    # ---- carpetas raiz
    hdr("Carpetas de primer nivel")
    raices = collections.Counter(i.filename.split("/")[0] for i in archivos if "/" in i.filename)
    for r, n in raices.most_common(20):
        print("  %-40s %5d archivos" % (r, n))

    hdr("RESUMEN")
    print("\nFIN DEL INFORME OBB")
    return 0


if __name__ == "__main__":
    sys.exit(main())

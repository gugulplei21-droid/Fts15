#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
inyectar_texturas.py — pega las texturas de cancha del OBB de FTS15
dentro del HTML del motor como data URIs (base64), produciendo un único
archivo autocontenido.

Uso:
    python3 inyectar_texturas.py --html web/fts15_webgl.html \
        --dir /tmp/pitch --out /tmp/entrega/fts15_webgl_obb.html

El HTML debe contener la línea marcador:
    const TEX={grass_00:"",...};
Se reemplaza por la versión con base64. Cualquier .png/.jpg del directorio
entra con su nombre sin extensión como clave (grass_00, wear_gen, …).
"""
from __future__ import annotations

import argparse
import base64
import os
import pathlib
import re
import sys

MIME = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Inyecta texturas base64 en el HTML")
    ap.add_argument("--html", required=True, help="HTML fuente (marcador TEX)")
    ap.add_argument("--dir", required=True, help="directorio con las texturas")
    ap.add_argument("--out", required=True, help="HTML de salida")
    args = ap.parse_args(argv)

    tex: dict[str, str] = {}
    for p in sorted(pathlib.Path(args.dir).iterdir()):
        if not p.is_file() or p.suffix.lower() not in MIME:
            continue
        data = p.read_bytes()
        b64 = base64.b64encode(data).decode("ascii")
        tex[p.stem] = f"data:{MIME[p.suffix.lower()]};base64,{b64}"

    if "grass_00" not in tex:
        print("ERROR: falta grass_00.jpg en el directorio", file=sys.stderr)
        return 2

    html = pathlib.Path(args.html).read_text(encoding="utf-8")
    bloque = "const TEX={" + ",".join(
        f'{k}:"{v}"' for k, v in sorted(tex.items())
    ) + "};"
    nuevo, n = re.subn(r"const TEX=\{[^}]*\};", lambda _m: bloque, html, count=1)
    if n != 1:
        print(f"ERROR: marcador TEX no encontrado (n={n})", file=sys.stderr)
        return 3

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(nuevo, encoding="utf-8")

    total_b64 = sum(len(v) for v in tex.values())
    msg = (
        f"Inyectadas {len(tex)} texturas ({total_b64 / 1e6:.1f} MB base64): "
        + ", ".join(sorted(tex))
        + f" → {out} ({out.stat().st_size / 1e6:.1f} MB)"
    )
    print(msg)
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::notice::{msg}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

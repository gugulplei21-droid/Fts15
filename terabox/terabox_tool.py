#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
terabox_tool.py — Prueba de conexión y gestión básica de TeraBox.

Usa la API web NO oficial de https://www.terabox.com (mismo enfoque que
proyectos abiertos como terabox-remote-gallery). Único requisito: la
cookie de sesión `ndus` de tu navegador.

Comandos:
  check                Valida la cookie: tokens, cuota y listado de la raíz
  mkdir [RUTA]         Crea la carpeta (por defecto: /Fts Mods Ricos)
  ls [RUTA]            Lista un directorio (por defecto: /)

Dónde poner la cookie (en este orden de prioridad):
  1. Variable de entorno  TERABOX_NDUS
  2. Archivo .terabox_ndus (cwd o junto al script)  <- está en .gitignore
  3. --archivo RUTA

Aviso de seguridad: quien tenga la cookie `ndus` tiene acceso a tu cuenta.
No la compartas, no la subas a git, y si crees que se filtró cierra la
sesión de TeraBox para revocarla.
"""

from __future__ import annotations

import argparse
import json
import os
import posixpath
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("TERABOX_HOST", "https://www.terabox.com").rstrip("/")
APP = {"app_id": "250528", "web": "1", "channel": "dubox", "clienttype": "0"}
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
)

EXIT_OK, EXIT_USO, EXIT_AUTH, EXIT_API = 0, 1, 2, 3


class TBError(Exception):
    """Error controlado con errno opcional de la API."""

    def __init__(self, msg: str, errno=None, code: int = EXIT_API):
        super().__init__(msg)
        self.errno = errno
        self.code = code


# --------------------------------------------------------------------------
# utilidades
# --------------------------------------------------------------------------
def human_size(n) -> str:
    try:
        n = float(n)
    except (TypeError, ValueError):
        return "?"
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or unit == "TB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.2f} {unit}"
        n /= 1024
    return f"{n:.2f} TB"


def emit_summary(markdown: str) -> None:
    """Si corremos en GitHub Actions, añade línea al resumen del paso."""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        try:
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(markdown + "\n")
        except OSError:
            pass


def clean_ndus(raw: str) -> str:
    """Acepta el valor suelto, 'ndus=xxx' o la cabecera Cookie completa."""
    v = raw.strip().strip('"').strip("'")
    if not v:
        return ""
    if ";" in v:
        for part in v.split(";"):
            part = part.strip()
            if part.lower().startswith("ndus="):
                return part[5:].strip()
        return v.split(";")[0].strip()
    if v.lower().startswith("ndus="):
        return v[5:].strip()
    return v


def load_ndus(cli_path: str | None = None) -> str:
    if cli_path:
        try:
            with open(cli_path, encoding="utf-8") as fh:
                val = clean_ndus(fh.read())
        except OSError as exc:
            raise TBError(f"No pude leer {cli_path}: {exc}", code=EXIT_USO)
        if val:
            return val
        raise TBError(f"El archivo {cli_path} está vacío.", code=EXIT_USO)

    env = clean_ndus(os.environ.get("TERABOX_NDUS", ""))
    if env:
        return env

    here = os.path.dirname(os.path.abspath(__file__))
    for cand in (
        os.path.join(os.getcwd(), ".terabox_ndus"),
        os.path.join(here, ".terabox_ndus"),
    ):
        if os.path.isfile(cand):
            try:
                with open(cand, encoding="utf-8") as fh:
                    val = clean_ndus(fh.read())
                if val:
                    return val
            except OSError:
                continue

    raise TBError(
        "Falta la cookie ndus. Defínela con:\n"
        "  export TERABOX_NDUS='valor_de_ndus'\n"
        "o crea el archivo .terabox_ndus (está en .gitignore) con ese valor.",
        code=EXIT_USO,
    )


# --------------------------------------------------------------------------
# cliente
# --------------------------------------------------------------------------
class Client:
    def __init__(self, ndus: str):
        self.ndus = ndus
        self.cookie = f"ndus={ndus}; PANWEB=1"
        self.js = ""
        self.bd = ""

    # ------------------------------- red -----------------------------------
    def _request(
        self,
        method: str,
        path: str,
        params: dict | None = None,
        data: dict | None = None,
        base: str | None = None,
    ) -> dict:
        root = (base or BASE).rstrip("/")
        query = {**APP, **(params or {})}
        query = {k: v for k, v in query.items() if v is not None and v != ""}
        url = root + path
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(query)

        headers = {
            "User-Agent": UA,
            "Cookie": self.cookie,
            "Referer": root + "/main?category=all",
            "Origin": root,
            "Accept": "application/json, text/javascript, */*; q=0.01",
        }
        body = None
        if data is not None:
            body = urllib.parse.urlencode(data).encode("utf-8")
            headers["Content-Type"] = (
                "application/x-www-form-urlencoded; charset=UTF-8"
            )
            headers["X-Requested-With"] = "XMLHttpRequest"

        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            try:
                raw = exc.read().decode("utf-8", "replace")
            except Exception:
                raw = ""
            if not raw:
                raise TBError(f"HTTP {exc.code} en {path}", code=EXIT_API)
        except urllib.error.URLError as exc:
            raise TBError(
                f"No se pudo alcanzar {BASE} desde este entorno "
                f"({getattr(exc, 'reason', exc)}).",
                code=EXIT_API,
            )
        except TimeoutError:
            raise TBError(f"Timeout al llamar {path}.", code=EXIT_API)

        stripped = raw.lstrip()
        if stripped.startswith("{") or stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
                if isinstance(parsed, dict):
                    return parsed
                return {"errno": 0, "list": parsed}
            except json.JSONDecodeError:
                pass

        # HTML (normalmente redirect a /login) => sesión inválida
        if re.search(r"(?i)(passport|sign in|login)", raw[:4000]):
            raise TBError(
                "TeraBox devolvió HTML de login: la cookie ndus es inválida "
                "o expirada. Vuelve a copiarla desde terabox.com.",
                errno=-6,
                code=EXIT_AUTH,
            )
        raise TBError(
            f"Respuesta no JSON en {path}: {raw[:180]!r}", code=EXIT_API
        )

    def _fetch_html(self, path: str) -> str:
        url = BASE + path
        headers = {
            "User-Agent": UA,
            "Cookie": self.cookie,
            "Referer": BASE + "/",
            "Accept": "text/html,application/xhtml+xml,*/*",
        }
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.read().decode("utf-8", "replace")
        except Exception:
            return ""

    # ------------------------------ tokens ---------------------------------
    def fetch_tokens(self) -> None:
        """Obtiene jsToken y bdstoken (necesarios para operaciones de escritura)."""
        for page in ("/main?category=all", "/disk/home"):
            doc = self._fetch_html(page)
            if not doc:
                continue
            unq = urllib.parse.unquote(doc)
            if not self.js:
                m = re.search(r'fn\("([^"]+)"\)', unq) or re.search(
                    r'"jsToken"\s*:\s*"([^"]+)"', unq
                )
                if m:
                    self.js = m.group(1)
            if not self.bd:
                m = re.search(r'"bdstoken"\s*:\s*"([0-9a-fA-F]+)"', unq)
                if m:
                    self.bd = m.group(1)
            if self.js and self.bd:
                break
        if not self.bd:
            try:
                j = self._request(
                    "GET",
                    "/api/gettemplatevariable",
                    {"fields": json.dumps(["bdstoken"]), "jsToken": self.js},
                )
                self.bd = str(((j.get("result") or {}).get("bdstoken")) or "")
            except TBError:
                pass

    # ------------------------------ API ------------------------------------
    @staticmethod
    def _require_ok(j: dict, what: str) -> None:
        err = j.get("errno", -1)
        if err == 0:
            return
        if err == -6:
            raise TBError(
                "Cookie ndus inválida o expirada (errno -6). "
                "Cópiala de nuevo desde terabox.com "
                "(F12 → Application → Cookies → ndus).",
                errno=-6,
                code=EXIT_AUTH,
            )
        msg = j.get("show_msg") or j.get("error") or ""
        raise TBError(
            f"Error de API en {what}: errno={err} {msg}".strip(), errno=err
        )

    def quota(self) -> dict:
        j = self._request(
            "GET",
            "/api/quota",
            {"checkfree": 1, "jsToken": self.js, "bdstoken": self.bd},
        )
        self._require_ok(j, "cuota")
        return j

    def list_dir(self, d: str = "/") -> list:
        last: dict = {}
        for ct in (APP["clienttype"], "5"):
            j = self._request(
                "GET",
                "/api/list",
                {
                    "dir": d,
                    "num": 1000,
                    "page": 1,
                    "order": "time",
                    "desc": 1,
                    "showempty": 0,
                    "clienttype": ct,
                    "jsToken": self.js,
                    "bdstoken": self.bd,
                },
            )
            last = j
            if j.get("errno") == 0:
                return j.get("list") or []
            if j.get("errno") == -6:
                self._require_ok(j, f"listar {d}")
        self._require_ok(last, f"listar {d}")
        return []

    def ensure_folder(self, folder: str) -> tuple[bool, str]:
        """Crea `folder` si hace falta.

        Devuelve (creada_ahora, nombre_real_en_la_cuenta). TeraBox no
        distingue mayúsculas/minúsculas: si el nombre existe con otra
        caja se devuelve ese nombre real y cuenta como "ya existía".
        """
        norm = "/" + (folder or "").strip().strip("/")
        if norm == "/":
            raise TBError("Ruta inválida: la raíz ya existe.", code=EXIT_USO)
        parent = posixpath.dirname(norm) or "/"
        name = posixpath.basename(norm)

        def _match(items: list) -> str | None:
            """Nombre real del directorio: exacto si existe, si no, case-insensitive."""
            ci = None
            for i in items:
                if i.get("isdir") != 1:
                    continue
                fn = i.get("server_filename") or ""
                if fn == name:
                    return fn
                if fn.lower() == name.lower() and ci is None:
                    ci = fn
            return ci

        hit = _match(self.list_dir(parent))
        if hit:
            return False, hit

        data = {
            "path": norm,
            "isdir": "1",
            "size": "0",
            "block_list": "[]",
            "rtype": "1",
        }
        if os.environ.get("GITHUB_ACTIONS"):
            print(f"::notice::CREATE {norm}")
        last: dict = {}
        for path, extra in (
            ("/rest/2.0/xpan/file", {"method": "create"}),
            ("/api/create", {"isdir": "1", "rtype": "1"}),
        ):
            for ct in (APP["clienttype"], "5"):
                try:
                    j = self._request(
                        "POST",
                        path,
                        {
                            **extra,
                            "jsToken": self.js,
                            "bdstoken": self.bd,
                            "clienttype": ct,
                        },
                        data,
                    )
                except TBError as exc:
                    last = {"errno": exc.errno, "show_msg": str(exc)}
                    continue
                last = j
                if j.get("errno") == 0:
                    break
                if j.get("errno") == -6:
                    self._require_ok(j, "crear carpeta")
            if last.get("errno") == 0:
                break

        # Fuente de verdad: volver a listar el padre
        hit = _match(self.list_dir(parent))
        if hit:
            # hit == name ⇒ creada ahora; otra caja ⇒ TeraBox fusionó el nombre
            return (hit == name), hit

        if last.get("errno") == 0:
            raise TBError(
                f"La API respondió errno=0 al crear {norm}, pero no aparece "
                f"al listar {parent}. TeraBox pudo normalizar el nombre "
                f"(no distingue mayúsculas/minúsculas)."
            )
        self._require_ok(last, "crear carpeta")
        raise TBError(
            f"No se pudo crear {norm}: errno={last.get('errno')} "
            f"{last.get('show_msg', '')}".strip(),
            errno=last.get("errno"),
        )


# --------------------------------------------------------------------------
# comandos
# --------------------------------------------------------------------------
def cmd_check(c: Client) -> int:
    print(f"Host:    {BASE}")
    print("Cookie:  ndus recibida (no se muestra)")
    c.fetch_tokens()
    if os.environ.get("GITHUB_ACTIONS"):
        print(
            f"::notice::tokens: js={'ok' if c.js else 'FALTA'} "
            f"bd={'ok' if c.bd else 'FALTA'}"
        )
    print(f"jsToken:  {'ok' if c.js else 'NO encontrado'}")
    print(f"bdstoken: {'ok' if c.bd else 'NO encontrado'}")
    q = c.quota()
    total, used = q.get("total", 0), q.get("used", 0)
    print(f"Cuota:   {human_size(used)} usados de {human_size(total)}")
    items = c.list_dir("/")
    print(f"Raíz:    {len(items)} elemento(s)")
    for it in items[:15]:
        icon = "📁" if it.get("isdir") == 1 else "📄"
        print(f"  {icon} {it.get('server_filename')}  ({human_size(it.get('size'))})")
    print("✅ Conexión OK")
    emit_summary(
        "## ✅ Conexión TeraBox OK\n"
        f"- Cuota: {human_size(used)} / {human_size(total)}\n"
        f"- Raíz: {len(items)} elementos"
    )
    return EXIT_OK


def cmd_mkdir(c: Client, ruta: str) -> int:
    norm = "/" + (ruta or "").strip().strip("/")
    c.fetch_tokens()
    parent = posixpath.dirname(norm) or "/"
    if os.environ.get("GITHUB_ACTIONS"):
        prev = c.list_dir(parent)
        det = ", ".join(
            f"{i.get('server_filename')!r}(isdir={i.get('isdir')!r})"
            for i in prev[:20]
        )
        print(f"::notice::PRE {parent}: {det or '(vacío)'}")
    created, real = c.ensure_folder(norm)
    shown = "/" + real.lstrip("/")
    nota = ""
    if real != norm.strip("/"):
        nota = f" — TeraBox no distingue mayúsculas: existe como «{real}»"
    if created:
        print(f"✅ Carpeta creada: {shown}")
        emit_summary(f"## ✅ Carpeta creada: `{shown}`")
        if os.environ.get("GITHUB_ACTIONS"):
            print(f"::notice::Carpeta creada: {shown}")
    else:
        print(f"ℹ️ La carpeta ya existía: {shown}{nota}")
        emit_summary(f"## ℹ️ Carpeta ya existente: `{shown}`{nota}")
        if os.environ.get("GITHUB_ACTIONS"):
            print(f"::notice::Carpeta ya existente: {shown}{nota}")
    return EXIT_OK


def cmd_ls(c: Client, ruta: str) -> int:
    c.fetch_tokens()
    items = c.list_dir(ruta)
    print(f"{ruta}: {len(items)} elemento(s)")
    for it in items[:50]:
        icon = "📁" if it.get("isdir") == 1 else "📄"
        print(f"  {icon} {it.get('server_filename')}  ({human_size(it.get('size'))})")
    if os.environ.get("GITHUB_ACTIONS"):
        nombres = ", ".join(
            ("📁" if it.get("isdir") == 1 else "📄")
            + str(it.get("server_filename"))
            + ("" if it.get("isdir") == 1 else f" ({human_size(it.get('size'))})")
            for it in items[:30]
        )
        print(f"::notice::Contenido de {ruta}: {nombres or '(vacío)'}")
    return EXIT_OK


def cmd_download(c: Client, ruta: str, salida: str) -> int:
    """Descarga un archivo: listado → /api/download (dlink) → stream a disco."""
    norm = "/" + (ruta or "").strip().strip("/")
    if norm == "/":
        raise TBError("Ruta inválida: no puedes descargar la raíz.", code=EXIT_USO)
    parent = posixpath.dirname(norm) or "/"
    name = posixpath.basename(norm)
    c.fetch_tokens()
    target = None
    for i in c.list_dir(parent):
        if i.get("server_filename") == name:
            target = i
            break
    if target is None:
        raise TBError(f"No existe {norm} en {parent}.", code=EXIT_USO)
    idkey = next(
        (k for k in ("fsid", "fs_id", "id") if target.get(k) is not None), None
    )
    fsid = target.get(idkey) if idkey else None
    if fsid is None:
        raise TBError(
            f"El listado no incluye id para {name}. "
            f"claves={sorted(target.keys())} "
            f"muestra={json.dumps(target, ensure_ascii=False)[:400]}"
        )
    intentos: list[str] = []
    dlink = None
    if os.environ.get("GITHUB_ACTIONS"):
        print(
            f"::notice::tokens: js={'ok' if c.js else 'FALTA'} "
            f"bd={'ok' if c.bd else 'FALTA'} (id={idkey}={fsid})"
        )
    # 1) filemetas formato TeraBox real: target = JSON array de RUTAS,
    #    respuesta en info[0].dlink (ver pdsk96/terabox-remote-gallery)
    try:
        jm = c._request(
            "GET",
            "/api/filemetas",
            {
                "dlink": 1,
                "target": json.dumps([norm]),
                "bdstoken": c.bd,
                "jsToken": c.js,
            },
        )
        intentos.append(f"filemetas→errno={jm.get('errno')}")
        info = jm.get("info") or jm.get("list") or []
        if info and isinstance(info[0], dict):
            dlink = info[0].get("dlink") or info[0].get("dlink_url")
    except TBError as exc:
        intentos.append(f"filemetas→{exc}")
    # 2) /api/download GET (errno=2 visto antes, se reintenta con id limpio)
    if not dlink:
        try:
            jd = c._request(
                "GET",
                "/api/download",
                {"fsid": fsid, "bdstoken": c.bd, "jsToken": c.js},
            )
            intentos.append(f"downloadGET→errno={jd.get('errno')}")
            dlink = jd.get("dlink") or jd.get("url")
        except TBError as exc:
            intentos.append(f"downloadGET→{exc}")
    # 3) /api/download POST (form)
    if not dlink:
        try:
            jd = c._request(
                "POST",
                "/api/download",
                {"bdstoken": c.bd, "jsToken": c.js},
                {"fsid": str(fsid)},
            )
            intentos.append(f"downloadPOST→errno={jd.get('errno')}")
            dlink = jd.get("dlink") or jd.get("url")
        except TBError as exc:
            intentos.append(f"downloadPOST→{exc}")
    # 4) pcs/file method=download (legado Baidu PCS)
    if not dlink:
        try:
            jp = c._request(
                "GET",
                "/rest/2.0/pcs/file",
                {"method": "download", "fsid": fsid, "bdstoken": c.bd, "jsToken": c.js},
            )
            intentos.append(f"pcs→errno={jp.get('errno')}")
            dlink = jp.get("dlink")
            if not dlink and isinstance(jp.get("info"), list) and jp["info"]:
                dlink = jp["info"][0].get("dlink")
        except TBError as exc:
            intentos.append(f"pcs→{exc}")
    # 5) xpan/file method=download (forma oficial con cookie)
    if not dlink:
        try:
            jx = c._request(
                "GET",
                "/rest/2.0/xpan/file",
                {"method": "download", "fsid": fsid, "bdstoken": c.bd, "jsToken": c.js},
            )
            intentos.append(f"xpan→errno={jx.get('errno')}")
            dlink = jx.get("dlink")
        except TBError as exc:
            intentos.append(f"xpan→{exc}")
    # 6) reintento filemetas en el host alterno (dm.1024terabox.com)
    if not dlink and "1024terabox.com" not in BASE:
        try:
            jm = c._request(
                "GET",
                "/api/filemetas",
                {
                    "dlink": 1,
                    "target": json.dumps([norm]),
                    "bdstoken": c.bd,
                    "jsToken": c.js,
                },
                base="https://dm.1024terabox.com",
            )
            intentos.append(f"filemetas@dm→errno={jm.get('errno')}")
            info = jm.get("info") or jm.get("list") or []
            if info and isinstance(info[0], dict):
                dlink = info[0].get("dlink") or info[0].get("dlink_url")
        except TBError as exc:
            intentos.append(f"filemetas@dm→{exc}")
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::notice::intentos(id={idkey}): {' | '.join(intentos)}")
    if not dlink:
        raise TBError(f"Sin dlink: {' | '.join(intentos)}")
    req = urllib.request.Request(
        dlink,
        headers={"User-Agent": UA, "Cookie": c.cookie, "Referer": BASE + "/"},
    )
    total = 0
    try:
        with urllib.request.urlopen(req, timeout=600) as resp, open(salida, "wb") as fh:
            while True:
                chunk = resp.read(1 << 20)
                if not chunk:
                    break
                fh.write(chunk)
                total += len(chunk)
    except urllib.error.HTTPError as exc:
        raise TBError(f"HTTP {exc.code} al descargar el dlink.", code=EXIT_API)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise TBError(f"Error al descargar/escribir: {exc}", code=EXIT_API)
    if total == 0:
        raise TBError("Descarga vacía (0 bytes).")
    print(f"✅ Descargado: {norm} → {salida} ({human_size(total)})")
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::notice::Descargado {name}: {human_size(total)}")
    emit_summary(f"## ✅ Descargado `{norm}`\n\n- {human_size(total)} → `{salida}`")
    return EXIT_OK


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        prog="terabox_tool.py",
        description=(
            "Prueba de conexión y carpetas en TeraBox (API web no oficial)."
        ),
    )
    ap.add_argument(
        "--archivo",
        help="archivo que contiene la cookie ndus (alternativa a TERABOX_NDUS)",
    )
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check", help="valida la cookie y muestra cuota/raíz")
    p_m = sub.add_parser("mkdir", help="crea una carpeta")
    p_m.add_argument("ruta", nargs="?", default="/Fts Mods Ricos")
    p_l = sub.add_parser("ls", help="lista un directorio")
    p_l.add_argument("ruta", nargs="?", default="/")
    p_d = sub.add_parser("download", help="descarga un archivo de TeraBox")
    p_d.add_argument("ruta", help="ruta remota, p. ej. /Fts Mods Ricos/a.obb")
    p_d.add_argument("salida", help="ruta local de salida")
    args = ap.parse_args(argv)

    try:
        client = Client(load_ndus(args.archivo))
        if args.cmd == "check":
            return cmd_check(client)
        if args.cmd == "mkdir":
            return cmd_mkdir(client, args.ruta)
        if args.cmd == "ls":
            return cmd_ls(client, args.ruta)
        if args.cmd == "download":
            return cmd_download(client, args.ruta, args.salida)
    except TBError as exc:
        print(f"❌ {exc}", file=sys.stderr)
        if exc.errno == -6:
            print(
                "   -> Copia de nuevo la cookie ndus: "
                "F12 > Application > Cookies > terabox.com",
                file=sys.stderr,
            )
        if os.environ.get("GITHUB_ACTIONS"):
            # Anotación visible en la UI del run y consultable vía API
            print(f"::error::TeraBox: {str(exc)}".replace("\n", " "))
        emit_summary(f"## ❌ Error TeraBox\n\n```\n{exc}\n```")
        return exc.code
    except KeyboardInterrupt:
        return 130
    return EXIT_USO


if __name__ == "__main__":
    sys.exit(main())

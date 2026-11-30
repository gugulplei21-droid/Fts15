#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
terabox_oauth.py — Cliente OFICIAL de TeraBox Open Platform (OAuth 2.0).

Implementa el flujo «Device Code Mode» de la documentación oficial
(https://www.terabox.com/integrations/docs):

  1. GET  /oauth/devicecode        → device_code + QR (base64)
  2. POST /oauth/gettoken          → access_token (2 días) + refresh_token (30 días)
        sign = md5(client_id + "_" + timestamp + "_" + client_secret + "_" + private_secret)
  3. POST /oauth/tokeninfo         → api_domain del espacio del usuario
  4. GET  /openapi/api/quota|list|uinfo y POST /openapi/api/create ...

Requisitos (variables de entorno):
  TERABOX_CLIENT_ID        AppKey      (client_id)
  TERABOX_CLIENT_SECRET    SecretKey   (client_secret)
  TERABOX_PRIVATE_SECRET   private_secret (firma)
  TERABOX_APP_FOLDER       (opcional) carpeta exacta asignada por TeraBox,
                           p. ej. "/From: Other Applications/MiApp-"
                           Mientras no exista se trabaja en la raíz del espacio.

Comandos:
  device   Solicita device_code y guarda el QR en terabox_qr.png
  wait     Espera el escaneo del QR y guarda los tokens (.terabox_oauth.json)
  auth     device + wait en un solo paso (uso local)
  check    tokeninfo + cuota + usuario + listado de la raíz
  mkdir    Crea una carpeta (por defecto "Fts Mods Ricos")  [best-effort: isdir]
  ls       Lista la raíz (o una subcarpeta)
  refresh  Fuerza la renovación del access_token

Los tokens NUNCA se imprimen por pantalla ni se escriben en logs.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

AUTH_HOST = "https://www.terabox.com"
DEVICE_STATE = ".terabox_device.json"
TOKENS_FILE = ".terabox_oauth.json"
QR_FILE = "terabox_qr.png"

EXIT_OK, EXIT_USO, EXIT_AUTH, EXIT_API = 0, 1, 2, 3


class TBError(Exception):
    def __init__(self, msg: str, errno=None, code: int = EXIT_API):
        super().__init__(msg)
        self.errno = errno
        self.code = code


def emit_summary(markdown: str) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        try:
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(markdown + "\n")
        except OSError:
            pass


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


# --------------------------------------------------------------------------
# configuración
# --------------------------------------------------------------------------
def load_cfg(require_private: bool = True) -> dict:
    cfg = {
        "client_id": os.environ.get("TERABOX_CLIENT_ID", "").strip(),
        "client_secret": os.environ.get("TERABOX_CLIENT_SECRET", "").strip(),
        "private_secret": os.environ.get("TERABOX_PRIVATE_SECRET", "").strip(),
        "app_folder": os.environ.get("TERABOX_APP_FOLDER", "").strip().rstrip("/"),
    }
    missing = []
    if not cfg["client_id"]:
        missing.append("TERABOX_CLIENT_ID")
    if not cfg["client_secret"]:
        missing.append("TERABOX_CLIENT_SECRET")
    if require_private and not cfg["private_secret"]:
        missing.append("TERABOX_PRIVATE_SECRET")
    if missing:
        raise TBError(
            "Faltan credenciales OAuth: " + ", ".join(missing) + ".\n"
            "En GitHub Actions van como secretos con esos mismos nombres\n"
            "(Settings -> Secrets and variables -> Actions).\n"
            "En local: export TERABOX_CLIENT_ID=... etc.",
            code=EXIT_USO,
        )
    return cfg


def make_sign(cfg: dict) -> tuple[int, str]:
    ts = int(time.time())
    raw = f"{cfg['client_id']}_{ts}_{cfg['client_secret']}_{cfg['private_secret']}"
    return ts, hashlib.md5(raw.encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------
# red
# --------------------------------------------------------------------------
def _multipart(fields: dict) -> tuple[str, bytes]:
    boundary = "----FtsOauth" + hashlib.md5(
        str(time.time_ns()).encode()
    ).hexdigest()[:16]
    chunks = []
    for k, v in fields.items():
        chunks.append(
            (
                f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n'
                f"\r\n{v}\r\n"
            ).encode("utf-8")
        )
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return f"multipart/form-data; boundary={boundary}", b"".join(chunks)


def http_json(
    method: str,
    url: str,
    form: dict | None = None,
    multipart: bool = False,
    timeout: int = 30,
) -> dict:
    headers = {"User-Agent": "Fts15-TeraBox-OAuth/1.0", "Accept": "application/json"}
    body = None
    if form is not None:
        if multipart:
            ctype, body = _multipart(form)
        else:
            ctype = "application/x-www-form-urlencoded; charset=UTF-8"
            body = urllib.parse.urlencode(form).encode("utf-8")
        headers["Content-Type"] = ctype
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        try:
            raw = exc.read().decode("utf-8", "replace")
        except Exception:
            raw = ""
        if not raw:
            raise TBError(f"HTTP {exc.code} en {url}")
    except urllib.error.URLError as exc:
        raise TBError(
            f"No se pudo alcanzar {url.split('/')[2]} desde este entorno "
            f"({getattr(exc, 'reason', exc)})."
        )
    except TimeoutError:
        raise TBError(f"Timeout en {url}")
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        raise TBError(f"Respuesta no JSON en {url}: {raw[:180]!r}")


def _require_ok(j: dict, what: str) -> dict:
    err = j.get("errno", -1)
    if err == 0:
        return j
    msg = j.get("show_msg") or j.get("errmsg") or ""
    raise TBError(f"Error en {what}: errno={err} {msg}".strip(), errno=err)


# --------------------------------------------------------------------------
# tokens
# --------------------------------------------------------------------------
def save_tokens(data: dict, api_domain: str = "", user_id=None) -> None:
    cur = {}
    if os.path.isfile(TOKENS_FILE):
        try:
            cur = json.load(open(TOKENS_FILE, encoding="utf-8"))
        except (OSError, ValueError):
            cur = {}
    cur.update(
        {
            "access_token": data.get("access_token", ""),
            "refresh_token": data.get("refresh_token", cur.get("refresh_token", "")),
            "expires_in": data.get("expires_in", 0),
            "obtained_at": int(time.time()),
            "api_domain": api_domain or cur.get("api_domain", ""),
            "user_id": user_id if user_id is not None else cur.get("user_id"),
        }
    )
    with open(TOKENS_FILE, "w", encoding="utf-8") as fh:
        json.dump(cur, fh, indent=2)
    try:
        os.chmod(TOKENS_FILE, 0o600)
    except OSError:
        pass


def load_tokens() -> dict:
    if not os.path.isfile(TOKENS_FILE):
        raise TBError(
            f"No existe {TOKENS_FILE}. Ejecuta antes: "
            "`terabox_oauth.py auth` (local) o el workflow de Actions.",
            code=EXIT_USO,
        )
    try:
        return json.load(open(TOKENS_FILE, encoding="utf-8"))
    except (OSError, ValueError):
        raise TBError(f"{TOKENS_FILE} ilegible.", code=EXIT_USO)


def refresh_tokens(cfg: dict, tokens: dict) -> dict:
    rt = tokens.get("refresh_token", "")
    if not rt:
        raise TBError("Sin refresh_token; vuelve a autenticarte (auth).",
                      code=EXIT_AUTH)
    ts, sign = make_sign(cfg)
    j = http_json(
        "POST",
        f"{AUTH_HOST}/oauth/refreshtoken",
        form={
            "client_id": cfg["client_id"],
            "client_secret": cfg["client_secret"],
            "refresh_token": rt,
            "timestamp": str(ts),
            "sign": sign,
        },
        multipart=True,
    )
    _require_ok(j, "refreshtoken")
    data = j.get("data") or {}
    save_tokens(data, api_domain=tokens.get("api_domain", ""),
                user_id=tokens.get("user_id"))
    return data


def valid_access(cfg: dict) -> tuple[dict, str]:
    """Devuelve (tokens, access_token vigente), refrescando si expiró."""
    tokens = load_tokens()
    age = int(time.time()) - int(tokens.get("obtained_at", 0))
    if age >= int(tokens.get("expires_in", 0)) - 60:
        refresh_tokens(cfg, tokens)
        tokens = load_tokens()
    domain = tokens.get("api_domain") or ""
    if not domain:
        domain = tokeninfo(cfg, tokens["access_token"])
    base = domain if domain.startswith("http") else f"https://{domain}"
    return tokens, base


def tokeninfo(cfg: dict, access_token: str) -> str:
    j = http_json(
        "POST",
        f"{AUTH_HOST}/oauth/tokeninfo",
        form={"access_token": access_token},
        multipart=True,
    )
    _require_ok(j, "tokeninfo")
    data = j.get("data") or {}
    domain = data.get("api_domain", "")
    save_tokens(
        {"access_token": access_token, "expires_in": data.get("expires_in", 0)},
        api_domain=domain,
        user_id=data.get("user_id"),
    )
    return domain


# --------------------------------------------------------------------------
# device flow
# --------------------------------------------------------------------------
def cmd_device(cfg: dict) -> int:
    url = f"{AUTH_HOST}/oauth/devicecode?client_id={urllib.parse.quote(cfg['client_id'])}"
    j = http_json("GET", url)
    _require_ok(j, "devicecode")
    data = j.get("data") or {}
    device_code = data.get("device_code", "")
    qr_uri = data.get("qrcode_url", "")
    expires = int(data.get("expires_in", 300))
    interval = max(1, int(data.get("interval", 2)))
    if not device_code:
        raise TBError("devicecode sin device_code.")

    state = {
        "device_code": device_code,
        "deadline": int(time.time()) + expires,
        "interval": interval,
        "client_id_hash": hashlib.md5(cfg["client_id"].encode()).hexdigest()[:10],
    }
    with open(DEVICE_STATE, "w", encoding="utf-8") as fh:
        json.dump(state, fh)

    if qr_uri and "," in qr_uri:
        b64 = qr_uri.split(",", 1)[1]
        with open(QR_FILE, "wb") as fh:
            fh.write(base64.b64decode(b64))
        print(f"QR guardado en ./{QR_FILE}")
    else:
        print("⚠️ devicecode no devolvió QR (qrcode_url vacío).")

    print(
        f"device_code listo; expira en {expires}s (intervalo {interval}s).\n"
        "Escanea el QR con la app TeraBox (necesitas iniciar sesión en ella)."
    )
    emit_summary(
        f"## 📱 Escanea el QR con la app TeraBox\n"
        f"- Descarga el artefacto **{ 'terabox-qr' }** (archivo `{QR_FILE}`) "
        f"y escanéalo.\n- Caduca en **{expires} s** — si expira, relanza el trabajo."
    )
    return EXIT_OK


def cmd_wait(cfg: dict) -> int:
    if not os.path.isfile(DEVICE_STATE):
        raise TBError("No hay estado de dispositivo; ejecuta primero `device`.",
                      code=EXIT_USO)
    st = json.load(open(DEVICE_STATE, encoding="utf-8"))
    deadline = int(st.get("deadline", 0))
    interval = max(1, int(st.get("interval", 2)))
    device_code = st.get("device_code", "")
    print(f"Esperando escaneo (máx. hasta {time.strftime('%H:%M:%S', time.localtime(deadline))})...")
    slow = 0
    while time.time() < deadline:
        ts, sign = make_sign(cfg)
        try:
            j = http_json(
                "POST",
                f"{AUTH_HOST}/oauth/gettoken",
                form={
                    "client_id": cfg["client_id"],
                    "client_secret": cfg["client_secret"],
                    "grant_type": "device_code",
                    "code": device_code,
                    "timestamp": str(ts),
                    "sign": sign,
                },
                multipart=True,
            )
        except TBError as exc:
            print(f"\n⚠️ {exc} — reintento...")
            time.sleep(interval)
            continue
        err = j.get("errno", -1)
        if err == 0:
            data = j.get("data") or {}
            save_tokens(data)
            domain = tokeninfo(cfg, data.get("access_token", ""))
            uid = load_tokens().get("user_id")
            print(f"\n✅ Autorización completada (user_id={uid}, api_domain={domain}).")
            emit_summary(
                f"## ✅ Autorización OAuth completada\n- user_id: `{uid}`\n"
                f"- api_domain: `{domain}`"
            )
            try:
                os.remove(DEVICE_STATE)
            except OSError:
                pass
            return EXIT_OK
        if err == 400001:  # aún no autorizado
            print(".", end="", flush=True)
            time.sleep(interval)
            continue
        if err == 300001:  # demasiadas peticiones
            slow += 1
            time.sleep(interval * (2 + slow))
            continue
        msg = j.get("show_msg") or ""
        raise TBError(f"gettoken falló: errno={err} {msg}".strip(), errno=err)
    raise TBError(
        "Tiempo agotado: el QR expiró sin autorizar. Relanza `device`/el workflow.",
        errno=400001,
        code=EXIT_AUTH,
    )


# --------------------------------------------------------------------------
# capacidades básicas
# --------------------------------------------------------------------------
def app_root(cfg: dict) -> str:
    return cfg.get("app_folder") or ""


def cmd_check(cfg: dict) -> int:
    tokens, base = valid_access(cfg)
    print(f"api_domain: {base}")
    print(f"user_id:    {tokens.get('user_id')}")
    exp = int(tokens.get("obtained_at", 0)) + int(tokens.get("expires_in", 0))
    print(f"access_token caduca: {time.strftime('%Y-%m-%d %H:%M', time.localtime(exp))}")

    q = _require_ok(
        http_json("GET", f"{base}/openapi/api/quota?access_tokens="
                  + urllib.parse.quote(tokens["access_token"])),
        "quota",
    )
    print(f"Cuota: {human_size(q.get('used', 0))} usados de {human_size(q.get('total', 0))}")

    try:
        u = http_json("GET", f"{base}/openapi/uinfo?access_tokens="
                      + urllib.parse.quote(tokens["access_token"]))
        if u.get("errno") == 0:
            print(f"Usuario: {u.get('uname')} (vip_type={u.get('vip_type')})")
    except TBError:
        pass

    root = app_root(cfg) or "/"
    print(f"Espacio de la app: {root or '/'}"
          + ("" if cfg.get("app_folder") else "  (TERABOX_APP_FOLDER sin definir)"))
    _print_list(tokens, base, root)
    print("✅ Conexión OAuth OK")
    emit_summary(
        f"## ✅ Conexión OAuth OK\n- user_id: `{tokens.get('user_id')}`\n"
        f"- espacio: `{root}`"
    )
    return EXIT_OK


def _print_list(tokens: dict, base: str, dir_path: str) -> None:
    at = urllib.parse.quote(tokens["access_token"])
    q = urllib.parse.quote(dir_path or "/")
    j = http_json(
        "GET",
        f"{base}/openapi/api/list?access_tokens={at}&dir={q}"
        "&num=100&page=1&order=time&desc=1",
    )
    if j.get("errno") != 0:
        print(f"  (list {dir_path!r}: errno={j.get('errno')} {j.get('show_msg', '')})")
        return
    items = j.get("list") or j.get("info") or []
    print(f"  {dir_path}: {len(items)} elemento(s)")
    for it in items[:20]:
        icon = "📁" if it.get("isdir") == 1 else "📄"
        print(f"    {icon} {it.get('server_filename')}  "
              f"({human_size(it.get('size'))})")


def cmd_ls(cfg: dict, subdir: str = "") -> int:
    _, base = valid_access(cfg)
    tokens = load_tokens()
    root = app_root(cfg) or "/"
    target = (root.rstrip("/") + "/" + subdir.strip("/")) if subdir else root
    _print_list(tokens, base, target or "/")
    return EXIT_OK


def cmd_mkdir(cfg: dict, name: str) -> int:
    _, base = valid_access(cfg)
    tokens = load_tokens()
    at = urllib.parse.quote(tokens["access_token"])
    root = app_root(cfg) or ""
    name = (name or "Fts Mods Ricos").strip().strip("/").split("/")[-1] or "Fts Mods Ricos"
    path = f"{root}/{name}"

    # ¿existe ya?
    parent = root or "/"
    existing = _list_names(tokens, base, parent)
    if name in existing:
        print(f"ℹ️ La carpeta ya existía: {path}")
        emit_summary(f"## ℹ️ Carpeta ya existente: `{path}`")
        return EXIT_OK

    # isdir=1 NO está documentado oficialmente → best-effort con variantes
    variants = [
        {"path": path, "isdir": "1", "size": "0", "block_list": "[]", "rtype": "1"},
        {"path": path, "isdir": "1", "rtype": "1"},
        {"path": path, "isdir": "1"},
    ]
    last_err = None
    for body in variants:
        j = http_json(
            "POST",
            f"{base}/openapi/api/create?access_tokens={at}",
            form=body,
        )
        err = j.get("errno", -1)
        if err == 0:
            print(f"✅ Carpeta creada: {path}")
            emit_summary(f"## ✅ Carpeta creada: `{path}`")
            _print_list(tokens, base, parent)
            return EXIT_OK
        last_err = f"errno={err} {j.get('show_msg', '')}".strip()
        if err == -8:  # ya existe
            break

    # verificación final por listado (fuente de verdad)
    if name in _list_names(tokens, base, parent):
        print(f"✅ Carpeta creada: {path}")
        emit_summary(f"## ✅ Carpeta creada: `{path}`")
        return EXIT_OK

    print(f"❌ No se pudo crear la carpeta vía API ({last_err}).")
    print(
        "   La creación de carpetas NO está documentada en la API oficial.\n"
        "   Alternativa: créala manualmente en TeraBox (web/app) dentro de la\n"
        f"   carpeta de la aplicación y luego valida con: terabox_oauth.py ls"
    )
    emit_summary(
        f"## ⚠️ mkdir no soportado por la API oficial ({last_err})\n"
        "Créala manualmente en TeraBox dentro de la carpeta de la aplicación."
    )
    return EXIT_API


def _list_names(tokens: dict, base: str, dir_path: str) -> set:
    at = urllib.parse.quote(tokens["access_token"])
    q = urllib.parse.quote(dir_path or "/")
    try:
        j = http_json(
            "GET",
            f"{base}/openapi/api/list?access_tokens={at}&dir={q}"
            "&num=100&page=1&order=time&desc=1",
        )
    except TBError:
        return set()
    if j.get("errno") != 0:
        return set()
    return {
        it.get("server_filename", "")
        for it in (j.get("list") or j.get("info") or [])
    }


def cmd_refresh(cfg: dict) -> int:
    tokens = load_tokens()
    data = refresh_tokens(cfg, tokens)
    print(f"✅ Token renovado (caduca en {data.get('expires_in')}s).")
    return EXIT_OK


# --------------------------------------------------------------------------
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        prog="terabox_oauth.py",
        description="TeraBox Open Platform (OAuth oficial): QR, tokens, carpetas.",
    )
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("device", help="solicita device_code y guarda el QR")
    sub.add_parser("wait", help="espera el escaneo del QR y guarda los tokens")
    sub.add_parser("auth", help="device + wait (uso local)")
    sub.add_parser("check", help="tokeninfo + cuota + raíz")
    p_m = sub.add_parser("mkdir", help="crea una carpeta")
    p_m.add_argument("nombre", nargs="?", default="Fts Mods Ricos")
    p_l = sub.add_parser("ls", help="lista la raíz o una subcarpeta")
    p_l.add_argument("subdir", nargs="?", default="")
    sub.add_parser("refresh", help="renueva el access_token")
    args = ap.parse_args(argv)

    try:
        if args.cmd == "device":
            return cmd_device(load_cfg())
        if args.cmd == "wait":
            return cmd_wait(load_cfg())
        if args.cmd == "auth":
            rc = cmd_device(load_cfg())
            return rc or cmd_wait(load_cfg())
        if args.cmd == "check":
            return cmd_check(load_cfg(require_private=False))
        if args.cmd == "mkdir":
            return cmd_mkdir(load_cfg(require_private=False), args.nombre)
        if args.cmd == "ls":
            return cmd_ls(load_cfg(require_private=False), args.subdir)
        if args.cmd == "refresh":
            return cmd_refresh(load_cfg())
    except TBError as exc:
        print(f"❌ {exc}", file=sys.stderr)
        return exc.code
    except KeyboardInterrupt:
        return 130
    return EXIT_USO


if __name__ == "__main__":
    sys.exit(main())

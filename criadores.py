"""Publica no TikTok os vídeos que os criadores mandam pelo painel (shortagenda.vercel.app).

Roda no GitHub Actions (.github/workflows/criadores.yml). O painel (painel/api/posts.js) acorda este robô
na hora para "publicar agora" e para o que vence em menos de 1h15; o resto sai na passada de hora em hora
(painel/api/cron.js). Os arquivos e quem escreve cada um estão descritos em painel/api/_lib.js.

É separado de nuvem.py (fila do aplicativo do computador): não lê nem grava nada dela.
O repositório é público: tudo fica cifrado e o log mostra só o começo do id e um código.

  python criadores.py                      # publica o que vence na próxima 1h15 e limpa vídeos que sobraram
  python criadores.py --post <uid>.<post>  # só esse vídeo
"""
import datetime as dt
import hashlib
import json
import os
import re
import sys
import time

import requests

from nuvem import PEDACO, Recusado, gh, gravar_arquivo, iniciar_tt, ler_arquivo, tt
from post import TT_API, env, log

ESPERA = 75 * 60        # igual a JANELA em painel/api/posts.js
ATRASO_MAX = 3 * 3600
TENTATIVAS = 3
SOBRA = 24 * 3600       # pedaço de vídeo sem dono fica no máximo isto


class Falha(Exception):
    """Não adianta tentar de novo. O texto é um código que o painel traduz."""


# ---------------------------------------------------------------- arquivos cifrados
def _aes():
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    return AESGCM(hashlib.sha256(b"criadores:" + env("TOKEN_KEY").encode()).digest())


def abrir(b):
    return _aes().decrypt(b[:12], b[12:], None)


def selar(b):
    iv = os.urandom(12)
    return iv + _aes().encrypt(iv, b, None)


def ler(nome, padrao=None):
    dados, _ = ler_arquivo(nome)
    return json.loads(abrir(dados)) if dados else padrao


def gravar(nome, valor):
    gravar_arquivo(nome, selar(json.dumps(valor).encode()), "robô: criadores")


def posts_de(uid):
    return ler(f"criadores/posts/{uid}.enc", [])


def estado_de(uid):
    return ler(f"criadores/estado/{uid}.enc", {})


def anotar(uid, p, status, **campos):
    """Um arquivo por criador; duas execuções do mesmo criador podem coincidir, então confere se gravou."""
    for _ in range(4):
        e = estado_de(uid)
        novo = {**e.get(p["id"], {}), "status": status, "em": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), **campos}
        e[p["id"]] = novo
        gravar(f"criadores/estado/{uid}.enc", dict(list(e.items())[-120:]))
        if estado_de(uid).get(p["id"], {}).get("status") == status:
            break
    log(p["id"][:8], status, campos.get("codigo") or "")


# ---------------------------------------------------------------- TikTok
def token(uid):
    c = ler(f"criadores/contas/{uid}.enc")
    if not c:
        raise Falha("desconectado")
    idade = time.time() - dt.datetime.fromisoformat(c["renovado"].replace("Z", "+00:00")).timestamp()
    if idade < 12 * 3600:
        return c["access_token"]
    r = requests.post(f"{TT_API}/oauth/token/", timeout=60, data=dict(
        client_key=env("TT_CLIENT_KEY"), client_secret=env("TT_CLIENT_SECRET"),
        grant_type="refresh_token", refresh_token=c["refresh_token"]))
    if r.status_code >= 500:
        raise RuntimeError("TikTok fora do ar")
    j = r.json()
    if "access_token" not in j:
        raise Falha("reconectar")
    if ler_arquivo(f"criadores/contas/{uid}.enc")[0]:  # se saiu agora, não ressuscita o login
        gravar(f"criadores/contas/{uid}.enc", {**c, **j, "renovado": dt.datetime.now(dt.timezone.utc).isoformat()})
    return j["access_token"]


def codigo_de(x):
    """nuvem.tt termina a mensagem com o código do TikTok entre parênteses."""
    m = re.search(r"\((\w+)\)$", str(x))
    return m.group(1) if m else "recusado"


def release():
    r = gh("GET", "/releases/tags/criadores", ok=(200, 404))
    return r.json()["id"] if r.status_code == 200 else None


def assets():
    rid, lista, pag = release(), [], 1
    while rid:
        j = gh("GET", f"/releases/{rid}/assets?per_page=100&page={pag}").json()
        lista += j
        if len(j) < 100:
            break
        pag += 1
    return lista


def baixar(uid, p):
    nomes = {a["name"]: a for a in assets()}
    partes = []
    for n in range(p["partes"]):
        a = nomes.get(f"{uid}.{p['id']}.{n}")
        if not a:
            raise Falha("video_sumiu")
        partes.append(abrir(gh("GET", a["url"], headers={"Accept": "application/octet-stream"}).content))
    dados = b"".join(partes)
    if len(dados) != p["tamanho"]:
        raise Falha("video_sumiu")
    return dados


def apagar_video(uid, p):
    for a in assets():
        if a["name"].startswith(f"{uid}.{p['id']}."):
            gh("DELETE", a["url"], ok=(204, 404))


def enviar(url, dados, tipo):
    n = max(1, len(dados) // PEDACO)
    for i in range(n):
        a, b = i * PEDACO, len(dados) if i == n - 1 else (i + 1) * PEDACO
        r = requests.put(url, data=dados[a:b], timeout=600, headers={
            "Content-Type": tipo, "Content-Range": f"bytes {a}-{b - 1}/{len(dados)}"})
        if r.status_code not in (200, 201, 206):
            raise RuntimeError(f"envio {r.status_code}")


def abrir_envio(p, tok):
    if p["modo"] == "rascunho":
        n = p["tamanho"]
        return tt("/post/publish/inbox/video/init/", tok, {"source_info": {
            "source": "FILE_UPLOAD", "video_size": n, "chunk_size": min(n, PEDACO), "total_chunk_count": max(1, n // PEDACO)}})
    c = tt("/post/publish/creator_info/query/", tok, {})
    if p["tiktok"]["privacidade"] not in c["privacy_level_options"]:
        raise Falha("privacy_level_option_mismatch")
    if p["segundos"] > c["max_video_post_duration_sec"]:
        raise Falha("duracao")
    return iniciar_tt(p, tok)  # sem a auditoria do TikTok, conta pública recebe como rascunho


def mandar(uid, p):
    """Até o último pedaço chegar o TikTok não publica nada, então dá para recomeçar sem risco de repetir."""
    dados = None
    for t in range(1, TENTATIVAS + 1):
        try:
            dados = dados or baixar(uid, p)
            time.sleep(max(0, hora(p) - time.time()))
            tok = token(uid)
            if not any(x["id"] == p["id"] for x in posts_de(uid)):
                return None, None  # cancelou no painel
            ini = abrir_envio(p, tok)
            anotar(uid, p, "enviando", publishId=ini["publish_id"])
            enviar(ini["upload_url"], dados, p["tipo"])
            return ini["publish_id"], tok
        except (RuntimeError, requests.RequestException) as x:
            if isinstance(x, Recusado):
                raise Falha(codigo_de(x))
            log(p["id"][:8], "tentativa", t, type(x).__name__)
            if t == TENTATIVAS:
                raise Falha("conexao")
            time.sleep(20 * t)


def publicar(uid, p):
    try:
        pid, tok = mandar(uid, p)
        if not pid:
            log(p["id"][:8], "cancelado no painel")
            return True
        anotar(uid, p, "processando")
        fim = time.time() + 20 * 60
        while time.time() < fim:
            try:
                s = tt("/post/publish/status/fetch/", tok, {"publish_id": pid})
            except Recusado as x:
                raise Falha(codigo_de(x))
            except (RuntimeError, requests.RequestException):
                time.sleep(10)
                continue
            if s["status"] == "PUBLISH_COMPLETE":
                ids = s.get("publicaly_available_post_id") or []
                usuario = (ler(f"criadores/contas/{uid}.enc") or {}).get("usuario")
                link = f"https://www.tiktok.com/@{usuario}" + (f"/video/{ids[0]}" if ids else "") if usuario else None
                anotar(uid, p, "publicado", link=link)
                return True
            if s["status"] == "SEND_TO_USER_INBOX":
                anotar(uid, p, "rascunho")
                return True
            if s["status"] == "FAILED":
                raise Falha(s.get("fail_reason") or "recusado")
            time.sleep(5)
        raise Falha("sem_confirmacao")
    except Falha as x:
        anotar(uid, p, "falhou", codigo=str(x))
        return False
    finally:
        apagar_video(uid, p)


# ---------------------------------------------------------------- fila
def hora(p):
    return dt.datetime.fromisoformat(p["quando"].replace("Z", "+00:00")).timestamp()


def criadores():
    r = gh("GET", "/contents/criadores/posts?ref=main", ok=(200, 404))
    return [f["name"][:-4] for f in r.json() if f["name"].endswith(".enc")] if r.status_code == 200 else []


def so_um(alvo):
    uid, pid = alvo.split(".")
    if not re.fullmatch(r"[0-9a-f]{32}", uid):
        raise SystemExit("id inválido")
    p = next((x for x in posts_de(uid) if x["id"] == pid), None)
    if not p or pid in estado_de(uid):  # cancelado, ou esta execução foi repetida
        log("nada a fazer")
        return 0
    return 0 if publicar(uid, p) else 1


def rodar():
    fim, falhas = time.time() + ESPERA, 0
    while True:
        lista = []
        for uid in criadores():
            e = estado_de(uid)
            for p in posts_de(uid):
                if p["propria"] or p["id"] in e or hora(p) > fim:
                    continue
                if time.time() - hora(p) > ATRASO_MAX:
                    anotar(uid, p, "falhou", codigo="atrasado")
                    apagar_video(uid, p)
                    falhas += 1
                else:
                    lista.append((hora(p), uid, p))
        if not lista:
            break
        quando, uid, p = min(lista, key=lambda x: (x[0], x[2]["id"]))
        if quando - time.time() > 180:  # relê de vez em quando: pode ter sido cancelado
            time.sleep(120)
            continue
        falhas += not publicar(uid, p)
    limpar()
    return falhas


def limpar():
    """Pedaços de envio abandonado ou cancelado."""
    vivos = {f"{uid}.{p['id']}" for uid in criadores() for e in [estado_de(uid)] for p in posts_de(uid)
             if e.get(p["id"], {}).get("status") not in ("publicado", "rascunho", "falhou")}
    for a in assets():
        idade = time.time() - dt.datetime.fromisoformat(a["created_at"].replace("Z", "+00:00")).timestamp()
        if a["name"].rsplit(".", 1)[0] not in vivos and idade > SOBRA:
            gh("DELETE", a["url"], ok=(204, 404))


if __name__ == "__main__":
    a = sys.argv[1:]
    sys.exit(1 if (so_um(a[1]) if a[:1] == ["--post"] else rodar()) else 0)

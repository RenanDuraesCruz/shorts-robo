"""Posta no Instagram e no TikTok o que o ShortAgenda deixou na fila, com o PC dele desligado.

Roda no GitHub Actions (.github/workflows/agenda.yml), acordado de hora em hora pela Vercel (painel/api/cron.js).
Nenhuma das duas redes aceita data futura pela API, então alguém tem de publicar na hora: é este arquivo.

Quem escreve o quê (nunca os dois no mesmo arquivo):
  nuvem/fila.enc      só o ShortAgenda (packages/shared/src/nuvem.ts): lista cifrada do que está agendado
  release "nuvem"     só o ShortAgenda: vídeos cifrados <arquivo>.enc
  nuvem/estado.json   só este robô: o que saiu, falhou ou está no meio

O repositório é público: fila e vídeos ficam cifrados (AES-256-GCM, chave = SHA-256 de "nuvem:" + TOKEN_KEY)
e o log nunca mostra título, legenda nem data.

  python nuvem.py             # posta o que vence na próxima 1h15 e espera a hora certa
  python nuvem.py --conferir  # só testa chave, logins, fila e vídeos; não posta nada
  python nuvem.py --ensaio    # prepara o próximo Reel e abre um envio no TikTok, sem publicar nenhum dos dois
"""
import base64
import datetime as dt
import hashlib
import json
import sys
import time
import uuid

import requests

from post import GRAPH, TT_API, _fernet, _tt_post, env, log

REPO = "https://api.github.com/repos/" + (__import__("os").environ.get("GITHUB_REPOSITORY") or "RenanDuraesCruz/shorts-robo")
ESPERA = 75 * 60        # o gatilho é de hora em hora
ANTES_IG = 12 * 60      # o Instagram demora a preparar o vídeo
ATRASO_MAX = 3 * 3600   # passou disso, não posta fora de hora
TENTATIVAS = 5
PEDACO = 10_000_000
RASCUNHO = "Rascunho no TikTok: abra a notificação no celular, cole a legenda e publique."


class Recusado(RuntimeError):
    """A rede disse não: tentar de novo sozinho não resolve."""


# ---------------------------------------------------------------- GitHub
def gh(metodo, url, ok=(200, 201, 204), **k):
    h = {"Authorization": f"Bearer {env('GH_TOKEN')}", "Accept": "application/vnd.github+json", **k.pop("headers", {})}
    for t in range(4):
        try:
            r = requests.request(metodo, url if url.startswith("http") else REPO + url, headers=h, timeout=300, **k)
        except requests.RequestException:
            r = None
        if r is not None and (r.status_code in ok or r.status_code < 500):
            break
        time.sleep(5 * (t + 1))
    if r is None or r.status_code not in ok:
        raise RuntimeError(f"GitHub {metodo}: {r.status_code if r is not None else 'sem resposta'}")
    return r


def ler_arquivo(nome):
    r = gh("GET", f"/contents/{nome}?ref=main", ok=(200, 404))
    if r.status_code == 404:
        return None, None
    j = r.json()
    dados = base64.b64decode(j["content"]) if j.get("content") else \
        gh("GET", f"/contents/{nome}?ref=main", headers={"Accept": "application/vnd.github.raw+json"}).content
    return dados, j["sha"]


def gravar_arquivo(nome, dados, mensagem):
    for t in range(6):  # outro commit no mesmo segundo dá 409
        _, sha = ler_arquivo(nome)
        corpo = {"message": mensagem, "branch": "main", "content": base64.b64encode(dados).decode()}
        if sha:
            corpo["sha"] = sha
        if gh("PUT", f"/contents/{nome}", ok=(200, 201, 409, 422), json=corpo).status_code < 300:
            return
        time.sleep(2 * (t + 1))
    raise RuntimeError(f"não consegui gravar {nome}")


def decifrar(b):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    chave = hashlib.sha256(b"nuvem:" + env("TOKEN_KEY").encode()).digest()
    return AESGCM(chave).decrypt(b[:12], b[12:], None)


def ler_fila():
    dados, _ = ler_arquivo("nuvem/fila.enc")
    return json.loads(decifrar(dados)) if dados else []


def ler_estado():
    dados, _ = ler_arquivo("nuvem/estado.json")
    return json.loads(dados) if dados else {}


def anotar(item, **campos):
    """Só este robô escreve o estado, e um de cada vez (concurrency do workflow)."""
    e = ler_estado()
    antes = e.get(item["id"], {})
    base = antes if antes.get("versao") == item["versao"] else {"tentativas": 0}
    e[item["id"]] = {**base, **campos, "versao": item["versao"], "rede": item["rede"],
                     "em": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}
    gravar_arquivo("nuvem/estado.json", json.dumps(e, indent=1).encode(), f"nuvem: {item['rede']} {campos.get('status', '')}")
    return e[item["id"]]


def release():
    return gh("GET", "/releases/tags/nuvem").json()["id"]


def assets():
    rid, lista, p = release(), [], 1
    while True:
        j = gh("GET", f"/releases/{rid}/assets?per_page=100&page={p}").json()
        lista += j
        if len(j) < 100:
            return lista
        p += 1


_videos = {}


def video(item):
    if item["video"] not in _videos:
        a = next((x for x in assets() if x["name"] == item["video"] + ".enc" and x["state"] == "uploaded"), None)
        if not a:
            raise Recusado("O vídeo não está na nuvem.")
        dados = decifrar(gh("GET", a["url"], headers={"Accept": "application/octet-stream"}).content)
        if len(dados) != item["tamanho"]:
            raise Recusado("O vídeo na nuvem está com o tamanho errado.")
        _videos.clear()
        _videos[item["video"]] = dados
    return _videos[item["video"]]


# ---------------------------------------------------------------- Instagram
def graph(metodo, caminho, **campos):
    r = requests.request(metodo, f"{GRAPH}/{caminho}", headers={"Authorization": f"Bearer {env('IG_TOKEN')}"}, timeout=120,
                         **({"params": campos} if metodo == "GET" else {"data": campos}))
    j = r.json()
    if "error" in j:
        e = j["error"]
        msg = f"Instagram: {e.get('error_user_msg') or e.get('message')}"
        raise (RuntimeError if r.status_code >= 500 or e.get("is_transient") else Recusado)(msg)
    return j


def situacao_ig(container):
    return graph("GET", container, fields="status_code,status")


def preparar_ig(item):
    """O Instagram só aceita baixar o vídeo de um endereço: a cópia aberta existe só durante o preparo."""
    if item["conta"] != env("IG_USER_ID"):
        raise Recusado("Esta conta do Instagram não está ligada na nuvem.")
    nome = f"tmp-{uuid.uuid4().hex}.mp4"
    a = gh("POST", f"https://uploads.github.com/repos/{REPO.split('/repos/')[1]}/releases/{release()}/assets?name={nome}",
           headers={"Content-Type": item["tipo"]}, data=video(item)).json()
    try:
        link = gh("GET", a["url"], ok=(302,), headers={"Accept": "application/octet-stream"}, allow_redirects=False).headers["Location"]
        c = graph("POST", f"{item['conta']}/media", media_type="REELS", video_url=link, caption=item["legenda"], share_to_feed="true")["id"]
        for _ in range(180):
            s = situacao_ig(c)
            if s["status_code"] == "FINISHED":
                return c
            if s["status_code"] in ("ERROR", "EXPIRED"):
                raise RuntimeError(f"O Instagram não conseguiu preparar o vídeo. {s.get('status', '')}")
            time.sleep(5)
        raise RuntimeError("O Instagram demorou demais para preparar o vídeo.")
    finally:
        gh("DELETE", a["url"], ok=(204, 404))


def instagram(item, e):
    c = e.get("container")
    # o próprio Instagram diz se um preparo já virou post: retomar nunca publica duas vezes
    antes = situacao_ig(c)["status_code"] if c else None
    if antes == "PUBLISHED":
        return dict(status="publicado", link=None)
    if antes != "FINISHED":
        c = preparar_ig(item)
        anotar(item, status="preparado", container=c)
    dormir_ate(item)
    anotar(item, status="publicando", container=c)
    if not ainda_vale(item):
        return None
    try:
        mid = graph("POST", f"{item['conta']}/media_publish", creation_id=c)["id"]
    except (requests.RequestException, ValueError):
        time.sleep(20)
        if situacao_ig(c)["status_code"] != "PUBLISHED":
            raise RuntimeError("A conexão com o Instagram caiu na hora de publicar.")
        return dict(status="publicado", link=None)
    try:
        link = graph("GET", mid, fields="permalink").get("permalink")
    except Exception:
        link = None
    return dict(status="publicado", externoId=mid, link=link)


# ---------------------------------------------------------------- TikTok
def token_tt():
    dados, _ = ler_arquivo("tiktok_token.enc")
    d = json.loads(_fernet().decrypt(dados))
    r = requests.post(f"{TT_API}/oauth/token/", timeout=60, data=dict(
        client_key=env("TT_CLIENT_KEY"), client_secret=env("TT_CLIENT_SECRET"),
        grant_type="refresh_token", refresh_token=d["refresh_token"]))
    j = r.json()
    if "access_token" not in j:
        raise (RuntimeError if r.status_code >= 500 else Recusado)(f"O login do TikTok na nuvem venceu ({j.get('error')}).")
    d.update(j, renovado=dt.datetime.now(dt.timezone.utc).isoformat())
    gravar_arquivo("tiktok_token.enc", _fernet().encrypt(json.dumps(d).encode()), "TikTok: login renovado")
    return d["access_token"], d["open_id"]


def tt(caminho, tok, corpo):
    j = _tt_post(caminho, tok, corpo)
    cod = j.get("error", {}).get("code")
    if cod != "ok":
        raise (RuntimeError if cod in ("internal_error", "rate_limit_exceeded") else Recusado)(f"TikTok: {j.get('error', {}).get('message') or cod} ({cod})")
    return j["data"]


def iniciar_tt(item, tok):
    o, c = item["tiktok"], tt("/post/publish/creator_info/query/", tok, {})
    if o["privacidade"] not in c["privacy_level_options"]:
        raise Recusado("Esta conta do TikTok não aceita a opção “quem pode ver” escolhida.")
    if item.get("segundos", 0) > c["max_video_post_duration_sec"]:
        raise Recusado("O vídeo passa da duração aceita por esta conta do TikTok.")
    n = item["tamanho"]
    fonte = {"source": "FILE_UPLOAD", "video_size": n, "chunk_size": min(n, PEDACO), "total_chunk_count": max(1, n // PEDACO)}
    corpo = {
        "post_info": {"title": item["legenda"], "privacy_level": o["privacidade"],
                      "disable_comment": not o["comentarios"] or c["comment_disabled"],
                      "disable_duet": not o["dueto"] or c["duet_disabled"],
                      "disable_stitch": not o["costura"] or c["stitch_disabled"],
                      "brand_organic_toggle": o["propriaMarca"], "brand_content_toggle": o["parceriaPaga"],
                      "video_cover_timestamp_ms": 1000},
        "source_info": fonte}
    try:
        return tt("/post/publish/video/init/", tok, corpo)
    except Recusado as x:
        # post público direto exige a auditoria da Content Posting API (à parte da aprovação do app).
        # Até lá vai para a caixa de entrada do TikTok dele, que termina de publicar pelo celular.
        if "unaudited_client" not in str(x):
            raise
        log("TikTok sem auditoria para post direto: vai como rascunho")
        return tt("/post/publish/inbox/video/init/", tok, {"source_info": fonte})


def tiktok(item, e):
    tok, conta = token_tt()
    if conta != item["conta"]:
        raise Recusado("Esta conta do TikTok não está ligada na nuvem.")
    pid = e.get("publishId")
    # sem todos os pedaços o TikTok não publica nada: dá para recomeçar sem risco
    if pid and tt("/post/publish/status/fetch/", tok, {"publish_id": pid})["status"] in ("PROCESSING_UPLOAD", "FAILED"):
        pid = None
    if not pid:
        dados = video(item)
        dormir_ate(item)
        ini = iniciar_tt(item, tok)
        pid = ini["publish_id"]
        anotar(item, status="publicando", publishId=pid)
        if not ainda_vale(item):
            return None
        n = max(1, len(dados) // PEDACO)
        for i in range(n):
            a, b = i * PEDACO, len(dados) if i == n - 1 else (i + 1) * PEDACO
            r = requests.put(ini["upload_url"], data=dados[a:b], timeout=600, headers={
                "Content-Type": item["tipo"], "Content-Range": f"bytes {a}-{b - 1}/{len(dados)}"})
            if r.status_code not in (200, 201, 206):
                raise RuntimeError(f"O TikTok não recebeu o vídeo (erro {r.status_code}).")
    for _ in range(180):
        s = tt("/post/publish/status/fetch/", tok, {"publish_id": pid})
        if s["status"] == "PUBLISH_COMPLETE":
            posts = s.get("publicaly_available_post_id") or []
            post = str(posts[0]) if posts else None
            link = f"https://www.tiktok.com/{item['usuario']}" + (f"/video/{post}" if post else "")
            return dict(status="publicado", externoId=post or pid, link=link)
        if s["status"] == "SEND_TO_USER_INBOX":
            return dict(status="publicado", externoId=pid, link=None, aviso=RASCUNHO)
        if s["status"] == "FAILED":
            raise Recusado(f"O TikTok recusou o vídeo ({s.get('fail_reason')}).")
        time.sleep(5)
    return dict(status="falhou", erro="O TikTok ainda não confirmou o post. Veja no aplicativo antes de tentar de novo.")


# ---------------------------------------------------------------- fila
def hora(item):
    return dt.datetime.fromisoformat(item["data"].replace("Z", "+00:00")).timestamp()


def dormir_ate(item):
    time.sleep(max(0, hora(item) - time.time()))


def ainda_vale(item):
    """Última olhada antes de publicar: ele pode ter mudado, adiado ou cancelado no app."""
    if any(i["id"] == item["id"] and i["versao"] == item["versao"] for i in ler_fila()):
        return True
    log(item["rede"], item["id"][:8], "mudou ou foi cancelado no app; não publiquei")
    anotar(item, status="cancelado")
    return False


def abertos(fila, estado):
    for i in fila:
        e = estado.get(i["id"], {})
        if e.get("status") == "publicado":
            continue
        if e.get("versao") == i["versao"] and e.get("status") == "falhou":
            continue
        yield i, (e if e.get("versao") == i["versao"] else {})


def rodar():
    falhas = 0
    fim = time.time() + ESPERA
    while True:
        agora = time.time()
        lista = []
        for i, e in abertos(ler_fila(), ler_estado()):
            h = hora(i)
            if agora - h > ATRASO_MAX:
                if e.get("status") != "publicando":  # no meio: ainda confere abaixo se saiu
                    anotar(i, status="falhou", erro="A nuvem não conseguiu postar na hora marcada. Escolha outra data.")
                    falhas += 1
                    continue
            lista.append((max(h - (ANTES_IG if i["rede"] == "instagram" else 0), e.get("proxima", 0)), i, e))
        lista.sort(key=lambda x: (x[0], x[1]["id"]))
        if not lista or lista[0][0] > fim:
            log("nada para a próxima hora" if not falhas else "terminei com falhas")
            return falhas
        quando, item, e = lista[0]
        if quando > agora:
            time.sleep(min(quando - agora, 120))  # relê a fila de vez em quando
            continue
        nome = f"{item['rede']} {item['id'][:8]}"
        log("começando", nome)
        try:
            r = (instagram if item["rede"] == "instagram" else tiktok)(item, e)
            if r:
                anotar(item, erro=None, **r)
                log(nome, r["status"])
        except Exception as x:
            n = e.get("tentativas", 0) + 1
            desiste = isinstance(x, Recusado) or n >= TENTATIVAS
            # erro inesperado pode trazer endereço no texto: no log e no estado público vai só o tipo
            msg = str(x) if type(x) in (RuntimeError, Recusado) else f"Erro de conexão ({type(x).__name__})."
            log("ERRO", nome, f"tentativa {n}:", msg)
            anotar(item, tentativas=n, erro=msg, proxima=time.time() + 60 * 2 ** n, **({"status": "falhou"} if desiste else {}))
            falhas += desiste


def conferir(ensaio=False):
    fila = ler_fila()
    nomes = {a["name"]: a["state"] for a in assets()}
    falta = {i["video"] for i in fila if nomes.get(i["video"] + ".enc") != "uploaded"}
    log(f"fila: {len(fila)} posts, {len({i['video'] for i in fila})} vídeos, faltando {len(falta)}")
    ig = graph("GET", env("IG_USER_ID"), fields="username")
    tok, conta = token_tt()
    c = tt("/post/publish/creator_info/query/", tok, {})
    log("Instagram:", ig["username"], "| TikTok:", c["creator_username"], c["privacy_level_options"])
    outras = [i["rede"] for i in fila if i["conta"] != (env("IG_USER_ID") if i["rede"] == "instagram" else conta)]
    log("posts de conta que a nuvem não tem:", len(outras))
    if ensaio:
        for rede in ("instagram", "tiktok"):
            i = min((x for x in fila if x["rede"] == rede), key=hora)
            if rede == "instagram":
                preparar_ig(i)
                log("Instagram aceitou e preparou o vídeo (não publicado)")
            else:
                video(i)
                iniciar_tt(i, tok)
                log("TikTok aceitou o post", i["tiktok"]["privacidade"], "(vídeo não enviado, nada publicado)")
    return len(falta) + len(outras)


if __name__ == "__main__":
    a = sys.argv[1:]
    sys.exit(1 if (conferir("--ensaio" in a) if a else rodar()) else 0)

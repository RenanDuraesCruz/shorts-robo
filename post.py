"""Robô que posta os shorts agendados: Instagram Reels e TikTok, 3 por dia (9h, 13h e 20h).

Desde 01/12/2026 o YouTube saiu da rotina (o código ficou só para uso manual: --so youtube).

Roda no GitHub Actions (.github/workflows/postar.yml), duas vezes por noite.
Para cada rede, posta o episódio mais antigo de agenda.json cuja hora já passou e que
ainda não foi postado nela. Grava o resultado em estado.json (o workflow faz commit),
então nada é postado duas vezes.

Uso manual:
  python post.py                      # o que estiver vencido
  python post.py --ep 1 --teste       # YouTube privado e apagado em seguida; Instagram
                                      # só até o vídeo ficar pronto, sem publicar;
                                      # TikTok vai para a caixa de entrada normalmente
  python post.py --so youtube,tiktok  # só essas redes
  python post.py --ep 3 --so tiktok --tt '{"modo":"agora",...}'   # pedido do painel

TikTok: sem escolhas vai como rascunho (caixa de entrada). Escolhas do painel ficam em
tiktok_config.json (agendadas) ou chegam por --tt (na hora) e usam o Direct Post.

Variáveis (segredos do repositório): YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN,
IG_TOKEN, IG_USER_ID, TT_CLIENT_KEY, TT_CLIENT_SECRET, TOKEN_KEY (Fernet que cifra
tiktok_token.enc). VIDEOS_DIR (opcional) usa uma pasta local em vez do release "videos".
"""
import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import requests

AQUI = Path(__file__).resolve().parent
AGENDA = json.loads((AQUI / "agenda.json").read_text(encoding="utf-8"))
ESTADO_P = AQUI / "estado.json"
TT_TOKEN_P = AQUI / "tiktok_token.enc"
GRAPH = "https://graph.facebook.com/v23.0"
TT_API = "https://open.tiktokapis.com/v2"
REDES = ["instagram", "tiktok"]  # YouTube só com --so youtube
YT_TAGS = ["minecraft", "cobblemon", "pokemon", "minecraft pokemon", "100 dias",
           "tipo terra", "desafio", "shorts"]


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def env(k):
    v = os.environ.get(k, "").strip()
    if not v:
        raise RuntimeError(f"falta o segredo {k}")
    return v


def checar(r, onde):
    if r.status_code >= 400:
        raise RuntimeError(f"{onde}: HTTP {r.status_code} {r.text[:800]}")
    return r


def video_de(nome):
    pasta = os.environ.get("VIDEOS_DIR")
    if pasta:
        return Path(pasta) / nome
    p = AQUI / "_videos" / nome
    if not p.exists():
        p.parent.mkdir(exist_ok=True)
        log("baixando", nome)
        subprocess.run(["gh", "release", "download", "videos", "-p", nome,
                        "-D", str(p.parent), "--clobber"], check=True)
    return p


# ---------------------------------------------------------------- YouTube
def yt_token():
    r = requests.post("https://oauth2.googleapis.com/token", timeout=60, data=dict(
        client_id=env("YT_CLIENT_ID"), client_secret=env("YT_CLIENT_SECRET"),
        refresh_token=env("YT_REFRESH_TOKEN"), grant_type="refresh_token"))
    return checar(r, "YouTube token").json()["access_token"]


def youtube(item, teste):
    video = video_de(item["arquivo"])
    tok = yt_token()
    meta = {
        "snippet": {
            "title": "TESTE do robô (vai ser apagado)" if teste else item["titulo"],
            "description": item["legenda"],
            "categoryId": "20",
            "tags": YT_TAGS,
            "defaultLanguage": "pt-BR",
            "defaultAudioLanguage": "pt-BR",
        },
        "status": {"privacyStatus": "private" if teste else "public",
                   "selfDeclaredMadeForKids": False},
    }
    size = video.stat().st_size
    r = requests.post(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json; charset=UTF-8",
                 "X-Upload-Content-Length": str(size), "X-Upload-Content-Type": "video/mp4"},
        json=meta, timeout=60)
    url = checar(r, "YouTube início").headers["Location"]
    with open(video, "rb") as f:
        r = requests.put(url, data=f, timeout=3600, headers={
            "Authorization": f"Bearer {tok}", "Content-Type": "video/mp4", "Content-Length": str(size)})
    vid = checar(r, "YouTube envio").json()["id"]
    log("YouTube ok:", vid)
    if item.get("capa_s") is not None:
        yt_capa(tok, vid, video, item["capa_s"])
    if teste:
        r = requests.delete("https://www.googleapis.com/youtube/v3/videos", params={"id": vid},
                            headers={"Authorization": f"Bearer {tok}"}, timeout=60)
        log("YouTube: vídeo de teste apagado" if r.status_code == 204 else
            f"YouTube: não consegui apagar o teste ({r.status_code}); apague {vid} no Studio")
    return vid


def yt_capa(tok, vid, video, seg):
    """Capa = quadro do segundo `seg`. Não derruba a postagem se falhar
    (exige canal verificado por telefone; no feed de Shorts o YouTube pode usar outro quadro)."""
    try:
        import imageio_ffmpeg
        jpg = video.with_suffix(".capa.jpg")
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-y", "-ss", str(seg), "-i", str(video),
                        "-frames:v", "1", "-q:v", "3", str(jpg)], check=True)
        r = requests.post("https://www.googleapis.com/upload/youtube/v3/thumbnails/set",
                          params={"videoId": vid}, data=jpg.read_bytes(), timeout=120,
                          headers={"Authorization": f"Bearer {tok}", "Content-Type": "image/jpeg"})
        log("YouTube capa ok" if r.ok else f"YouTube capa recusada: {r.status_code} {r.text[:300]}")
    except Exception as e:
        log("YouTube capa falhou:", e)


# ---------------------------------------------------------------- Instagram
def link_temporario(nome):
    """Link assinado do GitHub para um arquivo do release privado (vale poucos minutos).

    O envio direto (rupload) falha com ProcessingFailedError em vídeos de mais de ~20 s,
    então o Instagram baixa o vídeo por este link.
    """
    repo = os.environ.get("GITHUB_REPOSITORY", "RenanDuraesCruz/shorts-robo")
    gh = {"Authorization": f"Bearer {env('GH_TOKEN')}"}
    rel = checar(requests.get(f"https://api.github.com/repos/{repo}/releases/tags/videos",
                              headers=gh, timeout=60), "GitHub release").json()
    asset = next(a for a in rel["assets"] if a["name"] == nome)
    r = requests.get(asset["url"], headers={**gh, "Accept": "application/octet-stream"},
                     allow_redirects=False, timeout=60)
    return r.headers["Location"]


def instagram(item, teste):
    tok, ig = env("IG_TOKEN"), env("IG_USER_ID")
    for tentativa in range(1, 4):
        r = requests.post(f"{GRAPH}/{ig}/media", timeout=120, data=dict(
            media_type="REELS", video_url=link_temporario(item.get("arquivo_ig") or item["arquivo"]),
            caption=item["legenda"], share_to_feed="true", access_token=tok,
            **({"thumb_offset": int(item["capa_s"] * 1000)} if item.get("capa_s") is not None else {})))
        cid = checar(r, "Instagram container").json()["id"]
        for _ in range(180):
            s = requests.get(f"{GRAPH}/{cid}", timeout=60, params=dict(
                fields="status_code,status", access_token=tok)).json()
            code = s.get("status_code")
            if code in ("FINISHED", "ERROR", "EXPIRED"):
                break
            time.sleep(10)
        if code == "FINISHED":
            break
        log(f"Instagram tentativa {tentativa} falhou: {s}")
    else:
        raise RuntimeError("Instagram recusou o vídeo 3 vezes")
    if teste:
        log("Instagram ok (teste): vídeo processado, não publicado")
        return "teste-" + cid
    r = requests.post(f"{GRAPH}/{ig}/media_publish", timeout=120,
                      data=dict(creation_id=cid, access_token=tok))
    mid = checar(r, "Instagram publicar").json()["id"]
    log("Instagram ok:", mid)
    return mid


# ---------------------------------------------------------------- TikTok
def _fernet():
    from cryptography.fernet import Fernet
    return Fernet(env("TOKEN_KEY").encode())


def tt_ler():
    return json.loads(_fernet().decrypt(TT_TOKEN_P.read_bytes()))


def tt_salvar(d):
    TT_TOKEN_P.write_bytes(_fernet().encrypt(json.dumps(d).encode()))


def tt_access():
    d = tt_ler()
    r = requests.post(f"{TT_API}/oauth/token/", timeout=60,
                      headers={"Content-Type": "application/x-www-form-urlencoded"},
                      data=dict(client_key=env("TT_CLIENT_KEY"), client_secret=env("TT_CLIENT_SECRET"),
                                grant_type="refresh_token", refresh_token=d["refresh_token"]))
    j = r.json()
    if "access_token" not in j:
        raise RuntimeError(f"TikTok: não renovou o login ({j}). Refazer: python auth.py tiktok")
    d.update(access_token=j["access_token"], refresh_token=j["refresh_token"],
             renovado=dt.datetime.now(dt.timezone.utc).isoformat())
    tt_salvar(d)
    return j["access_token"]


def _tt_enviar(up, video, size, ch, n):
    with open(video, "rb") as f:
        for i in range(n):
            a = i * ch
            b = size - 1 if i == n - 1 else a + ch - 1
            f.seek(a)
            dados = f.read(b - a + 1)
            r = requests.put(up, data=dados, timeout=600, headers={
                "Content-Type": "video/mp4", "Content-Length": str(len(dados)),
                "Content-Range": f"bytes {a}-{b}/{size}"})
            if r.status_code not in (200, 201, 206):
                raise RuntimeError(f"TikTok pedaço {i + 1}/{n}: HTTP {r.status_code} {r.text[:300]}")


def _tt_post(path, tok, corpo):
    r = requests.post(f"{TT_API}{path}", timeout=60, json=corpo, headers={
        "Authorization": f"Bearer {tok}", "Content-Type": "application/json; charset=UTF-8"})
    return r.json()


def tiktok(item, teste, escolhas=None):
    """Sem escolhas (ou modo "rascunho"): manda para a caixa de entrada (video.upload).
    Com escolhas feitas no painel (modo "agora"/"agendar"): Direct Post (video.publish)."""
    video = video_de(item["arquivo"])
    tok = tt_access()
    size = video.stat().st_size
    ch = 10_000_000
    if size <= ch:
        ch, n = size, 1
    else:
        n = size // ch  # o último pedaço leva o resto (fica entre 10 e 20 MB)
    fonte = {"source": "FILE_UPLOAD", "video_size": size, "chunk_size": ch, "total_chunk_count": n}
    direto = bool(escolhas) and escolhas.get("modo") in ("agora", "agendar")
    if direto:
        c = _tt_post("/post/publish/creator_info/query/", tok, {})
        if c.get("error", {}).get("code") != "ok":
            raise RuntimeError(f"TikTok creator_info: {c}")
        info = c["data"]
        if escolhas["privacy_level"] not in info.get("privacy_level_options", []):
            raise RuntimeError(f"TikTok: privacidade {escolhas['privacy_level']} não permitida ({info.get('privacy_level_options')})")
        post_info = {k: escolhas[k] for k in ("title", "privacy_level", "disable_comment", "disable_duet",
                                               "disable_stitch", "brand_content_toggle", "brand_organic_toggle")}
        post_info["disable_comment"] |= bool(info.get("comment_disabled"))
        post_info["disable_duet"] |= bool(info.get("duet_disabled"))
        post_info["disable_stitch"] |= bool(info.get("stitch_disabled"))
        post_info["video_cover_timestamp_ms"] = int(item.get("capa_s", 1) * 1000)
        j = _tt_post("/post/publish/video/init/", tok, {"post_info": post_info, "source_info": fonte})
        if str(j.get("error", {}).get("code", "")).startswith("unaudited"):
            # app ainda sem auditoria e conta pública: o TikTok recusa o post direto.
            # Em vez de perder o EP, manda para a caixa de entrada (rascunho).
            log("TikTok recusou o post direto (app sem auditoria):", j["error"].get("code"), "-> rascunho")
            direto = False
    if not direto:
        j = _tt_post("/post/publish/inbox/video/init/", tok, {"source_info": fonte})
    if j.get("error", {}).get("code") != "ok":
        raise RuntimeError(f"TikTok início: {j}")
    up, pid = j["data"]["upload_url"], j["data"]["publish_id"]
    _tt_enviar(up, video, size, ch, n)
    for _ in range(90):
        s = _tt_post("/post/publish/status/fetch/", tok, {"publish_id": pid})
        st = s.get("data", {}).get("status")
        if st in ("SEND_TO_USER_INBOX", "PUBLISH_COMPLETE"):
            log("TikTok ok:", st)
            return pid
        if st == "FAILED":
            raise RuntimeError(f"TikTok falhou: {s}")
        time.sleep(10)
    raise RuntimeError("TikTok: não confirmou o envio em 15 min")


FUNCS = {"youtube": youtube, "instagram": instagram, "tiktok": tiktok}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ep", type=int)
    ap.add_argument("--so", default="")
    ap.add_argument("--teste", action="store_true")
    ap.add_argument("--tt", default="", help="escolhas do TikTok feitas no painel (JSON)")
    a = ap.parse_args()
    if a.teste and not a.ep:
        sys.exit("--teste precisa de --ep")
    redes = [r for r in a.so.split(",") if r] or REDES
    if "tiktok" in redes and not TT_TOKEN_P.exists():
        log("tiktok: ainda sem login (python auth.py tiktok), pulando")
        redes.remove("tiktok")
    estado = json.loads(ESTADO_P.read_text(encoding="utf-8")) if ESTADO_P.exists() else {}
    tt_cfg = json.loads((AQUI / "tiktok_config.json").read_text(encoding="utf-8"))         if (AQUI / "tiktok_config.json").exists() else {}
    tt_manual = json.loads(a.tt) if a.tt else None
    agora = dt.datetime.now(dt.timezone.utc)
    falhas = 0
    for rede in redes:
        if a.ep:
            item = next(i for i in AGENDA if i["ep"] == a.ep)
            if not a.teste and not tt_manual and estado.get(str(a.ep), {}).get(rede):
                log(f"{rede}: EP {a.ep} já postado, pulando")
                continue
        else:
            vencidos = [i for i in AGENDA if dt.datetime.fromisoformat(i["quando"]) <= agora
                        and not estado.get(str(i["ep"]), {}).get(rede)]
            if not vencidos:
                log(f"{rede}: nada para postar agora")
                continue
            item = vencidos[0]
        log(f"{rede}: EP {item['ep']}{' (teste)' if a.teste else ''}")
        try:
            if rede == "tiktok":
                res = tiktok(item, a.teste, tt_manual or tt_cfg.get(str(item["ep"])))
            else:
                res = FUNCS[rede](item, a.teste)
        except Exception as e:  # uma rede falhar não impede as outras
            falhas += 1
            log(f"ERRO {rede} EP {item['ep']}: {e}")
            continue
        if not a.teste:
            estado.setdefault(str(item["ep"]), {})[rede] = res
            ESTADO_P.write_text(json.dumps(estado, indent=1, ensure_ascii=False), encoding="utf-8")
    sys.exit(1 if falhas else 0)


if __name__ == "__main__":
    main()

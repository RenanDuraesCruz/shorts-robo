"""Logins únicos do robô (rodar no PC, não no GitHub).

  python auth.py youtube            -> mostra o link de login do YouTube
  python auth.py youtube "<URL>"    -> recebe o endereço em que o navegador parou e guarda o token
  python auth.py tiktok  [ "<URL>" ] -> idem para o TikTok (token cifrado em tiktok_token.enc)
  python auth.py segredos           -> manda as credenciais de ~/.postiz para os segredos do repositório

Credenciais ficam só em ~/.postiz/providers.env e robo.env (fora do repositório).
O endereço de retorno não abre (não há servidor): basta copiar o que ficou na barra do navegador.
"""
import json
import subprocess
import sys
import urllib.parse as up
from pathlib import Path

import requests

REPO = "RenanDuraesCruz/shorts-robo"
DIR = Path.home() / ".postiz"
PROV = DIR / "providers.env"
ROBO = DIR / "robo.env"
YT_REDIRECT = "https://renanshorts.duckdns.org/integrations/social/youtube"
TT_REDIRECT = "https://renanshorts.duckdns.org/integrations/social/tiktok"
TT_TOKEN_P = Path(__file__).resolve().parent / "tiktok_token.enc"


def ler(p):
    d = {}
    if p.exists():
        for ln in p.read_text(encoding="utf-8").splitlines():
            if "=" in ln and not ln.startswith("#"):
                k, v = ln.split("=", 1)
                d[k.strip()] = v.strip()
    return d


def gravar(p, k, v):
    d = ler(p)
    d[k] = v
    p.write_text("".join(f"{a}={b}\n" for a, b in d.items()), encoding="utf-8")


def token_key():
    d = ler(ROBO)
    if "TOKEN_KEY" not in d:
        from cryptography.fernet import Fernet
        gravar(ROBO, "TOKEN_KEY", Fernet.generate_key().decode())
        d = ler(ROBO)
    return d["TOKEN_KEY"]


def code_de(url):
    q = up.parse_qs(up.urlparse(url).query)
    if "code" not in q:
        sys.exit(f"Não achei o código nesse endereço: {q.get('error', q)}")
    return q["code"][0]


def youtube(url=None):
    p = ler(PROV)
    if not url:
        print("https://accounts.google.com/o/oauth2/v2/auth?" + up.urlencode(dict(
            client_id=p["YOUTUBE_CLIENT_ID"], redirect_uri=YT_REDIRECT, response_type="code",
            scope="https://www.googleapis.com/auth/youtube", access_type="offline",
            prompt="consent", state="robo")))
        return
    r = requests.post("https://oauth2.googleapis.com/token", timeout=60, data=dict(
        code=code_de(url), client_id=p["YOUTUBE_CLIENT_ID"], client_secret=p["YOUTUBE_CLIENT_SECRET"],
        redirect_uri=YT_REDIRECT, grant_type="authorization_code"))
    j = r.json()
    if "refresh_token" not in j:
        sys.exit(f"YouTube não devolveu o token: {j}")
    gravar(PROV, "YT_REFRESH_TOKEN", j["refresh_token"])
    ch = requests.get("https://www.googleapis.com/youtube/v3/channels", params={"part": "snippet", "mine": "true"},
                      headers={"Authorization": f"Bearer {j['access_token']}"}, timeout=60).json()
    nomes = [c["snippet"]["title"] for c in ch.get("items", [])]
    print("YouTube conectado. Canal:", ", ".join(nomes) or ch)


def tiktok(url=None):
    p = ler(PROV)
    if not url:
        print("https://www.tiktok.com/v2/auth/authorize/?" + up.urlencode(dict(
            client_key=p["TIKTOK_CLIENT_ID"], response_type="code", redirect_uri=TT_REDIRECT,
            scope="user.info.basic,video.upload", state="robo")))
        return
    r = requests.post("https://open.tiktokapis.com/v2/oauth/token/", timeout=60,
                      headers={"Content-Type": "application/x-www-form-urlencoded"},
                      data=dict(client_key=p["TIKTOK_CLIENT_ID"], client_secret=p["TIKTOK_CLIENT_SECRET"],
                                code=code_de(url), grant_type="authorization_code", redirect_uri=TT_REDIRECT))
    j = r.json()
    if "refresh_token" not in j:
        sys.exit(f"TikTok não devolveu o token: {j}")
    from cryptography.fernet import Fernet
    TT_TOKEN_P.write_bytes(Fernet(token_key().encode()).encrypt(json.dumps(j).encode()))
    u = requests.get("https://open.tiktokapis.com/v2/user/info/", params={"fields": "display_name"},
                     headers={"Authorization": f"Bearer {j['access_token']}"}, timeout=60).json()
    print("TikTok conectado:", u.get("data", {}).get("user", {}).get("display_name", u),
          "| escopos:", j.get("scope"))


def segredos():
    p = ler(PROV)
    mapa = {
        "YT_CLIENT_ID": p.get("YOUTUBE_CLIENT_ID"), "YT_CLIENT_SECRET": p.get("YOUTUBE_CLIENT_SECRET"),
        "YT_REFRESH_TOKEN": p.get("YT_REFRESH_TOKEN"),
        "IG_TOKEN": p.get("IG_SYSTEM_TOKEN"), "IG_USER_ID": p.get("IG_USER_ID"),
        "TT_CLIENT_KEY": p.get("TIKTOK_CLIENT_ID"), "TT_CLIENT_SECRET": p.get("TIKTOK_CLIENT_SECRET"),
        "TOKEN_KEY": token_key(),
    }
    for k, v in mapa.items():
        if not v:
            print("pulando (ainda não tenho):", k)
            continue
        subprocess.run(["gh", "secret", "set", k, "-R", REPO, "--body", v], check=True,
                       stdout=subprocess.DEVNULL)
        print("segredo ok:", k)


if __name__ == "__main__":
    cmd, *resto = sys.argv[1:] or ["?"]
    {"youtube": youtube, "tiktok": tiktok, "segredos": segredos}.get(cmd, lambda *_: print(__doc__))(*resto)

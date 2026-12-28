"""Testa nuvem.py com redes e GitHub falsos: python teste_nuvem.py"""
import datetime as dt
import os

os.environ.update(TOKEN_KEY="x", IG_USER_ID="ig", IG_TOKEN="t", GH_TOKEN="g")
import requests
import nuvem as n

T0 = 1_800_000_000
W = {}


def novo(*itens):
    W.update(agora=T0, fila=list(itens), estado={}, ig=[], tt=[], cont={}, cair=None, dormidas=0, antes=None, tts="PUBLISH_COMPLETE")
    n._videos.clear()


def item(rede, minutos, **k):
    d = dt.datetime.fromtimestamp(T0 + minutos * 60, dt.timezone.utc).isoformat().replace("+00:00", "Z")
    return dict(id=f"{rede}-{minutos}", versao="v1", rede=rede, conta="ig" if rede == "instagram" else "tk", usuario="@u", data=d, legenda="l",
                video="vid", tipo="video/mp4", tamanho=25_000_000, segundos=30,
                tiktok=dict(privacidade="PUBLIC_TO_EVERYONE", comentarios=True, dueto=True, costura=True, propriaMarca=False, parceriaPaga=False)) | k


class Relogio:
    time = staticmethod(lambda: W["agora"])

    @staticmethod
    def sleep(s):
        W["agora"] += s
        if W["antes"]:
            W["antes"]()


def graph(metodo, caminho, **c):
    if caminho.endswith("/media"):
        k = f"c{len(W['cont'])}"
        W["cont"][k] = "FINISHED"
        return {"id": k}
    if caminho.endswith("/media_publish"):
        if W["cair"] == "antes":
            W["cair"] = None
            raise requests.ConnectionError("x")
        assert W["cont"][c["creation_id"]] == "FINISHED"
        W["cont"][c["creation_id"]] = "PUBLISHED"
        W["ig"].append(W["agora"])
        if W["cair"] == "depois":
            W["cair"] = None
            raise requests.ConnectionError("x")
        if W["cair"] == "morrer":
            W["cair"] = None
            raise KeyboardInterrupt
        return {"id": "m1"}
    if caminho in W["cont"]:
        return {"status_code": W["cont"][caminho]}
    return {"permalink": "https://ig/1"}


def tt(caminho, tok, corpo):
    if "creator_info" in caminho:
        return dict(privacy_level_options=["PUBLIC_TO_EVERYONE"], comment_disabled=False, duet_disabled=False, stitch_disabled=False, max_video_post_duration_sec=600)
    if "init" in caminho:
        if W["tts"] == "SEND_TO_USER_INBOX" and "inbox" not in caminho:
            raise n.Recusado("TikTok: x (unaudited_client_can_only_post_to_private_accounts)")
        W["corpo"] = corpo
        W["pedacos"] = []
        return dict(publish_id="p1", upload_url="u")
    return dict(status=W["tts"], publicaly_available_post_id=[7588123456789012345])


class R:
    status_code = 201


def put(url, data, **k):
    W["pedacos"].append(len(data))
    if sum(W["pedacos"]) == 25_000_000:
        W["tt"].append(W["agora"])
    return R


def gravar(nome, dados, msg):
    import json
    W["estado"] = json.loads(dados)


n.time = Relogio
n.graph, n.tt, n.requests.put = graph, tt, put
n.token_tt = lambda: ("t", "tk")
n.video = lambda i: b"0" * i["tamanho"]
n.ler_fila = lambda: list(W["fila"])
n.ler_estado = lambda: dict(W["estado"])
n.gravar_arquivo = gravar
n.release = lambda: 1


class G:
    headers = {"Location": "http://tmp"}

    @staticmethod
    def json():
        return {"url": "a"}


n.gh = lambda *a, **k: G
st = lambda i: W["estado"].get(i, {}).get("status")

novo(item("instagram", 45), item("tiktok", 45), item("tiktok", 300))
assert n.rodar() == 0
assert W["ig"] == [T0 + 2700] and 0 <= W["tt"][0] - T0 - 2700 < 60 and len(W["tt"]) == 1, W
assert W["pedacos"] == [10_000_000, 15_000_000] and W["corpo"]["source_info"]["total_chunk_count"] == 2
assert W["estado"]["tiktok-45"]["link"].endswith("/@u/video/7588123456789012345") and "erro" in W["estado"]["tiktok-45"]
n.rodar(); assert len(W["ig"]) == len(W["tt"]) == 1; print("na hora certa, uma vez só")

for c in ("antes", "depois"):
    novo(item("instagram", 5)); W["cair"] = c; n.rodar()
    assert len(W["ig"]) == 1 and st("instagram-5") == "publicado", (c, W)
novo(item("instagram", 5)); W["cair"] = "morrer"
try: n.rodar()
except KeyboardInterrupt: pass
n.rodar(); assert len(W["ig"]) == 1 and st("instagram-5") == "publicado"; print("queda no meio: não duplica nem perde")

for rede in ("instagram", "tiktok"):
    novo(item(rede, 30)); W["antes"] = lambda: W["agora"] > T0 + 1500 and W["fila"].clear(); n.rodar()
    assert not W["ig"] and not W["tt"], rede
novo(item("tiktok", 30))
W["antes"] = lambda: W["agora"] > T0 + 600 and W.update(fila=[item("tiktok", 30, versao="v2", data=item("tiktok", 60)["data"])])
n.rodar(); assert W["tt"] and W["tt"][0] >= T0 + 3600; print("cancelado não sai; adiado sai na hora nova")

novo(item("instagram", -200), item("tiktok", -30)); assert n.rodar() == 1
assert st("instagram--200") == "falhou" and not W["ig"] and W["tt"]; print("3 h de atraso não posta; 30 min posta")
novo(item("tiktok", 1)); W["tts"] = "FAILED"; assert n.rodar() == 1 and st("tiktok-1") == "falhou"
n.rodar(); assert len(W["tt"]) == 1; print("recusa vira falha e não insiste")
novo(item("tiktok", 1)); W["tts"] = "SEND_TO_USER_INBOX"; assert n.rodar() == 0 and len(W["tt"]) == 1 and W["corpo"].keys() == {"source_info"}
assert W["estado"]["tiktok-1"]["aviso"].startswith("Rascunho"); print("sem auditoria vira rascunho")
novo(item("tiktok", 1, conta="outra")); assert n.rodar() == 1 and not W["tt"]; print("conta errada não posta")

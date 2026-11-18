"""Gera agenda.json a partir de postagens.csv (feito por scripts/shorts_captions.py).

Rodar no PC: python montar_agenda.py. Os vídeos vão no release "videos" como epNN.mp4;
os que passam de 290 MB têm cópia epNN_ig.mp4 para o Instagram (limite de 300 MB).
"""
import csv, json, os
from pathlib import Path

CSV = Path(r"E:\Canal Ok\Edições\Cobblemon Monotype Ground\03. Upload\Shorts\postagens.csv")
ASSETS = Path(r"E:\shorts_tmp\robo_assets")
agenda = []
with open(CSV, encoding="utf-8-sig", newline="") as f:
    for row in csv.DictReader(f, delimiter=";"):
        ep = int(row["ep"])
        item = {"ep": ep, "quando": row["data_brasilia"].replace(" ", "T") + ":00-03:00",
                "arquivo": f"ep{ep:02d}.mp4", "titulo": row["titulo_youtube"], "legenda": row["legenda"],
                "capa_s": 4}  # capa = quadro do segundo 4 (só esta série)
        if (ASSETS / f"ep{ep:02d}_ig.mp4").exists():
            item["arquivo_ig"] = f"ep{ep:02d}_ig.mp4"
        agenda.append(item)
Path(__file__).with_name("agenda.json").write_text(json.dumps(agenda, indent=1, ensure_ascii=False), encoding="utf-8")
print(len(agenda), "episódios;", agenda[0]["quando"], "até", agenda[-1]["quando"])

#!/usr/bin/env python3
"""
Gera web/vdia.json: a lista de versículos do "Versículo do dia" (app e widget do Android).

  python preparar_vdia.py

A lista de referências fica em vdia_lista.txt (uma por linha, ex.: "Salmos 23:1").
O texto vem da Bíblia Livre (biblia_almeida.json). Versículos que não ficam bons
sozinhos (começam no meio da frase, terminam com vírgula, longos demais) são descartados.
O "i" de cada item é a posição do versículo na Bíblia (igual em todas as versões do app).
"""
import json
import re
from pathlib import Path

PASTA = Path(__file__).parent
MAX_CHARS = 230
TITULO_SALMO = re.compile(r"^(Salmo|Cântico|Oração|Masquil|Mictã|Para o regente)[^:]{0,90}:\s*")


def limpar(t: str) -> str:
    t = re.sub(r"^\[[^\]]+\]\s*:\s*", "", t)          # "[Nun] :" no Salmo 119
    t = t.replace("[", "").replace("]", "")
    t = re.sub(r"\s+([,;:.!?])", r"\1", t)              # "é ;" -> "é;"
    t = re.sub(r",(?=\S)", ", ", t)
    t = re.sub(r"\s{2,}", " ", t).strip()
    if "“" not in t:                                    # aspas que fecham uma fala de outro versículo
        t = t.replace("”", "")
    if "”" not in t:
        t = t.replace("“", "")
    return t.strip()


def main():
    dados = json.loads((PASTA / "biblia_almeida.json").read_text(encoding="utf-8"))
    pos = {(d["livro"], d["cap"], d["ver"]): i for i, d in enumerate(dados)}
    saida, fora = [], []
    for linha in (PASTA / "vdia_lista.txt").read_text(encoding="utf-8").splitlines():
        linha = linha.strip()
        if not linha or linha.startswith("#"):
            continue
        m = re.fullmatch(r"(.+) (\d+):(\d+)", linha)
        if not m:
            raise SystemExit(f"Referência inválida: {linha!r}")
        chave = (m[1], int(m[2]), int(m[3]))
        if chave not in pos:
            raise SystemExit(f"Versículo não encontrado: {linha}")
        i = pos[chave]
        t = dados[i]["texto"]
        if chave[0] == "Salmos":
            t = TITULO_SALMO.sub("", t)
        t = limpar(t)
        motivo = None
        if not t or t[0].islower():
            motivo = "começa no meio da frase"
        elif t[-1] in ",:;" and not t.endswith(("e te guarde:",)):
            motivo = "termina no meio da frase"
        elif len(t) > MAX_CHARS:
            motivo = f"longo ({len(t)} letras)"
        elif re.search(r"\(Para o regente|- la\b", t):
            motivo = "anotação no texto"
        if motivo:
            fora.append(f"{linha}: {motivo}")
            continue
        saida.append({"i": i, "ref": linha, "t": t})
    (PASTA / "web" / "vdia.json").write_text(json.dumps(saida, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"✔ web/vdia.json: {len(saida)} versículos ({len(fora)} deixados de fora)")
    for f in fora:
        print("   -", f)


if __name__ == "__main__":
    main()

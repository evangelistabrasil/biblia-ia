#!/usr/bin/env python3
"""
Gera web/temas.json: passagens conhecidas da Bíblia pelo nome (parábolas, histórias,
milagres e ensinos), para a busca colocar a passagem certa em primeiro lugar quando a
pessoa pergunta pelo nome ("a Parábola das Dez Virgens", "Davi e Golias", "santa ceia").

  python preparar_temas.py

A lista fica em temas_lista.txt. Cada referência vira um intervalo [início, fim] de
versículos (posição na Bíblia, igual em todas as versões do app).
"""
import json
import re
from pathlib import Path

PASTA = Path(__file__).parent


def main():
    dados = json.loads((PASTA / "biblia_almeida.json").read_text(encoding="utf-8"))
    pos, caps = {}, {}
    for i, d in enumerate(dados):
        pos[(d["livro"], d["cap"], d["ver"])] = i
        caps.setdefault((d["livro"], d["cap"]), []).append(i)

    def intervalo(ref):
        m = re.fullmatch(r"(.+) (\d+):(\d+)(?:-(\d+))?", ref)
        if m:
            livro, cap, a = m[1], int(m[2]), int(m[3])
            b = int(m[4] or a)
            if (livro, cap, a) not in pos or (livro, cap, b) not in pos:
                raise SystemExit(f"Versículo não encontrado: {ref}")
            return [pos[(livro, cap, a)], pos[(livro, cap, b)]]
        m = re.fullmatch(r"(.+) (\d+)", ref)
        if not m or (m[1], int(m[2])) not in caps:
            raise SystemExit(f"Referência inválida: {ref}")
        c = caps[(m[1], int(m[2]))]
        return [c[0], c[-1]]

    temas = []
    for n, linha in enumerate((PASTA / "temas_lista.txt").read_text(encoding="utf-8").splitlines(), 1):
        linha = linha.strip()
        if not linha or linha.startswith("#"):
            continue
        partes = [p.strip() for p in linha.split("|")]
        if len(partes) != 3:
            raise SystemExit(f"temas_lista.txt linha {n}: use  Nome | outros nomes | referências")
        nome, outros, refs = partes
        nomes = [nome] + [x.strip() for x in outros.split(";") if x.strip()]
        temas.append({"n": nome, "a": nomes, "r": [intervalo(r.strip()) for r in refs.split(";") if r.strip()],
                      "refs": refs})
    (PASTA / "web" / "temas.json").write_text(json.dumps(temas, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"✔ web/temas.json: {len(temas)} passagens conhecidas")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Marca quem fala em cada trecho do Novo Testamento (para o áudio com vozes de personagens).

- Cartas (Romanos a Judas): o capítulo inteiro fica com a voz do autor da carta.
- Evangelhos, Atos e Apocalipse: o Claude Code (comando `claude`, do seu plano) lê cada capítulo
  e devolve os trechos com quem fala. O programa confere se, juntando os trechos, o texto fica
  IDÊNTICO ao da Bíblia; se não ficar, pede de novo (até 4 vezes).

O resultado fica em ferramentas/audio-biblia/marcacao/ (um arquivo por capítulo). Pode parar com
Ctrl+C e rodar de novo: continua de onde parou. Capítulos que não deram certo ficam em _revisar.txt.

Uso:
  python3 ferramentas/audio-biblia/anotar_nt.py              # o Novo Testamento todo
  python3 ferramentas/audio-biblia/anotar_nt.py --livro João --cap 4   # um capítulo (teste)
Made by Evangelista PS
"""
import argparse, json, re, subprocess, sys, unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parent.parent
PASTA = AQUI / "marcacao"
FALANTES = json.loads((AQUI / "falantes.json").read_text(encoding="utf-8"))

AUTOR = {**{l: "paulo" for l in ["Romanos", "1 Coríntios", "2 Coríntios", "Gálatas", "Efésios", "Filipenses",
                                 "Colossenses", "1 Tessalonicenses", "2 Tessalonicenses", "1 Timóteo",
                                 "2 Timóteo", "Tito", "Filemom"]},
         "Hebreus": "autor_hebreus", "Tiago": "tiago", "1 Pedro": "pedro", "2 Pedro": "pedro",
         "1 João": "joao", "2 João": "joao", "3 João": "joao", "Judas": "judas_tadeu"}

PROMPT = """Você vai marcar QUEM FALA em cada trecho de um capítulo da Bíblia (tradução Almeida), para gravar um áudio em que cada personagem tem a sua voz.

REGRAS (siga à risca):
1. Copie o texto EXATAMENTE como está: as mesmas palavras, pontuação, colchetes e parênteses. Não corrija, não acrescente, não tire nada.
2. Divida um versículo só onde muda quem fala. Juntando os trechos de um versículo, na ordem, tem que dar o versículo inteiro.
3. A frase que introduz a fala ("Disse-lhe Jesus:", "E ele respondeu, dizendo:") fica com o NARRADOR; a fala em si, a partir do que vem depois dos dois-pontos, fica com quem fala.
4. Uma fala pode continuar por vários versículos (ex.: um discurso ou parábola de Jesus): marque todos com quem fala até a narração voltar.
5. Citações das Escrituras ditas por alguém ficam com quem está falando. Palavras repetidas pelo narrador (ex.: "lembrou-se da palavra que Jesus dissera") ficam com o narrador.
6. {regra_narrador}
7. Use estes identificadores quando for a mesma pessoa ou grupo: {conhecidos}.
   Para qualquer outra pessoa ou grupo, crie um identificador curto em minúsculas, sem acentos, com _ no lugar de espaço (ex.: "mulher_samaritana", "centuriao", "sumo_sacerdote", "soldados", "zacarias"), e informe o nome e o gênero (M ou F; para grupo, o da maioria) em "novos".

Responda SÓ com um JSON, sem nenhum texto antes ou depois, neste formato:
{{"novos": {{"mulher_samaritana": {{"nome": "A mulher samaritana", "genero": "F"}}}},
 "trechos": [[7, "narrador", "Veio uma mulher de Samaria para tirar água; Disse-lhe Jesus:"], [7, "jesus", "Dá-me de beber."]]}}

CAPÍTULO: {livro} {cap}
{versos}
"""


def slug(t):
    t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", t.lower()).strip("-")


def norm(t):
    # compara sem os espaços: o texto original às vezes cola duas frases ("filho?E a multidão"),
    # e ao dividir o trecho ali entra um espaço; as palavras e a pontuação continuam idênticas
    return re.sub(r"\s+", "", t)


def conferir(versos, trechos, ids_validos):
    """Junta os trechos por versículo e compara com o texto original. Devolve a lista de problemas."""
    junto, prob = {}, []
    for t in trechos:
        if not (isinstance(t, list) and len(t) == 3 and isinstance(t[0], int) and isinstance(t[2], str)):
            prob.append(f"trecho mal formado: {str(t)[:80]}"); continue
        v, f, tx = t
        if f not in ids_validos:
            prob.append(f"falante sem nome/gênero: {f}")
        junto[v] = junto.get(v, "") + " " + tx
    for v, tx in versos.items():
        if norm(junto.get(v, "")) != norm(tx):
            prob.append(f"versículo {v} não bate com o original")
    for v in junto:
        if v not in versos:
            prob.append(f"versículo {v} não existe no capítulo")
    return prob


def pedir_claude(prompt):
    r = subprocess.run(["claude", "-p"], input=prompt, capture_output=True, text=True, timeout=900)
    saida = r.stdout.strip()
    ini, fim = saida.find("{"), saida.rfind("}")
    if r.returncode != 0 or ini < 0:
        raise RuntimeError((r.stderr or saida)[:300] or "sem resposta")
    return json.loads(saida[ini:fim + 1])


def anotar_capitulo(livro, cap, versos, arquivo):
    if livro in AUTOR:  # carta: o autor lê o capítulo inteiro
        dados = {"livro": livro, "cap": cap, "novos": {},
                 "trechos": [[v, AUTOR[livro], t] for v, t in versos.items()]}
        arquivo.write_text(json.dumps(dados, ensure_ascii=False, indent=0), encoding="utf-8")
        return "carta"
    regra = ("O narrador deste livro é o próprio João (ele conta a visão em primeira pessoa): use \"joao\" no lugar de \"narrador\"."
             if livro == "Apocalipse" else "Tudo o que não é fala direta de alguém fica com \"narrador\".")
    conhecidos = ", ".join(f'"{k}" ({v["nome"]})' for k, v in FALANTES.items() if not k.startswith("_"))
    prompt = PROMPT.format(regra_narrador=regra, conhecidos=conhecidos, livro=livro, cap=cap,
                           versos="\n".join(f"{v}|{t}" for v, t in versos.items()))
    erro = ""
    for tentativa in range(4):
        try:
            r = pedir_claude(prompt + (f"\n\nATENÇÃO, na tentativa anterior houve estes problemas, corrija: {erro}" if erro else ""))
            novos = {k: v for k, v in (r.get("novos") or {}).items()
                     if isinstance(v, dict) and v.get("genero") in ("M", "F")}
            validos = set(FALANTES) | set(novos)
            prob = conferir(versos, r.get("trechos", []), validos)
            if not prob:
                dados = {"livro": livro, "cap": cap, "novos": novos, "trechos": r["trechos"]}
                arquivo.write_text(json.dumps(dados, ensure_ascii=False, indent=0), encoding="utf-8")
                return "ok"
            erro = "; ".join(prob[:8])
        except Exception as e:  # resposta quebrada, tempo esgotado etc.
            erro = f"a resposta não era um JSON válido ({e})"
    return "revisar: " + erro


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--livro"); ap.add_argument("--cap", type=int)
    ap.add_argument("--paralelo", type=int, default=3)
    a = ap.parse_args()
    biblia = json.loads((RAIZ / "biblia_almeida.json").read_text(encoding="utf-8"))
    livros = list(dict.fromkeys(v["livro"] for v in biblia))
    nt = livros[livros.index("Mateus"):]
    caps = {}
    for v in biblia:
        if v["livro"] in nt:
            caps.setdefault((v["livro"], v["cap"]), {})[v["ver"]] = v["texto"]
    PASTA.mkdir(exist_ok=True)
    fila = []
    for (livro, cap), versos in caps.items():
        if a.livro and livro != a.livro or a.cap and cap != a.cap:
            continue
        arq = PASTA / f"{nt.index(livro) + 1:02d}-{slug(livro)}-{cap:03d}.json"
        if not arq.exists():
            fila.append((livro, cap, versos, arq))
    print(f"Capítulos a marcar: {len(fila)} (já prontos: {len(list(PASTA.glob('*.json')))})")
    revisar = []
    with ThreadPoolExecutor(a.paralelo) as ex:
        fut = {ex.submit(anotar_capitulo, *f): f for f in fila}
        for n, fu in enumerate(as_completed(fut), 1):
            livro, cap = fut[fu][:2]
            try:
                res = fu.result()
            except Exception as e:
                res = f"revisar: {e}"
            print(f"  {n}/{len(fila)}  {livro} {cap}: {res[:120]}", flush=True)
            if res.startswith("revisar"):
                revisar.append(f"{livro} {cap}: {res}")
    (AQUI / "_revisar.txt").write_text("\n".join(revisar), encoding="utf-8")
    pront = len(list(PASTA.glob("*.json")))
    print(f"\n✓ Marcados: {pront} de {len(caps)} capítulos." + (f" {len(revisar)} para revisar (veja _revisar.txt e rode de novo)." if revisar else ""))


if __name__ == "__main__":
    main()

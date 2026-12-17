#!/usr/bin/env python3
"""Gera o áudio do Novo Testamento com vozes de personagens (Google Text-to-Speech).

Lê as marcações de ferramentas/audio-biblia/marcacao/ (quem fala em cada trecho) e grava um MP3
por trecho em ~/biblia-audio/ (o nome do arquivo é um código do texto + voz, então trecho igual
não é gerado duas vezes). Para cada capítulo grava também web/audio/nt/<livro>-<cap>.json, a lista
que o app usa para tocar o capítulo na ordem.

Cota grátis: usa o MESMO controle de gasto do curso Evans (~/evans-audio/uso.json), então os dois
projetos juntos nunca passam da cota grátis do mês. Só roda um gerador de cada vez (curso ou Bíblia).
O que não couber no mês fica para depois: rode de novo no dia 1º (ou use --pagar).

Uso:  python3 ferramentas/audio-biblia/gerar_nt.py            # gera o que estiver marcado
      python3 ferramentas/audio-biblia/gerar_nt.py --simular  # só conta as letras
Depois: bash ferramentas/audio-biblia/enviar_audio_biblia.sh
Made by Evangelista PS
"""
import argparse, base64, datetime, fcntl, hashlib, json, re, sys, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parent.parent
MARCACAO = AQUI / "marcacao"
SAIDA = Path.home() / "biblia-audio"
LISTAS = RAIZ / "web" / "audio" / "nt"
CONTROLE = Path.home() / "evans-audio"          # gasto do mês e trava, junto com o curso
LIMITE = {"chirp": 950_000, "wavenet": 3_900_000}
FALANTES = {k: v for k, v in json.loads((AQUI / "falantes.json").read_text(encoding="utf-8")).items() if not k.startswith("_")}
GRUPO = {  # vozes para quem não tem voz fixa
    "M": ["Charon", "Puck", "Achird", "Umbriel", "Iapetus", "Fenrir", "Enceladus", "Zubenelgenubi", "Algenib"],
    "F": ["Aoede", "Kore", "Leda", "Zephyr", "Achernar", "Autonoe", "Erinome", "Laomedeia", "Pulcherrima", "Sulafat"],
}


def limpar(t):
    t = t.replace(" [-", "-").replace("d [a]", "da").replace("[", "").replace("]", "")
    return re.sub(r"\s+", " ", t.replace("SENHOR", "Senhor")).strip()


def tipo(voz):
    return "chirp" if "Chirp" in voz else "wavenet"


def codigo(voz, texto):
    return hashlib.sha1(f"{voz}|{texto}".encode()).hexdigest()[:24]


def vozes_do_capitulo(dados):
    """Voz de cada falante: fixa (falantes.json) ou do grupo do gênero, sem repetir no mesmo capítulo."""
    mapa, usadas = {}, set()
    ids = list(dict.fromkeys(f for _, f, _ in dados["trechos"]))
    for f in ids:
        if f in FALANTES:
            mapa[f] = FALANTES[f]["voz"]; usadas.add(mapa[f])
    for f in ids:
        if f in mapa:
            continue
        gen = (dados["novos"].get(f) or {}).get("genero", "M")
        nomes = GRUPO[gen]
        ini = int(hashlib.md5(f.encode()).hexdigest(), 16) % len(nomes)
        ordem = nomes[ini:] + nomes[:ini]
        escolha = next((n for n in ordem if f"pt-BR-Chirp3-HD-{n}" not in usadas), ordem[0])
        mapa[f] = f"pt-BR-Chirp3-HD-{escolha}"; usadas.add(mapa[f])
    return mapa


class Uso:
    def __init__(self, pagar):
        self.arq = CONTROLE / "uso.json"
        self.mes = datetime.date.today().strftime("%Y-%m")
        self.dados = json.loads(self.arq.read_text()) if self.arq.exists() else {}
        self.atual = self.dados.setdefault(self.mes, {"chirp": 0, "wavenet": 0})
        self.pagar, self.trava = pagar, threading.Lock()

    def reservar(self, t, n):
        with self.trava:
            if not self.pagar and self.atual[t] + n > LIMITE[t]:
                return False
            self.atual[t] += n; return True

    def devolver(self, t, n):
        with self.trava:
            self.atual[t] -= n

    def salvar(self):
        with self.trava:
            CONTROLE.mkdir(exist_ok=True)
            self.arq.write_text(json.dumps(self.dados, indent=1))


def sintetizar(url, texto, voz, destino):
    corpo = json.dumps({"input": {"text": texto}, "voice": {"languageCode": "pt-BR", "name": voz},
                        "audioConfig": {"audioEncoding": "MP3", "sampleRateHertz": 24000}}).encode()
    for tentativa in range(9):
        try:
            req = urllib.request.Request(url, corpo, {"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=90) as r:
                audio = base64.b64decode(json.load(r)["audioContent"])
            tmp = destino.with_suffix(".tmp"); tmp.write_bytes(audio); tmp.replace(destino)
            return
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 503) and tentativa < 8:
                time.sleep(min(60, 2 ** tentativa)); continue
            raise RuntimeError(f"Google {e.code}: {e.read().decode(errors='replace')[:200]}")
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if tentativa < 8:
                time.sleep(min(60, 2 ** tentativa)); continue
            raise


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--simular", action="store_true"); ap.add_argument("--pagar", action="store_true")
    ap.add_argument("--paralelo", type=int, default=4)
    a = ap.parse_args()

    CONTROLE.mkdir(exist_ok=True)
    trava = open(CONTROLE / ".gerador-rodando", "w")
    try:
        fcntl.flock(trava, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("Já tem um gerador rodando (do curso ou da Bíblia). Espere ele terminar e rode de novo.")

    SAIDA.mkdir(exist_ok=True); LISTAS.mkdir(parents=True, exist_ok=True)
    tarefas, vistos, caps = [], set(), 0
    for arq in sorted(MARCACAO.glob("*.json")):
        dados = json.loads(arq.read_text(encoding="utf-8"))
        vozes = vozes_do_capitulo(dados)
        lista = []
        for ver, f, texto in dados["trechos"]:
            t = limpar(texto)
            if not t:
                continue
            voz = vozes[f]; c = codigo(voz, t)
            lista.append([ver, f, c, t])   # o texto serve de reserva: sem gravação, o app lê com a voz do aparelho
            destino = SAIDA / f"{c}.mp3"
            if c not in vistos and not destino.exists():
                vistos.add(c); tarefas.append((t, voz, destino))
        nomes = {f: (FALANTES.get(f) or dados["novos"].get(f) or {}).get("nome", f) for f in vozes}
        (LISTAS / arq.name.split("-", 1)[1]).write_text(
            json.dumps({"livro": dados["livro"], "cap": dados["cap"], "falantes": nomes, "trechos": lista},
                       ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        caps += 1

    soma = {"chirp": 0, "wavenet": 0}
    for t, voz, _ in tarefas:
        soma[tipo(voz)] += len(t)
    print(f"Capítulos marcados: {caps} · áudios a gerar: {len(tarefas)}")
    print(f"Letras a gerar: personagens (Chirp) {soma['chirp']:,} · narrador (WaveNet) {soma['wavenet']:,}".replace(",", "."))
    if a.simular or not tarefas:
        return

    url = "https://texttospeech.googleapis.com/v1/text:synthesize?key=" + (Path.home() / ".evans-tts-chave").read_text().strip()
    uso, cont, erros = Uso(a.pagar), {"ok": 0, "cota": 0}, []

    def fazer(tarefa):
        t, voz, destino = tarefa
        if not uso.reservar(tipo(voz), len(t)):
            return "cota"
        try:
            sintetizar(url, t, voz, destino); return "ok"
        except Exception as e:
            uso.devolver(tipo(voz), len(t)); return f"erro: {e}"

    with ThreadPoolExecutor(a.paralelo) as ex:
        for n, r in enumerate(ex.map(fazer, tarefas), 1):
            if r in cont:
                cont[r] += 1
            else:
                erros.append(r)
            if n % 200 == 0 or n == len(tarefas):
                uso.salvar()
                print(f"  {n}/{len(tarefas)} · gerados {cont['ok']} · fora da cota {cont['cota']} · erros {len(erros)}", flush=True)
    uso.salvar()
    print(f"\nGerados agora: {cont['ok']}. Gasto do mês {uso.mes}: Chirp 3 HD {uso.atual['chirp']:,} · WaveNet {uso.atual['wavenet']:,}".replace(",", "."))
    if cont["cota"]:
        print(f"{cont['cota']} áudios ficaram para depois (cota grátis do mês). Rode de novo no dia 1º.")
    for e in erros[:10]:
        print("  ", e)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Amostra da Bíblia em áudio com vozes de personagens (Rute 1 e João 4).

Lê marcacao_amostra.json (quem fala em cada trecho), gera um MP3 por trecho com a voz
de cada personagem (Google Text-to-Speech) e monta ~/biblia-audio-amostra/index.html,
que toca o capítulo inteiro em sequência e destaca o trecho que está sendo lido.

O narrador é gerado em duas vozes (Chirp 3 HD e WaveNet) para você comparar e escolher.

Uso:  python3 ferramentas/audio-biblia/gerar_amostra.py
Chave: a mesma do curso, em ~/.evans-tts-chave (só a API Text-to-Speech).
"""
import base64, json, re, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

AQUI = Path(__file__).resolve().parent
SAIDA = Path.home() / "biblia-audio-amostra"
CHAVE = (Path.home() / ".evans-tts-chave").read_text().strip()
URL = "https://texttospeech.googleapis.com/v1/text:synthesize?key=" + CHAVE

# Voz de cada personagem (Chirp 3 HD, português do Brasil). Cada personagem principal tem voz própria.
VOZES = {
    "jesus":       "pt-BR-Chirp3-HD-Algieba",      # masculina, suave e serena (exclusiva de Jesus)
    "samaritana":  "pt-BR-Chirp3-HD-Erinome",      # feminina, clara
    "discipulos":  "pt-BR-Chirp3-HD-Achird",       # masculina, amigável
    "samaritanos": "pt-BR-Chirp3-HD-Umbriel",      # masculina
    "nobre":       "pt-BR-Chirp3-HD-Iapetus",      # masculina, firme
    "servos":      "pt-BR-Chirp3-HD-Puck",         # masculina
    "noemi":       "pt-BR-Chirp3-HD-Gacrux",       # feminina, madura (idosa)
    "rute":        "pt-BR-Chirp3-HD-Sulafat",      # feminina, calorosa
    "noras":       "pt-BR-Chirp3-HD-Leda",         # feminina, jovem
    "mulheres":    "pt-BR-Chirp3-HD-Zephyr",       # feminina
}
NARRADOR = {"chirp": "pt-BR-Chirp3-HD-Schedar", "wavenet": "pt-BR-Wavenet-B"}


def limpar(t):
    """Texto para a voz: tira os colchetes da Almeida e evita que leia SENHOR como sigla."""
    t = t.replace(" [-", "-").replace("d [a]", "da").replace("[", "").replace("]", "")
    t = t.replace("SENHOR", "Senhor")
    return re.sub(r"\s+", " ", t).strip()


def sintetizar(texto, voz, destino):
    if destino.exists():
        return 0
    corpo = {"input": {"text": texto},
             "voice": {"languageCode": "pt-BR", "name": voz},
             "audioConfig": {"audioEncoding": "MP3", "sampleRateHertz": 24000}}
    for tentativa in range(8):
        try:
            req = urllib.request.Request(URL, json.dumps(corpo).encode(), {"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                destino.write_bytes(base64.b64decode(json.load(r)["audioContent"]))
            return len(texto)
        except urllib.error.HTTPError as e:
            msg = e.read().decode(errors="replace")[:300]
            if e.code in (429, 500, 503) and tentativa < 7:
                time.sleep(min(60, 2 ** tentativa)); continue
            sys.exit(f"Erro do Google ({e.code}) na voz {voz}: {msg}")
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if tentativa < 7:
                time.sleep(min(60, 2 ** tentativa)); continue
            raise


def main():
    m = json.loads((AQUI / "marcacao_amostra.json").read_text(encoding="utf-8"))
    tarefas, caps = [], []
    for c in m["capitulos"]:
        pasta = SAIDA / f"{c['livro']}-{c['cap']}".replace("ã", "a").replace("João", "Joao")
        pasta.mkdir(parents=True, exist_ok=True)
        lista = []
        for n, (ver, quem, texto) in enumerate(c["trechos"]):
            t = limpar(texto)
            if quem == "narrador":
                arq = {k: f"{pasta.name}/{n:03d}-narrador-{k}.mp3" for k in NARRADOR}
                for k, voz in NARRADOR.items():
                    tarefas.append((t, voz, SAIDA / arq[k]))
            else:
                arq = {"chirp": f"{pasta.name}/{n:03d}-{quem}.mp3"}
                arq["wavenet"] = arq["chirp"]
                tarefas.append((t, VOZES[quem], SAIDA / arq["chirp"]))
            lista.append({"v": ver, "f": quem, "t": texto.replace("[", "").replace("]", ""), "a": arq})
        caps.append({"titulo": f"{c['livro']} {c['cap']}", "trechos": lista})

    total = sum(len(t) for t, _, d in tarefas if not d.exists())
    print(f"Trechos: {len(tarefas)} · letras a gerar: {total:,}".replace(",", "."))
    with ThreadPoolExecutor(4) as ex:
        feitos = list(ex.map(lambda a: sintetizar(*a), tarefas))
    print(f"Gerados agora: {sum(1 for x in feitos if x)} áudios ({sum(feitos):,} letras)".replace(",", "."))

    falantes = {k: v["nome"] for k, v in m["falantes"].items()}
    vozes = {**VOZES, "narrador": NARRADOR["chirp"] + " / " + NARRADOR["wavenet"]}
    html = PAGINA.replace("__DADOS__", json.dumps({"caps": caps, "falantes": falantes, "vozes": vozes}, ensure_ascii=False))
    (SAIDA / "index.html").write_text(html, encoding="utf-8")
    print(f"\n✓ Amostra pronta. Abra no navegador:\n  xdg-open {SAIDA / 'index.html'}")


PAGINA = r"""<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Amostra · Bíblia IA em áudio</title>
<style>
body{margin:0;background:#1a0f12;color:#f3e9dc;font:17px/1.6 Georgia,serif}
main{max-width:760px;margin:auto;padding:24px 18px 120px}
h1{font:600 22px system-ui;color:#e8c47a;margin:0 0 4px}.sub{font:14px system-ui;color:#b9a99a;margin-bottom:18px}
.bar{position:sticky;top:0;background:#1a0f12;padding:10px 0;display:flex;gap:8px;flex-wrap:wrap;z-index:2;border-bottom:1px solid #3a2228}
button,select{font:15px system-ui;background:#3a1a22;color:#f3e9dc;border:1px solid #6b3340;border-radius:8px;padding:8px 12px;cursor:pointer}
button.on{background:#8a2c3f}
h2{font:600 19px system-ui;color:#e8c47a;margin:26px 0 8px}
.tr{padding:2px 4px;border-radius:6px;cursor:pointer}.tr.agora{background:#5a2432;outline:2px solid #e8c47a}
.v{font:600 11px system-ui;color:#b9a99a;vertical-align:super;margin-right:2px}
.q{font:600 11px system-ui;border-radius:5px;padding:0 5px;margin-right:4px}
.F{color:#ffd1e0}.F .q{background:#7a2d4d}.M{color:#cfe3ff}.M .q{background:#2d4a7a}.N{color:#f3e9dc}.N .q{display:none}
.jesus{color:#ffe08a}.jesus .q{background:#8a6a1a}
.leg{font:13px system-ui;color:#b9a99a;margin-top:30px;line-height:1.8}
</style></head><body><main>
<h1>Bíblia IA · amostra em áudio</h1>
<div class="sub">Cada personagem com a sua voz: homem com voz de homem, mulher com voz de mulher, e Jesus com voz própria. Toque num trecho para ouvir a partir dele.</div>
<div class="bar"><select id="cap"></select><button id="play">▶ Ouvir</button><button id="stop">■ Parar</button>
<button id="nC" class="on">Narrador: voz 1</button><button id="nW">Narrador: voz 2</button></div>
<div id="texto"></div><div class="leg" id="leg"></div></main>
<script>
const D=__DADOS__, G={narrador:"N",jesus:"jesus",samaritana:"F",noemi:"F",rute:"F",noras:"F",mulheres:"F"};
let cap=0,i=-1,narr="chirp";const au=new Audio();
const sel=document.getElementById("cap");D.caps.forEach((c,k)=>sel.add(new Option(c.titulo,k)));
function desenhar(){const c=D.caps[cap];let h="<h2>"+c.titulo+"</h2><p>",ult=0;
 c.trechos.forEach((t,k)=>{const g=G[t.f]||"M";h+=`<span class="tr ${g}" data-k="${k}">${t.v!==ult?`<span class="v">${t.v}</span>`:""}<span class="q">${D.falantes[t.f]}</span>${t.t}</span> `;ult=t.v});
 document.getElementById("texto").innerHTML=h+"</p>";
 document.querySelectorAll(".tr").forEach(e=>e.onclick=()=>tocar(+e.dataset.k));
 document.getElementById("leg").innerHTML="<b>Vozes:</b><br>"+Object.entries(D.vozes).map(([k,v])=>D.falantes[k]+": "+v).join("<br>")}
function marcar(){document.querySelectorAll(".tr").forEach(e=>e.classList.toggle("agora",+e.dataset.k===i));
 const a=document.querySelector(".tr.agora");if(a)a.scrollIntoView({block:"center",behavior:"smooth"})}
function tocar(k){const c=D.caps[cap];if(k>=c.trechos.length){i=-1;marcar();return}i=k;marcar();
 au.src=c.trechos[k].a[narr];au.play()}
au.onended=()=>tocar(i+1);
document.getElementById("play").onclick=()=>tocar(i<0?0:i);
document.getElementById("stop").onclick=()=>{au.pause();};
sel.onchange=()=>{au.pause();cap=+sel.value;i=-1;desenhar()};
for(const [id,k] of [["nC","chirp"],["nW","wavenet"]])document.getElementById(id).onclick=()=>{narr=k;
 document.getElementById("nC").classList.toggle("on",k==="chirp");document.getElementById("nW").classList.toggle("on",k==="wavenet")};
desenhar();
</script></body></html>"""

if __name__ == "__main__":
    main()

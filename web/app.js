// Bíblia IA: leitura completa, planos de leitura e busca híbrida com IA no aparelho.
// A busca segue a mesma lógica do biblia_busca.py (BM25 em 3 níveis + embeddings E5 + RRF).

// Autor e apoio ao projeto. A chave Pix vem da compilação (segredo PIX_CHAVE do GitHub, gravado
// no config.js); sem ela o cartão de apoio não aparece. Versão da Play Store: config { apoio: false }.
const CFG = window.BIBLIA_CONFIG || {};
// Versão da Play Store (config { loja: "play" }): sem Pix (regra de pagamentos da loja) e sem baixar APK por fora (a loja atualiza).
const LOJA = CFG.loja === "play";
const APOIO = { autor: "Evangelista PS", pix: CFG.pix || "", mostrar: CFG.apoio !== false && !!CFG.pix && !LOJA };
// Onde o app está rodando: APK (Capacitor), Windows/Linux (Electron) ou navegador/site
const NATIVO = !!window.Capacitor?.isNativePlatform?.();
const DESKTOP = /Electron/i.test(navigator.userAgent);
const INSTALADO = NATIVO || DESKTOP;   // tudo já vem dentro do app: não precisa do botão "Baixar"
const ANDROID = NATIVO && window.Capacitor?.getPlatform?.() === "android";
// Armazenamento do Android que o widget "Versículo do dia" também lê (SharedPreferences "CapacitorStorage")
const PREFS = NATIVO ? window.Capacitor?.Plugins?.Preferences : null;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const semAcento = (s) => s.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();
const tokens = (s) => s.match(/[\p{L}\p{N}_]+/gu) || [];
const limpar = (s) => s.replace(/[[\]]/g, "");
const italico = (s) => esc(s).replace(/\[([^\]]*)\]/g, "<i>$1</i>");

let B;                      // biblia.json
let N = 0;                  // nº de versículos
let LV, CP, VS;             // livro / capítulo / versículo de cada índice
let CAPS = [];              // capítulos em ordem: {b, c, ini, fim, chars, palavras}
let capId = [];             // capId[b][c-1] -> índice em CAPS
let EMB = null;             // Int8Array N × dims
let IDX = null;             // índice de palavras (BM25) da versão atual
const IDXS = {};            // índices por versão
const VER = {};             // versões carregadas: id -> {sigla, nome, idioma, textos}
const STOP_IDIOMA = {       // palavras muito comuns, por idioma (as do português vêm do biblia.json)
  en: "the and of to in a that is for it he his unto i be with they not all them him shall was which my me but ye you this from on as by are have thou thee thy there their what who how does do did say says said verse verses bible passage about",
  es: "el la los las de del y que en a un una por con para se su sus lo al no es mi me te como sobre mas o versiculo biblia dice",
  fr: "le la les de des du et que qui en a un une par pour sur se sa son ses ne pas il elle est au aux dans ce cette je tu nous vous l d qu s n verset bible",
};
const estado = { modo: "hibrido", embed: null, view: null, cap: 0, plano: null, semDe: null, ultima: "" };

// ============================================================ armazenamento local
const CHAVE = "biblia-ia-v1";
let S = { cap: 0, fonte: 19, planos: {} };
try { Object.assign(S, JSON.parse(localStorage.getItem(CHAVE) || "{}")); } catch {}
const salvar = () => { try { localStorage.setItem(CHAVE, JSON.stringify(S)); } catch {} };

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2200);
}

// ============================================================ dados
function prepararTexto() {
  N = B.textos.length;
  LV = new Uint8Array(N); CP = new Uint16Array(N); VS = new Uint16Array(N);
  let i = 0;
  B.livros.forEach((lv, b) => {
    capId[b] = [];
    lv.caps.forEach((n, c) => {
      const ini = i; let chars = 0, palavras = 0;
      for (let v = 1; v <= n; v++, i++) {
        LV[i] = b; CP[i] = c + 1; VS[i] = v;
        chars += B.textos[i].length; palavras += B.textos[i].split(" ").length;
      }
      capId[b][c] = CAPS.length;
      CAPS.push({ b, c: c + 1, ini, fim: i, chars, palavras });
    });
  });
  B.alias = {};
  B.livros.forEach((lv) => {
    B.alias[semAcento(lv.nome).replace(/ /g, "")] = lv.nome;
    for (const a of lv.abrevs) B.alias[a] = lv.nome;
  });
  Object.assign(B.alias, B.alias_extra);
  B.livroIdx = Object.fromEntries(B.livros.map((l, b) => [l.nome, b]));
  B.stop = new Set(B.stopwords);
}
const versaoAtual = () => VER[S.versao] || VER.almeida;
const txt = (i) => { const t = versaoAtual().textos[i]; return t ?? null; };
const txtOu = (i) => txt(i) ?? B.textos[i];
const capSemTexto = (id) => { for (let i = CAPS[id].ini; i < CAPS[id].fim; i++) if (txt(i) != null) return false; return true; };
async function carregarVersao(id) {
  if (VER[id]) return VER[id];
  const info = B.versoes.find((v) => v.id === id);
  if (!info) throw new Error("versão desconhecida: " + id);
  const r = await fetch(`versoes/${id}.json`);
  if (!r.ok) throw new Error(`versoes/${id}.json: ${r.status}`);
  const d = await r.json();
  return (VER[id] = { ...info, textos: d.textos, atribuicao: d.atribuicao });
}
async function trocarVersao(id) {
  try { await carregarVersao(id); } catch (e) { return toast("Não consegui abrir a versão: " + e.message); }
  S.versao = id; salvar();
  IDX = null;
  pararAudio();
  const y = window.scrollY;
  abrirCapitulo(estado.cap, null, false); window.scrollTo(0, y);
  $("#btnVersao").textContent = versaoAtual().sigla;
  if (estado.vdia) atualizarVdia(); // versículo do dia (e widget) na versão escolhida
  if (estado.view === "buscar") estado.semDe !== null ? mostrarSemelhantes(estado.semDe) : executarBusca();
}
const nomeCap = (id) => `${B.livros[CAPS[id].b].nome} ${CAPS[id].c}`;
const refDe = (i) => `${B.livros[LV[i]].nome} ${CP[i]}:${VS[i]}`;

function prepararIndice(v = versaoAtual()) {
  if (v === versaoAtual() && IDX) return IDX;
  if (IDXS[v.id]) return v === versaoAtual() ? (IDX = IDXS[v.id]) : IDXS[v.id];
  const post = new Map(), len = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    if (v.textos[i] == null) continue;
    const tk = tokens(semAcento(limpar(v.textos[i])));
    len[i] = tk.length;
    const tf = new Map();
    for (const t of tk) tf.set(t, (tf.get(t) || 0) + 1);
    for (const [t, f] of tf) {
      let p = post.get(t);
      if (!p) post.set(t, (p = []));
      p.push(i, f);
    }
  }
  let soma = 0; for (let i = 0; i < N; i++) soma += len[i];
  const vocab = [...post.keys()].sort();
  const pt = v.idioma === "pt";
  const idx = { post, len, avgdl: soma / N, vocab, vocabSet: new Set(vocab), textos: v.textos, versao: v,
    stop: pt ? B.stop : new Set(tokens(semAcento(STOP_IDIOMA[v.idioma] || ""))), sinonimos: pt ? B.sinonimos : {} };
  IDXS[v.id] = idx;
  if (v === versaoAtual()) IDX = idx;
  return idx;
}

// ============================================================ similaridade de palavras (como o difflib)
function blocos(a, b) {
  if (!a.length || !b.length) return 0;
  let best = 0, bi = 0, bj = 0;
  const prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : 0;
      if (prev[j] > best) { best = prev[j]; bi = i - best; bj = j - best; }
      diag = tmp;
    }
  }
  if (!best) return 0;
  return best + blocos(a.slice(0, bi), b.slice(0, bj)) + blocos(a.slice(bi + best), b.slice(bj + best));
}
function parecidos(t, lista, n, corte) {
  const out = [];
  for (const w of lista) {
    if ((2 * Math.min(t.length, w.length)) / (t.length + w.length) < corte) continue;
    const r = (2 * blocos(t, w)) / (t.length + w.length);
    if (r >= corte) out.push([r, w]);
  }
  return out.sort((x, y) => y[0] - x[0]).slice(0, n).map((x) => x[1]);
}

// ============================================================ referência "jo 3 16"
const REF = /^\s*([1-3]?)\s*([a-zA-ZÀ-ÿ]+)\.?\s+(\d{1,3})(?:\s*[:.,\s]\s*(\d{1,3})(?:\s*-\s*(\d{1,3}))?)?\s*$/;
function referencia(q) {
  const m = q.match(REF);
  if (!m) return null;
  const chave = (m[1] || "") + semAcento(m[2]);
  let livro = B.alias[chave];
  if (!livro) {
    const p = parecidos(chave, Object.keys(B.alias), 1, 0.8);
    if (!p.length) return null;
    livro = B.alias[p[0]];
  }
  const b = B.livroIdx[livro], c = +m[3];
  const id = capId[b]?.[c - 1];
  if (id === undefined) return [];
  const v1 = m[4] ? +m[4] : null, v2 = m[5] ? +m[5] : v1;
  const out = [];
  for (let i = CAPS[id].ini; i < CAPS[id].fim; i++) if (v1 === null || (VS[i] >= v1 && VS[i] <= v2)) out.push(i);
  return out;
}

// ============================================================ busca por palavra (3 níveis)
function analisar(q, X = IDX) {
  const { vocabSet, vocab, stop, sinonimos } = X;
  const termos = [], corr = {}, grupos = [];
  for (const t of tokens(semAcento(q))) {
    if (stop.has(t) || t.length < 2) continue;
    let grupo = [];
    if (sinonimos[t]) {
      const extra = sinonimos[t].flatMap((f) => f.split(" ")).filter((w) => vocabSet.has(w) && !stop.has(w));
      if (extra.length) { corr[t] = extra; grupo.push(...extra); }
      if (vocabSet.has(t)) grupo.push(t);
    } else if (!vocabSet.has(t) && t.length >= 5) {
      const p = parecidos(t, vocab, 3, 0.8);
      if (p.length) corr[t] = p;
      grupo.push(...(p.length ? p : [t]));
    } else grupo.push(t);
    if (grupo.length) { grupos.push(grupo); termos.push(...grupo); }
  }
  return { termos: [...new Set(termos)], corr, grupos };
}

function formas(t, X) { // termo com 5+ letras vale como prefixo (igual ao FTS5 "t"*)
  const { vocab, vocabSet } = X;
  if (t.length < 5) return vocabSet.has(t) ? [t] : [];
  let lo = 0, hi = vocab.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (vocab[m] < t) lo = m + 1; else hi = m; }
  const out = [];
  for (let i = lo; i < vocab.length && vocab[i].startsWith(t); i++) out.push(vocab[i]);
  return out;
}

function docsDoTermo(t, X) { // Map doc -> tf (somando as formas do prefixo)
  const m = new Map();
  for (const w of formas(t, X)) {
    const p = X.post.get(w);
    for (let k = 0; k < p.length; k += 2) m.set(p[k], (m.get(p[k]) || 0) + p[k + 1]);
  }
  return m;
}

function bm25(termos, grupos, frase, n, X = IDX) {
  const { len, avgdl } = X, k1 = 1.2, b = 0.75;
  const porTermo = new Map(termos.map((t) => [t, docsDoTermo(t, X)]));
  const score = new Map();
  for (const docs of porTermo.values()) {
    const idf = Math.log((N - docs.size + 0.5) / (docs.size + 0.5) + 1);
    for (const [d, tf] of docs) score.set(d, (score.get(d) || 0) + (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len[d]) / avgdl)));
  }
  const ordenar = (ids) => ids.sort((x, y) => score.get(y) - score.get(x) || x - y);
  const niveis = [];
  // nível 1: frase exata
  const ft = tokens(semAcento(frase)); // frase exata: todas as palavras, até "o" e "é"
  let achouFrase = false;
  if (ft.length >= 2 && ft.every((t) => X.post.has(t))) {
    let cand = null;
    for (const t of ft) {
      const p = X.post.get(t), s = new Set();
      for (let k = 0; k < p.length; k += 2) if (!cand || cand.has(p[k])) s.add(p[k]);
      cand = s;
    }
    const hits = [...cand].filter((d) => {
      const tk = tokens(semAcento(limpar(X.textos[d])));
      for (let i = 0; i + ft.length <= tk.length; i++) if (ft.every((t, j) => tk[i + j] === t)) return true;
      return false;
    });
    if (hits.length) { achouFrase = true; niveis.push(hits.sort((x, y) => (score.get(y) || 0) - (score.get(x) || 0) || x - y)); }
  }
  // nível 2: todas as palavras (uma alternativa de cada grupo)
  if (grupos.length >= 2) {
    const tem = (d, g) => g.some((t) => porTermo.get(t)?.has(d));
    niveis.push(ordenar([...score.keys()].filter((d) => grupos.every((g) => tem(d, g)))));
  }
  // nível 3: qualquer palavra
  niveis.push(ordenar([...score.keys()]));
  const out = [], vistos = new Set();
  for (const nv of niveis) for (const d of nv) {
    if (out.length >= n) break;
    if (!vistos.has(d)) { vistos.add(d); out.push(d); }
  }
  return { ids: out, achouFrase };
}

// ============================================================ busca por sentido
function topN(score, n, excluir) {
  const ids = [];
  for (let i = 0; i < score.length; i++) if (!excluir || !excluir(i)) ids.push(i);
  ids.sort((x, y) => score[y] - score[x]);
  return ids.slice(0, n);
}
function produto(v) { // v: vetor da consulta (Float32 ou Int8)
  const dim = B.dims, s = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let acc = 0; const o = i * dim;
    for (let j = 0; j < dim; j++) acc += EMB[o + j] * v[j];
    s[i] = acc;
  }
  return s;
}

function fundir(listas, pesos, k) {
  const fus = new Map();
  for (const [nome, ids] of Object.entries(listas)) ids.forEach((i, p) => {
    if (!fus.has(i)) fus.set(i, { i, score: 0, fontes: {} });
    const r = fus.get(i);
    r.score += pesos[nome] / (B.rrf_k + p + 1);
    r.fontes[nome === "bm25pt" ? "bm25" : nome] = Math.min(r.fontes[nome === "bm25pt" ? "bm25" : nome] || 1e9, p + 1);
  });
  return [...fus.values()].sort((a, b) => b.score - a.score).slice(0, k);
}

// ============================================================ passagens conhecidas (temas.json)
// "a Parábola das Dez Virgens", "Davi e Golias", "santa ceia": quando a pergunta cita uma passagem
// conhecida pelo nome, ela vem primeiro (lista em temas_lista.txt, gerada pelo preparar_temas.py).
let TEMAS = null, temasCarregando = null;
const PARADA_TEMA = new Set(("a o as os um uma uns umas de da do das dos e em no na nos nas ao aos que sobre para com por pelo pela " +
  "quando onde qual quem como historia parabola passagem texto relato versiculo versiculos capitulo biblia conta fala diz mostra " +
  "explique explica explicar significado me mim quero ver ler leia nao tenha tenho ter estou estar sinto sentir muito muita " +
  "meu minha preciso ajuda versiculo versiculos fale falando palavra").split(" "));
function tokensTema(s) {
  return tokens(semAcento(String(s).toLowerCase())).filter((t) => !PARADA_TEMA.has(t))
    .map((t) => (t.length > 3 ? t.replace(/s$/, "") : t)).filter((t) => t && !PARADA_TEMA.has(t));
}
const mesmaPalavra = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && Math.abs(a.length - b.length) <= 2 && (a.startsWith(b) || b.startsWith(a)));
function carregarTemas() {
  if (TEMAS) return Promise.resolve(TEMAS);
  return (temasCarregando ||= (async () => {
    try { TEMAS = (await (await fetch("temas.json")).json()).map((x) => ({ ...x, al: x.a.map(tokensTema).filter((v) => v.length) })); }
    catch (e) { console.error(e); TEMAS = []; }
    return TEMAS;
  })());
}
function acharTema(q) {
  if (!TEMAS || !TEMAS.length) return null;
  const Q = tokensTema(q);
  if (!Q.length || Q.length > 8) return null;
  let melhor = null;
  for (const tema of TEMAS) for (const A of tema.al) {
    if (!A.every((a) => Q.some((x) => mesmaPalavra(a, x)))) continue;       // todas as palavras do nome estão na pergunta
    const cobre = Q.filter((x) => A.some((a) => mesmaPalavra(a, x))).length / Q.length;
    if (cobre < 0.5) continue;                                                // e o nome é a maior parte da pergunta
    const s = A.length + cobre;
    // nome de uma palavra só ("paz") no meio de outra pergunta ("príncipe da paz"): só ajuda, não manda
    if (!melhor || s > melhor.s) melhor = { tema, s, forte: A.length >= 2 || cobre === 1 };
  }
  return melhor ? { ...melhor.tema, forte: melhor.forte } : null;
}
function versosDoTema(tema) { // a passagem principal inteira (até 15) e o começo das paralelas
  const out = [];
  tema.r.forEach(([a, b], k) => { const lim = k === 0 ? 15 : 4; for (let i = a; i <= b && i < a + lim; i++) out.push(i); });
  return out;
}

async function buscar(q, k = 20) {
  prepararIndice();
  const outra = versaoAtual().id !== "almeida";
  const ref = referencia(q);
  if (ref && ref.length) return { res: ref.map((i) => ({ i, fontes: { ref: 1 } })), corr: {} };
  const { termos, corr, grupos } = analisar(q);
  const qSem = q + (Object.keys(corr).length ? " " + Object.values(corr).flat().join(" ") : "");
  const n = Math.max(k * 3, 50), listas = {}, pesos = { ...B.pesos };
  await carregarTemas();
  const tema = window.__semTema ? null : acharTema(q);
  if (tema) { listas.tema = versosDoTema(tema); pesos.tema = tema.forte ? 4 : 1.2; }
  const usaSem = estado.modo !== "bm25" && estado.embed && EMB;
  if (estado.modo !== "sem" || !usaSem) {
    const r = bm25(termos, grupos, q, n);
    listas.bm25 = r.ids;
    if (r.achouFrase) pesos.bm25 = Math.max(pesos.bm25, 2.0); // frase exata: confiar mais na palavra
    if (outra) { // lendo em outra língua: também procura as palavras na Almeida (pergunta em português)
      const XA = prepararIndice(VER.almeida), a = analisar(q, XA), ra = bm25(a.termos, a.grupos, q, n, XA);
      listas.bm25pt = ra.ids; pesos.bm25pt = ra.achouFrase ? 2.0 : pesos.bm25;
      for (const [w, c] of Object.entries(a.corr)) corr[w] = corr[w] || c;
    }
  }
  if (usaSem) {
    listas.sem = topN(produto(await estado.embed(qSem)), n);
  }
  return { res: fundir(listas, pesos, k), corr, tema, semIA: !usaSem && estado.modo !== "bm25" };
}

// Passagens semelhantes: usa o embedding já guardado do versículo (não precisa do modelo).
function semelhantes(i, k = 20) {
  prepararIndice();
  const b = LV[i], c = CP[i];
  const fora = (j) => LV[j] === b && CP[j] === c; // tira o próprio capítulo
  const listas = {};
  if (EMB) listas.sem = topN(produto(EMB.subarray(i * B.dims, (i + 1) * B.dims)), 60, fora);
  const { termos } = analisar(limpar(txtOu(i)));
  listas.bm25 = bm25(termos, [], "", 120).ids.filter((j) => !fora(j)).slice(0, 60);
  return fundir(listas, { bm25: 0.5, sem: 1.0 }, k);
}

// ============================================================ LEITOR
function abrirCapitulo(id, destaque = null, salvarPos = true) {
  id = Math.max(0, Math.min(CAPS.length - 1, id));
  if (!voz.avancando) pararAudio(); // o usuário trocou de capítulo: para a leitura em voz alta
  sairSelecao();
  estado.cap = id;
  const C = CAPS[id], lv = B.livros[C.b];
  $("#btnRef").textContent = nomeCap(id);
  let h = `<h2>${esc(lv.nome)} ${C.c}</h2><p class="sub">${lv.caps.length > 1 ? `Capítulo ${C.c} de ${lv.caps.length}` : "Capítulo único"} · ${Math.max(1, Math.round(C.palavras / 200))} min de leitura</p>`;
  const V = versaoAtual();
  let semCap = true;
  for (let i = C.ini; i < C.fim; i++) if (txt(i) != null) { semCap = false; break; }
  if (semCap) h += `<p class="aviso-v">${esc(V.sigla)} tem só o ${V.testamento === "at" ? "Antigo" : "Novo"} Testamento. Mostrando a Almeida neste capítulo.</p>`;
  const rtl = !semCap && V.idioma === "he";
  h += `<div class="texto" ${rtl ? 'dir="rtl" lang="he"' : V.idioma === "el" && !semCap ? 'lang="el"' : ""}>`;
  for (let i = C.ini; i < C.fim; i++) {
    const t = semCap ? B.textos[i] : txt(i);
    if (t == null) continue; // versículo que esta versão junta ao vizinho
    h += `<p class="vs" id="v${VS[i]}" data-i="${i}" tabindex="0"><sup>${VS[i]}</sup>${italico(t)}</p>`;
  }
  h += `</div>`;
  $("#capitulo").innerHTML = h;
  if (salvarPos && !estado.plano) { S.cap = id; salvar(); }
  if (salvarPos) registrarLeitura(id, destaque);
  atualizarNavCap();
  if (destaque !== null) {
    const el = $("#v" + VS[destaque]);
    requestAnimationFrame(() => { el.scrollIntoView({ block: "center" }); el.classList.add("destaque"); setTimeout(() => el.classList.remove("destaque"), 2500); });
  } else window.scrollTo(0, 0);
}

function atualizarNavCap() {
  const p = estado.plano;
  $("#planoBarra").hidden = !p;
  vdiaVisivel();
  if (!p) {
    $("#ant").disabled = estado.cap === 0;
    $("#ant").textContent = "‹ Anterior";
    $("#prox").disabled = estado.cap === CAPS.length - 1;
    $("#prox").textContent = "Próximo ›";
    return;
  }
  const P = PLANOS.find((x) => x.id === p.id);
  const ult = p.pos === p.fila.length - 1;
  $("#planoTxt").textContent = P.dias
    ? `${P.nome} · Dia ${p.dia + 1} · capítulo ${p.pos + 1} de ${p.fila.length}`
    : `${P.nome} · ${nomeCap(p.fila[0])}`;
  $("#ant").disabled = p.pos === 0;
  $("#ant").textContent = "‹ Anterior";
  $("#prox").disabled = false;
  $("#prox").textContent = ult ? (P.dias ? `✓ Concluir dia ${p.dia + 1}` : "✓ Lido, próximo capítulo") : "Próximo do plano ›";
}

function navegar(delta) {
  const p = estado.plano;
  if (!p) return abrirCapitulo(estado.cap + delta);
  if (delta < 0) { p.pos--; return abrirCapitulo(p.fila[p.pos]); }
  if (p.pos < p.fila.length - 1) { p.pos++; return abrirCapitulo(p.fila[p.pos]); }
  concluirDiaPlano();
}

// ---------- seletor de livro / capítulo
function abrirSeletor(b = null) {
  const atualB = CAPS[estado.cap].b;
  if (b === null) {
    $("#selTitulo").textContent = "Escolha o livro";
    const bt = (i) => `<button type="button" data-b="${i}" class="${i === atualB ? "atual" : ""}">${esc(B.livros[i].nome)}</button>`;
    const grade = (ids) => `<div class="grade">${ids.map(bt).join("")}</div>`;
    const judaica = S.ordem === "judaica";
    const at = judaica
      ? `<p class="secao">Torá (Lei)</p>${grade(TANAKH.tora)}<p class="secao">Neviim (Profetas)</p>${grade(TANAKH.neviim)}<p class="secao">Ketuvim (Escritos)</p>${grade(TANAKH.ketuvim)}`
      : `<p class="secao">Antigo Testamento</p>${grade([...Array(39).keys()])}`;
    $("#selConteudo").innerHTML =
      `<div class="ordem" role="group" aria-label="Ordem dos livros"><button type="button" data-ordem="crista" aria-pressed="${!judaica}">Ordem cristã</button><button type="button" data-ordem="judaica" aria-pressed="${judaica}">Ordem judaica (Tanakh)</button></div>` +
      at + `<p class="secao">${judaica ? "Brit Hadashá (Novo Testamento)" : "Novo Testamento"}</p>${grade([...Array(27).keys()].map((i) => i + 39))}` +
      `<details class="sobre"><summary>Sobre o texto</summary><pre>${esc(B.atribuicao)}</pre></details>`;
  } else {
    $("#selTitulo").textContent = B.livros[b].nome;
    $("#selConteudo").innerHTML = `<button type="button" class="voltarLivros" data-livros="1">‹ Todos os livros</button><p class="secao">Capítulos</p><div class="grade caps">${B.livros[b].caps
      .map((_, c) => `<button type="button" data-id="${capId[b][c]}" class="${capId[b][c] === estado.cap ? "atual" : ""}">${c + 1}</button>`).join("")}</div>`;
  }
  $("#seletor").scrollTop = 0;
  if ($("#seletor").hidden) { $("#seletor").hidden = false; history.pushState({ v: estado.view, ov: "seletor" }, ""); }
}

const NOME_IDIOMA = { pt: "Português", en: "Inglês", es: "Espanhol", fr: "Francês", he: "Hebraico", el: "Grego" };
// ---------- folha genérica (versões, comparar)
function abrirFolha2(html) {
  $("#folha2").innerHTML = html;
  $("#fundo").hidden = $("#folha2").hidden = false;
  history.pushState({ v: estado.view, ov: "folha2" }, "");
}
function htmlVersoes() {
  return `<strong>Versão e letra</strong><div class="listaV">${B.versoes.map((v) =>
    `<button type="button" class="opV ${v.id === versaoAtual().id ? "atual" : ""}" data-versao="${v.id}"><b>${esc(v.sigla)}</b> ${esc(v.nome)}<small>${esc(NOME_IDIOMA[v.idioma] || v.idioma)}${v.testamento === "at" ? " · só Antigo Testamento" : v.testamento === "nt" ? " · só Novo Testamento" : ""}</small></button>`).join("")}</div>
    <div class="fontes2"><span>Tamanho da letra</span><button type="button" data-fonte="-1" aria-label="Diminuir letra">A−</button><button type="button" data-fonte="1" aria-label="Aumentar letra">A+</button></div>
    <button type="button" class="btn sec" data-fechar="1">Fechar</button>`;
}
async function compararVersoes(i) {
  abrirFolha2(`<strong>${esc(refDe(i))} em todas as versões</strong><p class="mut">Carregando…</p>`);
  const vs = [];
  for (const v of B.versoes) { try { vs.push(await carregarVersao(v.id)); } catch {} }
  if ($("#folha2").hidden) return;
  $("#folha2").innerHTML = `<strong>${esc(refDe(i))} em todas as versões</strong><div class="comp">${vs.map((v) =>
    `<div><span class="tag">${esc(v.sigla)}</span><p ${v.idioma === "he" && v.textos[i] != null ? 'dir="rtl" lang="he"' : ""}>${v.textos[i] == null
      ? `<i>${(v.testamento === "at" && LV[i] >= 39) || (v.testamento === "nt" && LV[i] < 39) ? "(esta versão não tem este Testamento)" : "(unido ao versículo vizinho nesta versão)"}</i>`
      : italico(v.textos[i])}</p></div>`).join("")}</div>
    <button type="button" class="btn sec" data-fechar="1">Fechar</button>`;
}

// Ordem dos livros na Bíblia hebraica (índices da ordem cristã)
const TANAKH = {
  tora: [0, 1, 2, 3, 4],
  neviim: [5, 6, 8, 9, 10, 11, 22, 23, 25, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38],
  ketuvim: [18, 19, 17, 21, 7, 24, 20, 16, 26, 14, 15, 12, 13],
};

// ---------- folha de ações do versículo
let folhaI = null;
function abrirFolha(i) {
  folhaI = i;
  registrarInteresse(i);
  $("#folhaRef").textContent = refDe(i);
  $("#folhaTxt").innerHTML = italico(txtOu(i));
  $("#fundo").hidden = $("#folha").hidden = false;
  history.pushState({ v: estado.view, ov: "folha" }, "");
}
// ---------- selecionar vários versículos (para compartilhar ou copiar juntos)
const MV_MAX = 10;
const mv = { ativo: false, is: new Set() };
function mvAtualizar() {
  const n = mv.is.size;
  $("#mvQtd").textContent = n === 1 ? "1 versículo" : `${n} versículos`;
  $("#mvRef").textContent = n ? refDeLista([...mv.is]) : "";
  document.querySelectorAll("#capitulo .vs").forEach((p) => {
    const on = mv.is.has(+p.dataset.i);
    p.classList.toggle("sel", on); if (mv.ativo) p.setAttribute("aria-pressed", on); else p.removeAttribute("aria-pressed");
  });
}
function entrarSelecao(i) {
  mv.ativo = true; mv.is = new Set([i]);
  $("#mvBarra").hidden = false; document.body.classList.add("selecionando");
  mvAtualizar();
  toast(`${matchMedia("(pointer:fine)").matches ? "Clique" : "Toque"} nos outros versículos para juntar`);
}
function sairSelecao() {
  if (!mv.ativo) return;
  mv.ativo = false; mv.is.clear();
  $("#mvBarra").hidden = true; document.body.classList.remove("selecionando");
  mvAtualizar();
}
function alternarSelecao(i) {
  if (mv.is.has(i)) mv.is.delete(i);
  else if (mv.is.size >= MV_MAX) return toast(`Dá para juntar até ${MV_MAX} versículos de uma vez`);
  else mv.is.add(i);
  if (!mv.is.size) return fecharSelecao();
  mvAtualizar();
}
function fecharSelecao() { if (history.state?.ov === "mv") history.back(); else sairSelecao(); }

function fecharOverlays() { $("#seletor").hidden = $("#folha").hidden = $("#folha2").hidden = $("#fundo").hidden = true; }

async function copiar(texto) {
  try { await navigator.clipboard.writeText(texto); return true; } catch {}
  const ta = document.createElement("textarea"); ta.value = texto; document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand("copy"); } catch {}
  ta.remove(); return ok;
}

// ============================================================ BUSCA (interface)
function renderResultados({ res, corr, semIA, tema }, ms) {
  const info = [];
  if (corr && Object.keys(corr).length)
    info.push("expandido: " + Object.entries(corr).map(([a, b]) => `<b>${esc(a)}</b> → ${esc(b.join(", "))}`).join("; "));
  info.push(`${res.length} resultado(s) em ${ms.toFixed(0)} ms` + (versaoAtual().id !== "almeida" ? ` · texto da ${esc(versaoAtual().sigla)}` : ""));
  if (semIA) info.push("IA ainda carregando: só palavras");
  $("#info").innerHTML = info.join(" · ");
  if (res.length && res[0].fontes.ref) {
    const i = res[0].i, id = capId[LV[i]][CP[i] - 1];
    const alvo = res.length === CAPS[id].fim - CAPS[id].ini ? nomeCap(id) : (res.length === 1 ? refDe(i) : `${refDe(i)}-${VS[res[res.length - 1].i]}`);
    $("#origem").innerHTML = `<button type="button" class="abrir" data-abrir="${i}">📖 Abrir ${esc(alvo)} no leitor</button>`;
  }
  if (tema && tema.forte) { // passagem conhecida pelo nome: atalho para ler o trecho inteiro
    $("#origem").innerHTML = `<button type="button" class="abrir" data-abrir="${tema.r[0][0]}">📖 ${esc(tema.n)} · ${esc(refDe(tema.r[0][0]))}${tema.r[0][1] > tema.r[0][0] && CP[tema.r[0][1]] === CP[tema.r[0][0]] ? "-" + VS[tema.r[0][1]] : ""} · ler a passagem</button>`;
  }
  $("#lista").innerHTML = res.length ? res.map(({ i, fontes }) => {
    const tags = [];
    if (fontes.ref) tags.push(`<span class="tag">referência</span>`);
    if (fontes.tema) tags.push(`<span class="tag">passagem</span>`);
    if (fontes.bm25) tags.push(`<span class="tag p">palavra #${fontes.bm25}</span>`);
    if (fontes.sem) tags.push(`<span class="tag s">sentido #${fontes.sem}</span>`);
    return `<li class="res" data-i="${i}" tabindex="0"><div class="ref"><strong>${esc(refDe(i))}</strong>${tags.join("")}</div>
      <p class="txt">${italico(txtOu(i))}</p>
      <div class="acoes"><button type="button" class="sem" data-sem="${i}" aria-label="Passagens semelhantes a ${esc(refDe(i))}">≈ passagens semelhantes</button></div></li>`;
  }).join("") : `<li class="vazio">Nada encontrado. Tente outras palavras.</li>`;
}

async function executarBusca() {
  const q = $("#q").value.trim();
  estado.ultima = q; estado.semDe = null; $("#origem").innerHTML = "";
  if (!q) { $("#info").textContent = ""; $("#lista").innerHTML = `<li class="vazio">Digite uma palavra, um tema ou uma referência.</li>`; return; }
  const t = performance.now();
  try {
    const r = await buscar(q);
    if (q === estado.ultima) renderResultados(r, performance.now() - t);
  } catch (e) { console.error(e); $("#info").textContent = "Erro na busca: " + e.message; }
}

function mostrarSemelhantes(i) {
  estado.semDe = i; estado.ultima = "";
  registrarInteresse(i);
  const t = performance.now();
  const res = semelhantes(i);
  $("#origem").innerHTML = `<div class="origem"><span class="tag">passagens semelhantes a</span><br><strong>${esc(refDe(i))}</strong><p>${italico(txtOu(i))}</p></div>`;
  renderResultados({ res, corr: {}, semIA: !EMB }, performance.now() - t);
  if (!EMB) $("#info").innerHTML += " · dados da IA ainda carregando: só palavras";
  ir("buscar"); window.scrollTo(0, 0);
}

// ============================================================ PLANOS
const PLANOS = [
  { id: "livre", nome: "Gênesis ao Apocalipse", desc: "Leitura diária no seu ritmo, capítulo por capítulo, sem prazo.", dias: null },
  { id: "semana", nome: "A Bíblia em 1 semana", desc: "Leitura intensiva em 7 dias.", dias: 7 },
  { id: "mes", nome: "A Bíblia em 1 mês", desc: "30 dias de leitura.", dias: 30 },
  { id: "ano", nome: "A Bíblia em 1 ano", desc: "365 dias, um pouco por dia.", dias: 365 },
];
const cacheDias = {};
function diasDoPlano(P) {
  if (cacheDias[P.id]) return cacheDias[P.id];
  if (!P.dias) return (cacheDias[P.id] = CAPS.map((_, i) => [i]));
  // Divide por tamanho do texto (não por nº de capítulos): Salmos 117 e Salmos 119 pesam diferente.
  const NC = CAPS.length, dias = [];
  let i = 0, resto = CAPS.reduce((s, c) => s + c.chars, 0);
  for (let d = 0; d < P.dias; d++) {
    const alvo = resto / (P.dias - d), dia = [];
    let soma = 0;
    while (i < NC) {
      const w = CAPS[i].chars;
      if (dia.length && (soma + w / 2 > alvo || NC - i <= P.dias - d - 1)) break;
      dia.push(i); soma += w; i++;
    }
    dias.push(dia); resto -= soma;
  }
  while (i < NC) dias[dias.length - 1].push(i++);
  return (cacheDias[P.id] = dias);
}

function rotuloDia(ids) {
  const seg = [];
  for (const id of ids) {
    const { b, c } = CAPS[id], u = seg[seg.length - 1];
    if (u && u.b === b && u.fim === c - 1) u.fim = c; else seg.push({ b, ini: c, fim: c });
  }
  const s = (x) => `${B.livros[x.b].nome} ${x.ini}${x.fim > x.ini ? "–" + x.fim : ""}`;
  if (seg.length <= 3) return seg.map(s).join("; ");
  const a = seg[0], z = seg[seg.length - 1];
  return `${B.livros[a.b].nome} ${a.ini} até ${B.livros[z.b].nome} ${z.fim}`;
}
const minutos = (ids) => Math.round(ids.reduce((s, id) => s + CAPS[id].palavras, 0) / 200);
function duracao(m) {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h} h${r ? " " + r + " min" : ""}`;
}
const hojeISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const diasEntre = (a, b) => Math.round((new Date(b + "T12:00") - new Date(a + "T12:00")) / 864e5);

function progresso(P) {
  const st = S.planos[P.id];
  const dias = diasDoPlano(P);
  if (!st) return { st: null, dias, feitos: new Set(), pct: 0 };
  const feitos = new Set(st.feitos);
  return { st, dias, feitos, pct: Math.floor((100 * feitos.size) / dias.length) };
}

function renderPlanos() {
  const totalMin = minutos(CAPS.map((_, i) => i));
  $("#planosConteudo").innerHTML = `<p class="det meta" style="margin-top:16px">A Bíblia inteira tem ${CAPS.length} capítulos, cerca de ${duracao(totalMin)} de leitura (200 palavras por minuto).</p>` +
    PLANOS.map((P) => {
      const { st, pct, feitos, dias } = progresso(P);
      const porDia = P.dias ? `≈ ${duracao(Math.round(totalMin / P.dias))} por dia` : "1 capítulo por vez, ≈ 4 min cada";
      const status = !st ? "Ainda não começou" : P.dias ? `${feitos.size} de ${dias.length} dias lidos` : `${feitos.size} de ${dias.length} capítulos lidos`;
      return `<div class="plano" data-p="${P.id}" tabindex="0" role="button"><h3>${esc(P.nome)}</h3>
        <p>${esc(P.desc)} ${porDia}.<br>${status}</p><div class="pct">${st ? pct + "%" : ""}<small>${st ? "concluído" : ""}</small></div>
        ${st ? `<div class="barra"><span style="width:${pct}%"></span></div>` : ""}</div>`;
    }).join("") +
    `<details class="sobre"><summary>Sobre o texto</summary><pre>${esc(B.atribuicao)}</pre></details><p class="credito">Made by ${esc(APOIO.autor)}</p>`;
}

function renderPlano(id) {
  const P = PLANOS.find((x) => x.id === id);
  const { st, dias, feitos, pct } = progresso(P);
  const totalMin = minutos(CAPS.map((_, i) => i));
  let h = `<div class="det"><h2>${esc(P.nome)}</h2><p class="meta">${esc(P.desc)} ${P.dias ? `${P.dias} dias · ≈ ${duracao(Math.round(totalMin / P.dias))} por dia` : `${CAPS.length} capítulos`}</p>`;
  if (P.id === "semana") h += `<p class="aviso">É um desafio grande: são cerca de ${duracao(Math.round(totalMin / 7))} de leitura por dia.</p>`;
  if (!st) {
    h += `<div class="hoje"><p class="rot">${P.dias ? "Dia 1" : "Primeiro capítulo"}</p><p class="cap">${esc(rotuloDia(dias[0]))}</p>
      <button type="button" class="btn" data-acao="comecar" data-p="${P.id}">Começar hoje</button></div>`;
  } else {
    const prox = dias.findIndex((_, d) => !feitos.has(d));
    if (P.dias) {
      const hoje = Math.min(dias.length - 1, Math.max(0, diasEntre(st.inicio, hojeISO())));
      const atrasados = dias.slice(0, hoje).filter((_, d) => !feitos.has(d)).length;
      if (prox === -1) h += `<div class="hoje"><p class="cap">Plano concluído! 🎉</p></div>`;
      else {
        const alvo = feitos.has(hoje) ? prox : hoje;
        h += `<div class="hoje"><p class="rot">${alvo === hoje ? "Leitura de hoje" : "Próxima leitura"} · Dia ${alvo + 1} de ${dias.length} · ≈ ${duracao(minutos(dias[alvo]))}</p>
          <p class="cap">${esc(rotuloDia(dias[alvo]))}</p>
          <button type="button" class="btn" data-acao="ler" data-p="${P.id}" data-d="${alvo}">Ler o dia ${alvo + 1}</button>
          ${atrasados ? `<p class="aviso">Você tem ${atrasados} dia(s) atrasado(s). O primeiro é o dia ${prox + 1}.</p>` : ""}</div>`;
      }
    } else if (prox === -1) h += `<div class="hoje"><p class="cap">Você leu a Bíblia inteira! 🎉</p></div>`;
    else h += `<div class="hoje"><p class="rot">Continuar de onde parou · ${pct}% lido</p><p class="cap">${esc(nomeCap(prox))}</p>
      <button type="button" class="btn" data-acao="ler" data-p="${P.id}" data-d="${prox}">Continuar a leitura</button></div>`;
    h += `<p class="meta">Começou em ${new Date(st.inicio + "T12:00").toLocaleDateString("pt-BR")} · ${feitos.size} de ${dias.length} ${P.dias ? "dias" : "capítulos"} lidos</p>`;
  }
  h += `<button type="button" class="btn sec" data-acao="voltar">‹ Todos os planos</button>`;
  // Lista de dias (no plano livre, por livro, para não ficar gigante)
  if (P.dias) {
    const hoje = st ? Math.max(0, diasEntre(st.inicio, hojeISO())) : -1;
    h += `<div class="dias">${dias.map((ids, d) => `<div class="dia ${feitos.has(d) ? "feito" : ""} ${d === hoje ? "hj" : ""}">
      <button type="button" class="ck" data-acao="marcar" data-p="${P.id}" data-d="${d}" aria-label="Marcar dia ${d + 1} como lido" aria-pressed="${feitos.has(d)}">✓</button>
      <button type="button" class="txtd" data-acao="ler" data-p="${P.id}" data-d="${d}">Dia ${d + 1}: ${esc(rotuloDia(ids))}<small>≈ ${duracao(minutos(ids))}${st ? " · " + new Date(new Date(st.inicio + "T12:00").getTime() + d * 864e5).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }) : ""}</small></button></div>`).join("")}</div>`;
  } else {
    h += `<div class="dias">${B.livros.map((lv, b) => {
      const ids = capId[b], lidos = ids.filter((id) => feitos.has(id)).length;
      return `<div class="dia ${lidos === ids.length ? "feito" : ""}"><span class="ck" aria-hidden="true" style="display:grid;place-items:center">✓</span>
        <button type="button" class="txtd" data-acao="ler" data-p="livre" data-d="${ids.find((id) => !feitos.has(id)) ?? ids[0]}">${esc(lv.nome)}<small>${lidos} de ${ids.length} capítulos lidos</small></button></div>`;
    }).join("")}</div>`;
  }
  if (st) h += `<p style="margin-top:20px"><button type="button" class="btn sec" data-acao="reiniciar" data-p="${P.id}">Recomeçar este plano</button></p>`;
  $("#planosConteudo").innerHTML = h + "</div>";
  estado.planoAberto = id;
}

function lerPlano(pid, d) {
  const P = PLANOS.find((x) => x.id === pid);
  if (!S.planos[pid]) { S.planos[pid] = { inicio: hojeISO(), feitos: [] }; salvar(); }
  const fila = diasDoPlano(P)[d];
  estado.plano = { id: pid, dia: d, fila, pos: 0 };
  ir("ler");
  abrirCapitulo(fila[0]);
}

function concluirDiaPlano() {
  const p = estado.plano, P = PLANOS.find((x) => x.id === p.id);
  const st = S.planos[p.id];
  if (!st.feitos.includes(p.dia)) st.feitos.push(p.dia);
  salvar();
  if (!P.dias) { // plano livre: segue para o próximo capítulo não lido
    S.cap = p.fila[0]; salvar();
    const prox = diasDoPlano(P).findIndex((_, d) => !st.feitos.includes(d));
    if (prox === -1) { estado.plano = null; toast("Você leu a Bíblia inteira! 🎉"); return abrirCapitulo(p.fila[0]); }
    toast(`${nomeCap(p.fila[0])} marcado como lido`);
    estado.plano = { id: "livre", dia: prox, fila: [prox], pos: 0 };
    return abrirCapitulo(prox);
  }
  toast(`Dia ${p.dia + 1} concluído ✓`);
  estado.plano = null;
  ir("planos"); renderPlano(p.id); window.scrollTo(0, 0);
}

// ============================================================ navegação entre áreas
function ir(v, push = true) {
  if (estado.view === v) return;
  if (v !== "ler") sairSelecao();
  estado.view = v;
  for (const s of ["ler", "buscar", "planos", "mais"]) $("#v-" + s).hidden = s !== v;
  document.querySelectorAll("#abas button").forEach((b) => b.setAttribute("aria-current", b.dataset.v === v ? "page" : "false"));
  if (v === "planos" && !estado.planoAberto) renderPlanos();
  if (v === "mais") renderMais();
  if (push) history.pushState({ v }, "");
}

window.addEventListener("popstate", (e) => {
  const st = e.state || { v: "ler" };
  if (!$("#seletor").hidden && st.ov !== "seletor") $("#seletor").hidden = true;
  if (!$("#folha").hidden && st.ov !== "folha") { $("#folha").hidden = $("#fundo").hidden = true; }
  if (!$("#folha2").hidden && st.ov !== "folha2") { $("#folha2").hidden = $("#fundo").hidden = true; }
  if (mv.ativo && st.ov !== "mv") sairSelecao();
  ir(st.v, false);
});

// ============================================================ IA
function iaStatus(txt, cls = "") {
  $("#ia").textContent = txt; $("#iaBox").className = "iabox " + cls;
  $("#iaDeNovo").hidden = cls !== "erro";
  estado.iaTxt = txt; estado.iaCls = cls;
  if (estado.view === "mais") renderMais();
}

let embCarregando = null; // a busca e o versículo do dia podem pedir ao mesmo tempo: baixa uma vez só
function carregarEmbeddings() {
  if (EMB) return Promise.resolve(true);
  return (embCarregando ||= (async () => {
    try {
      const r = await fetch("emb.bin");
      if (!r.ok) throw new Error("emb.bin " + r.status);
      EMB = new Int8Array(await r.arrayBuffer());
      if (EMB.length !== N * B.dims) throw new Error("emb.bin com tamanho inesperado");
    } catch (e) { EMB = null; console.error(e); estado.iaErro = String(e?.message || e); iaStatus("Dados da IA não encontrados: só palavras", "erro"); return false; }
    finally { embCarregando = null; }
    return true;
  })());
}

async function carregarIA() {
  if (estado.iaCarregando || estado.embed) return;
  estado.iaCarregando = true;
  try { await carregarIA2(); } finally { estado.iaCarregando = false; }
}
async function carregarIA2() {
  if (!EMB && !(await carregarEmbeddings())) return;
  iaStatus("IA: carregando o modelo…");
  try {
    const { pipeline, env } = await import("./lib/transformers.min.js");
    if (CFG.modeloRemoto) {
      // Site: o modelo (118 MB) vem do Hugging Face e fica guardado no navegador (Cache API)
      env.allowRemoteModels = true;
      env.allowLocalModels = false;
      env.useBrowserCache = typeof caches !== "undefined";
      env.useWasmCache = false;
    } else {
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = "models/"; // caminho relativo: URL completa (http://) é ignorada pela biblioteca
      env.useBrowserCache = false;     // quem guarda o modelo no aparelho é o botão "Baixar" (service worker)
      env.useWasmCache = false;
    }
    env.backends.onnx.wasm.wasmPaths = {
      mjs: new URL("lib/ort-wasm-simd-threaded.asyncify.mjs", location.href).href,
      wasm: new URL("lib/ort-wasm-simd-threaded.asyncify.wasm", location.href).href,
    };
    const t0 = performance.now();
    const extrator = await pipeline("feature-extraction", CFG.modeloRemoto ? "Xenova/" + B.modelo : B.modelo, {
      dtype: "q8",
      progress_callback: (p) => {
        if (p.status === "progress" && p.file?.endsWith(".onnx") && p.total)
          iaStatus(`IA: carregando o modelo ${Math.round((100 * p.loaded) / p.total)}%`);
      },
    });
    const embed = async (texto) => (await extrator("query: " + texto, { pooling: "mean", normalize: true })).data;
    await embed("teste"); // aquece; só liga a IA se isto funcionar
    estado.embed = embed;
    iaStatus(`IA ativa no aparelho ✓ (pronta em ${((performance.now() - t0) / 1000).toFixed(1)} s)`, "ok");
    if (estado.ultima) executarBusca();
  } catch (e) {
    console.error(e);
    estado.iaErro = String(e?.message || e);
    iaStatus("IA não carregou: buscando só por palavras", "erro");
  }
}

// ============================================================ LEITURA EM VOZ ALTA (voz do Android)
const voz = { token: 0, i: null, ativo: false, pausado: false, avancando: false };
// No APK o WebView do Android não tem speechSynthesis: usamos o plugin nativo de voz (TextToSpeech)
const TTS_NATIVO = NATIVO ? window.Capacitor?.Plugins?.TextToSpeech : null;
const temVoz = !!TTS_NATIVO || ("speechSynthesis" in window && "SpeechSynthesisUtterance" in window);
const PREF_LANG = { pt: /pt[-_]BR/i, en: /en[-_]US/i, es: /es[-_](ES|US|MX)/i, fr: /fr[-_]FR/i, he: /(he|iw)[-_]IL/i, el: /el[-_]GR/i };
const PREFIXOS = { he: ["he", "iw"] };
// Capítulo sem texto nesta versão (ex.: hebraico no NT): lê a Almeida, em português
const idiomaAtual = () => (capSemTexto(estado.cap) ? "pt" : versaoAtual().idioma || "pt");
function vozesPt(lang = idiomaAtual()) {
  const pre = PREFIXOS[lang] || [lang];
  if (TTS_NATIVO || !temVoz) return []; // no APK o Android escolhe a voz do idioma
  return speechSynthesis.getVoices().filter((v) => pre.some((p) => v.lang.toLowerCase().startsWith(p)));
}
// ---------- Áudio gravado com vozes de personagens (Novo Testamento na Almeida)
// web/audio/nt/<livro>-<cap>.json diz quem fala em cada trecho e o código do MP3 gravado
// (gerado por ferramentas/audio-biblia/gerar_nt.py). Trecho ainda sem gravação: lê com a voz do aparelho.
const AUDIO_GRAV = CFG.audioBiblia || "https://firebasestorage.googleapis.com/v0/b/curso-de-frances-evans.firebasestorage.app/o/audio%2Fbiblia%2F";
const gravPlayer = new Audio();
const gravCache = new Map(), gravFalhou = new Set();
const slugLivro = (t) => t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
async function carregarGravacao(id) {
  if (versaoAtual().id !== "almeida" || S.vozGravada === false) return null;
  if (gravCache.has(id)) return gravCache.get(id);
  const C = CAPS[id];
  let g = null;
  try {
    const r = await fetch(`audio/nt/${slugLivro(B.livros[C.b].nome)}-${String(C.c).padStart(3, "0")}.json`);
    if (r.ok) {
      const d = await r.json(); g = {};
      for (const [v, f, h, t] of d.trechos) (g[v] ||= []).push({ f, h, t });
    }
  } catch (e) { g = null; }
  gravCache.set(id, g);
  return g;
}
function tocarTrechos(lista, k, depois) {
  if (k >= lista.length) return depois();
  const tr = lista[k], tok = voz.token;
  let feito = false;
  const seguir = () => { if (tok === voz.token) tocarTrechos(lista, k + 1, depois); };
  const semGravacao = () => {
    if (feito || tok !== voz.token) return;
    feito = true; gravFalhou.add(tr.h);
    if (tr.t && temVoz) falar(tr.t, seguir); else seguir();
  };
  if (gravFalhou.has(tr.h)) { feito = true; return tr.t && temVoz ? falar(tr.t, seguir) : seguir(); }
  gravPlayer.onended = () => { if (!feito) { feito = true; seguir(); } };
  gravPlayer.onerror = semGravacao;
  gravPlayer.src = AUDIO_GRAV + tr.h + ".mp3?alt=media";
  gravPlayer.playbackRate = S.velocidade || 1;
  gravPlayer.play().catch(semGravacao);
}
const pararFala = () => { gravPlayer.onended = gravPlayer.onerror = null; gravPlayer.pause(); if (TTS_NATIVO) TTS_NATIVO.stop().catch(() => {}); else if (temVoz) speechSynthesis.cancel(); };
function escolherVoz(lang = idiomaAtual()) {
  const vs = vozesPt(lang), pref = PREF_LANG[lang] || /./;
  S.vozes = S.vozes || {};
  return vs.find((v) => v.voiceURI === (S.vozes[lang] || (lang === "pt" ? S.voz : null))) ||
    vs.find((v) => pref.test(v.lang) && /google/i.test(v.name)) || vs.find((v) => pref.test(v.lang)) || vs[0] || null;
}
const LANG_TAG = { pt: "pt-BR", en: "en-US", es: "es-ES", fr: "fr-FR", he: "he-IL", el: "el-GR" };
// "SENHOR" em maiúsculas pode ser soletrado por algumas vozes: vira "Senhor" só na fala
const paraFala = (t) => t.replace(/\b(\p{Lu})(\p{Lu}+)\b/gu, (_, a, r) => a + r.toLowerCase());
function falar(texto, depois) {
  if (TTS_NATIVO) {
    const tok = voz.token;
    TTS_NATIVO.speak({ text: paraFala(texto), lang: LANG_TAG[idiomaAtual()] || "pt-BR", rate: S.velocidade || 1, pitch: 1, volume: 1 })
      .then(() => { if (tok === voz.token) depois(); })
      .catch((e) => { if (tok === voz.token && voz.ativo) { pararAudio(); toast("A voz falhou: " + (e?.message || e)); } });
    return;
  }
  const u = new SpeechSynthesisUtterance(paraFala(texto)), v = escolherVoz();
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = LANG_TAG[idiomaAtual()] || "pt-BR";
  u.rate = S.velocidade || 1;
  const tok = voz.token;
  u.onend = () => { if (tok === voz.token) depois(); };
  u.onerror = (e) => {
    if (tok !== voz.token || e.error === "interrupted" || e.error === "canceled") return;
    pararAudio(); toast("A voz falhou: " + e.error);
  };
  speechSynthesis.speak(u);
}
function marcarLendo(i) {
  document.querySelectorAll(".vs.lendo").forEach((x) => x.classList.remove("lendo"));
  const el = document.querySelector(`.vs[data-i="${i}"]`);
  if (el) { el.classList.add("lendo"); if (S.acompanhar !== false) el.scrollIntoView({ block: "center", behavior: "smooth" }); }
  $("#playerTxt").textContent = "Lendo " + refDe(i) + (voz.grav ? " · vozes gravadas" : "");
}
function lerVersiculo(i) {
  const C0 = CAPS[estado.cap];
  const semCap = capSemTexto(estado.cap);           // versão sem este Testamento: lê a Almeida
  while (!semCap && txt(i) == null && i + 1 < C0.fim) i++; // pula versículos que a versão uniu ao vizinho
  voz.i = i; marcarLendo(i);
  const depois = () => {
    const C = CAPS[estado.cap];
    if (i + 1 < C.fim) lerVersiculo(i + 1); else fimDoCapitulo();
  };
  const gravado = !semCap && voz.grav && voz.grav[VS[i]];
  if (gravado) tocarTrechos(gravado, 0, depois); else falar(limpar(txtOu(i)), depois);
}
function ouvir(i = null) {
  voz.token++; pararFala();
  const id = estado.cap, tok = voz.token;
  carregarGravacao(id).then((g) => {
    if (tok !== voz.token || id !== estado.cap) return;
    voz.grav = g;
    iniciarLeitura(i);
  });
}
function iniciarLeitura(i) {
  if (!temVoz && !voz.grav) return toast("Este navegador não tem leitura em voz alta");
  const C = CAPS[estado.cap];
  voz.ativo = true; voz.pausado = false;
  document.body.classList.add("tocando"); $("#player").hidden = false; $("#plPausa").textContent = "❚❚";
  $("#btnOuvir").textContent = "■ Parar";
  if (i === null || i === C.ini) {
    voz.i = C.ini; $("#playerTxt").textContent = "Lendo " + nomeCap(estado.cap);
    const anuncio = { en: `Chapter ${C.c}.`, es: `Capítulo ${C.c}.`, fr: `Chapitre ${C.c}.`, he: `פרק ${C.c}.`, el: `Κεφάλαιο ${C.c}.` }[idiomaAtual()] || `${B.livros[C.b].nome}, capítulo ${C.c}.`;
    if (temVoz) falar(anuncio, () => lerVersiculo(C.ini)); else lerVersiculo(C.ini);
  } else lerVersiculo(i);
}
function fimDoCapitulo() {
  if (S.continuar === false) return pararAudio();
  const p = estado.plano;
  let prox = null;
  if (p) { if (p.pos < p.fila.length - 1) { p.pos++; prox = p.fila[p.pos]; } }
  else if (estado.cap < CAPS.length - 1) prox = estado.cap + 1;
  if (prox === null) { pararAudio(); if (p) toast("Fim da leitura do dia. Toque em Concluir."); return; }
  voz.avancando = true; abrirCapitulo(prox); voz.avancando = false;
  ouvir();
}
function pausarAudio() {
  if (!voz.ativo) return;
  if (voz.pausado) { voz.pausado = false; $("#plPausa").textContent = "❚❚"; voz.token++; pararFala(); return lerVersiculo(voz.i); }
  // pause() do Android é instável: cancelamos e guardamos o versículo para continuar dele
  voz.pausado = true; voz.token++; pararFala();
  $("#plPausa").textContent = "▶"; $("#playerTxt").textContent = "Pausado em " + refDe(voz.i);
}
function pararAudio() {
  if (!voz.ativo) return;
  voz.ativo = false; voz.pausado = false; voz.token++;
  pararFala();
  document.body.classList.remove("tocando"); $("#player").hidden = true;
  $("#btnOuvir").textContent = "▶ Ouvir";
  document.querySelectorAll(".vs.lendo").forEach((x) => x.classList.remove("lendo"));
}

// ============================================================ USAR SEM INTERNET (download completo)
const CACHE_APP = "biblia-ia-app";
const podeGuardar = () => self.isSecureContext && "serviceWorker" in navigator && typeof caches !== "undefined";
const mb = (b) => (b / 1e6).toFixed(b < 1e7 ? 1 : 0) + " MB";

// Baixa (ou atualiza) tudo para o cache do aparelho. Na atualização só baixa os arquivos que mudaram
// (cada arquivo tem uma impressão digital "h" no arquivos.json).
async function baixarTudo(silencioso = false) {
  const bt = $("#btnBaixar"); if (bt && !silencioso) bt.disabled = true;
  const prog = () => $("#offProg"), txt = (t) => { const el = $("#offTxt"); if (el && !silencioso) el.textContent = t; };
  try {
    await navigator.serviceWorker.register("sw.js");
    const lista = await (await fetch("arquivos.json", { cache: "no-store" })).json();
    const cache = await caches.open(CACHE_APP);
    const antigos = (S.offline && S.offline.hashes) || {};
    const faltam = [];
    for (const a of lista.arquivos) {
      if (a.h && antigos[a.p] === a.h && (await cache.match(new Request(a.p)))) continue; // não mudou
      faltam.push(a);
    }
    const total = faltam.reduce((x, a) => x + a.t, 0);
    let feito = 0;
    for (const a of faltam) {
      const r = await fetch(a.p, { cache: "no-store" });
      if (!r.ok) throw new Error(`${a.p}: ${r.status}`);
      const leitor = r.body.getReader(), partes = [];
      for (;;) {
        const { done, value } = await leitor.read();
        if (done) break;
        partes.push(value); feito += value.length;
        const pg = prog(); if (pg && !silencioso) pg.style.width = Math.min(100, (100 * feito) / (total || 1)) + "%";
        txt(`Baixando… ${mb(feito)} de ${mb(total)}`);
      }
      await cache.put(new Request(a.p), new Response(new Blob(partes), { headers: { "Content-Type": r.headers.get("Content-Type") || "" } }));
    }
    // tira do cache arquivos que deixaram de existir
    const atuais = new Set(lista.arquivos.map((a) => new URL(a.p, location.href).href));
    for (const req of await cache.keys()) if (!atuais.has(req.url)) await cache.delete(req);
    try { await navigator.storage?.persist?.(); } catch {}
    S.offline = { versao: lista.versao, publicado: lista.data, total: lista.total, data: hojeISO(),
      hashes: Object.fromEntries(lista.arquivos.map((a) => [a.p, a.h])) };
    salvar();
    if (!silencioso) toast("Bíblia guardada no aparelho ✓");
    else if (faltam.length) { estado.atualizado = true; toast("Bíblia IA atualizada ✓ (vale na próxima abertura)"); }
  } catch (e) {
    console.error(e); if (!silencioso) toast("O download falhou: " + e.message);
  }
  if (estado.view === "mais") renderMais();
}

// Site/navegador com a Bíblia guardada: se o site publicou uma versão nova, atualiza sozinho em segundo plano.
async function autoAtualizarGuardado() {
  if (INSTALADO || !podeGuardar() || !S.offline || !navigator.onLine) return;
  try {
    const l = await (await fetch("arquivos.json", { cache: "no-store" })).json();
    if (l.versao && l.versao !== S.offline.versao) await baixarTudo(true);
  } catch {} // sem internet: segue com a cópia guardada
}

// APK (Android) e .deb (Linux): consulta a última versão publicada no GitHub e oferece o download.
// Windows e AppImage se atualizam sozinhos (electron-updater); o site se atualiza sozinho.
const novaVersao = (a, b) => { // a > b ?
  const pa = String(a).replace(/^v/, "").split(".").map(Number), pb = String(b).replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};
const ATUALIZA_SOZINHO = new URLSearchParams(location.search).get("atualizacao") === "auto";
async function verificarNovaVersao() {
  if (!INSTALADO || LOJA || ATUALIZA_SOZINHO || !CFG.repo || !CFG.versao || !navigator.onLine) return;
  try {
    const r = await fetch(`https://api.github.com/repos/${CFG.repo}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } });
    if (!r.ok) return;
    const tag = (await r.json()).tag_name;
    if (tag && novaVersao(tag, CFG.versao)) {
      estado.nova = tag.replace(/^v/, "");
      estado.linkNova = NATIVO ? `https://github.com/${CFG.repo}/releases/latest/download/Biblia-IA-android.apk`
                               : `https://github.com/${CFG.repo}/releases/latest`;
      toast(`Nova versão ${estado.nova} disponível: veja na aba Mais`);
      const m = $("#abas button[data-v=mais]"); if (m) m.classList.add("tem-aviso");
      if (estado.view === "mais") renderMais();
    }
  } catch {}
}

async function apagarDownload() {
  try { await caches.delete(CACHE_APP); } catch {}
  delete S.offline; salvar(); renderMais(); toast("Dados baixados apagados");
}

// ---------- Site: reconhece o sistema de quem abriu e oferece o app certo ----------
const SISTEMA = (() => {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (/Windows/i.test(ua)) return "windows";
  if (/Linux/i.test(ua) && !/CrOS/i.test(ua)) return "linux";
  return null;   // iPhone, Mac, Chromebook: não há app próprio, fica no site
})();
const NOME_SISTEMA = { android: "Android", windows: "Windows", linux: "Linux" };
const DICA_INSTALAR = {
  android: "Depois de baixar, toque no arquivo .apk e confirme “Instalar”. Se o celular pedir, permita instalar apps desta fonte.",
  windows: "Depois de baixar, abra o arquivo .exe. Se aparecer “O Windows protegeu o computador”, clique em “Mais informações” e depois em “Executar assim mesmo”.",
  linux: "Depois de baixar, dê permissão e abra: chmod +x Biblia-IA-*.AppImage && ./Biblia-IA-*.AppImage",
};
let LINKS_APP = null;

// Links diretos dos instaladores da última versão (o nome do arquivo muda a cada versão, então pergunta ao GitHub).
async function linksDoApp() {
  if (LINKS_APP) return LINKS_APP;
  const L = { android: CFG.releases, windows: CFG.releases, linux: CFG.releases, deb: null };
  if (CFG.repo) {
    L.android = `https://github.com/${CFG.repo}/releases/latest/download/Biblia-IA-android.apk`;
    try {
      const r = await fetch(`https://api.github.com/repos/${CFG.repo}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } });
      if (r.ok) for (const a of (await r.json()).assets || []) {
        const n = a.name, u = a.browser_download_url;
        if (/\.apk$/i.test(n)) L.android = u;
        else if (/\.exe$/i.test(n)) L.windows = u;
        else if (/\.AppImage$/i.test(n)) L.linux = u;
        else if (/\.deb$/i.test(n)) L.deb = u;
      }
    } catch {}
  }
  return (LINKS_APP = L);
}

function htmlLinksApp(L) {
  const todos = `<a class="btn sec" href="${esc(CFG.releases)}" target="_blank" rel="noopener">Todos os instaladores</a>`;
  if (!L || !SISTEMA) return `<div class="bts">${L ? "" : `<a class="btn" href="${esc(CFG.releases)}" target="_blank" rel="noopener">Baixar para Android, Windows ou Linux</a>`}${L ? todos : ""}</div>`;
  const outros = Object.keys(NOME_SISTEMA).filter((s) => s !== SISTEMA)
    .map((s) => `<a class="btn sec" data-baixar href="${esc(L[s])}">${NOME_SISTEMA[s]}</a>`).join("");
  return `<div class="bts"><a class="btn" data-baixar href="${esc(L[SISTEMA])}">⬇ Baixar para ${NOME_SISTEMA[SISTEMA]}</a>
    ${SISTEMA === "linux" && L.deb ? `<a class="btn sec" data-baixar href="${esc(L.deb)}">Baixar .deb (Debian, Ubuntu, Parrot)</a>` : ""}</div>
    <p class="mut">${esc(DICA_INSTALAR[SISTEMA])}</p>
    <p class="mut">Outros sistemas:</p><div class="bts bts3">${outros}</div>`;
}

// Janelinha que aparece sozinha no site (uma vez a cada 7 dias se a pessoa disser "Agora não").
async function oferecerApp() {
  if (!CFG.releases || INSTALADO || !SISTEMA) return;
  if (matchMedia("(display-mode: standalone)").matches) return;           // já abriu como app da tela inicial
  if (Date.now() - (S.ofertaApp || 0) < 7 * 864e5) return;
  const L = await linksDoApp();
  if (!$("#folha").hidden || !$("#folha2").hidden || !$("#seletor").hidden) return;  // não atrapalha quem já está lendo algo
  S.ofertaApp = Date.now(); salvar();
  const nome = NOME_SISTEMA[SISTEMA];
  abrirFolha2(`<strong>Baixar o app Bíblia IA para ${nome}?</strong>
    <p class="mut" style="font:15px/1.5 var(--sans);margin:6px 0 12px">Reconhecemos que você está usando ${nome}. O app tem tudo dentro: funciona sem internet e se atualiza sozinho.</p>
    <div class="bts">
      <a class="btn" data-baixar href="${esc(L[SISTEMA])}">⬇ Baixar para ${nome}</a>
      ${SISTEMA === "linux" && L.deb ? `<a class="btn sec" data-baixar href="${esc(L.deb)}">Baixar .deb (Debian, Ubuntu, Parrot)</a>` : ""}
      <button class="btn sec" type="button" data-fechar="1">Agora não, continuar no site</button>
    </div>
    <p class="mut" style="font:13px/1.5 var(--sans);margin:12px 0 0">${esc(DICA_INSTALAR[SISTEMA])} <a href="${esc(CFG.releases)}" target="_blank" rel="noopener">Outros sistemas</a></p>`);
}

function renderMais() {
  renderVdiaMais();
  // --- offline
  let h;
  $("#cardBaixarApp").hidden = !CFG.releases || INSTALADO;
  if (CFG.releases && !INSTALADO) {
    $("#linksApp").innerHTML = htmlLinksApp(LINKS_APP);
    if (!LINKS_APP) linksDoApp().then((L) => { $("#linksApp").innerHTML = htmlLinksApp(L); });
  }
  if (INSTALADO) {
    h = `<p class="estado-ok">✓ Tudo já está instalado neste aparelho</p><p class="mut">Texto, versões, dados da busca e modelo de IA vêm dentro do app. Funciona sem internet.</p>`;
  } else if (!podeGuardar()) {
    h = `<p>Para guardar no aparelho, o Chrome exige que o app seja aberto de um endereço seguro (HTTPS) ou do próprio celular (<code>localhost</code>). Pelo Wi-Fi do notebook (<code>${esc(location.host)}</code>) ele não deixa.</p>
      <p><strong>Como fazer agora, pelo Termux:</strong></p>
      <ol><li>Com o notebook rodando <code>bash celular.sh</code>, abra o Termux no celular.</li>
      <li>Rode o comando que aparece no terminal do notebook (<code>curl -O …/termux.sh && bash termux.sh …</code>).</li>
      <li>Abra <code>http://localhost:8080</code> no Chrome, venha nesta aba e toque em “Baixar”.</li>
      <li>No menu do Chrome, toque em “Adicionar à tela inicial”. Pronto: abre sem internet e sem o Termux.</li></ol>
      <p class="mut">Na versão APK isso não será necessário.</p>`;
  } else if (S.offline) {
    h = `<p class="estado-ok">✓ Tudo guardado neste aparelho (${mb(S.offline.total)})</p>
      <p class="mut">Versão publicada em ${esc(S.offline.publicado || S.offline.versao)}. Funciona sem internet e se atualiza sozinha. Dica: no menu do Chrome, “Adicionar à tela inicial”.</p>
      <div class="prog"><span id="offProg" style="width:100%"></span></div><p class="mut" id="offTxt"></p>
      <button type="button" class="btn" id="btnBaixar">Atualizar (baixar de novo)</button>
      <button type="button" class="btn sec" id="btnApagar" style="margin-top:8px">Apagar dados baixados</button>`;
  } else {
    h = `<p>Toque para baixar tudo uma vez só. Depois, a leitura, os planos, o áudio e a busca com IA funcionam sem internet.</p>
      <div class="prog"><span id="offProg"></span></div><p class="mut" id="offTxt"></p>
      <button type="button" class="btn" id="btnBaixar">Baixar a Bíblia completa</button>`;
  }
  $("#offConteudo").innerHTML = h;
  if (!INSTALADO && podeGuardar() && !S.offline) fetch("arquivos.json", { cache: "no-store" }).then((r) => r.json())
    .then((l) => { const b = $("#btnBaixar"); if (b && !b.disabled) b.textContent = `Baixar a Bíblia completa (${mb(l.total)})`; }).catch(() => {});
  // --- versão e atualizações
  const ver = CFG.versao ? `Versão ${esc(CFG.versao)}` : "Versão de desenvolvimento";
  let at;
  if (estado.nova) at = `<p class="aviso">Nova versão ${esc(estado.nova)} disponível.</p>
      <a class="btn" style="display:grid;place-items:center;text-decoration:none" href="${esc(estado.linkNova)}" target="_blank" rel="noopener">${NATIVO ? "Baixar e instalar a nova versão" : "Abrir a página de download"}</a>
      ${NATIVO ? `<p class="mut">Depois de baixar, toque no arquivo e confirme “Atualizar”. Seus planos de leitura e a posição salva continuam.</p>` : ""}`;
  else if (LOJA) at = `<p class="mut">As atualizações chegam automaticamente pela Play Store.</p>`;
  else if (ATUALIZA_SOZINHO) at = `<p class="mut">Este app se atualiza sozinho: baixa as novidades em segundo plano e instala quando você fechar.</p>`;
  else if (INSTALADO) at = `<p class="mut">O app confere se há versão nova sempre que abre com internet.</p>`;
  else at = `<p class="mut">O site está sempre na versão mais nova${S.offline ? "; a cópia guardada no aparelho também se atualiza sozinha" : ""}.</p>`;
  $("#atualConteudo").innerHTML = `<p><strong>${ver}</strong></p>${at}`;
  // --- voz
  if (!temVoz) $("#vozConteudo").innerHTML = `<p>Este navegador não oferece leitura em voz alta.</p>`;
  else {
    const vs = vozesPt(), atual = escolherVoz();
    $("#vozConteudo").innerHTML = (TTS_NATIVO ? `<p class="mut">Usa a voz padrão do Android para cada idioma. Para trocar a voz: Configurações › Acessibilidade › Saída de texto para voz.</p>` : vs.length ? `<label>Voz <select id="selVoz">${vs.map((v) =>
      `<option value="${esc(v.voiceURI)}" ${atual && v.voiceURI === atual.voiceURI ? "selected" : ""}>${esc(v.name)} (${esc(v.lang)})</option>`).join("")}</select></label>`
      : `<p class="mut">Nenhuma voz para ${esc(NOME_IDIOMA[idiomaAtual()] || idiomaAtual())} encontrada. No Android: Configurações › Acessibilidade › Saída de texto para voz › Instalar dados de voz.</p>`) +
      `<label>Velocidade <input id="velVoz" type="range" min="0.6" max="1.6" step="0.1" value="${S.velocidade || 1}"><span id="velTxt">${(S.velocidade || 1).toFixed(1)}×</span></label>
      <label><input id="chkCont" type="checkbox" ${S.continuar !== false ? "checked" : ""}> Continuar no próximo capítulo</label>
      <label><input id="chkAcomp" type="checkbox" ${S.acompanhar !== false ? "checked" : ""}> Acompanhar o versículo na tela</label>
      <button type="button" class="btn sec" id="btnTestarVoz">Testar a voz</button>`;
  }
  // --- IA
  $("#iaMais").innerHTML = `<span class="${estado.iaCls === "ok" ? "estado-ok" : ""}">${esc(estado.iaTxt || "IA: aguardando…")}</span>` +
    (estado.iaErro ? `<br><span class="mut">Detalhe: ${esc(estado.iaErro)}</span>` : "") +
    (estado.iaCls === "erro" ? `<br><button type="button" class="btn sec" id="btnIAdeNovo" style="margin-top:8px">Tentar carregar de novo</button>` : "");
  $("#cardApoio").hidden = !APOIO.mostrar;
  if (APOIO.mostrar) $("#apoioConteudo").innerHTML = `<p>Este app é gratuito e sem anúncios. Se quiser ajudar com as despesas de servidor e hospedagem, qualquer valor é bem-vindo.</p>
    <p class="pix"><span class="mut">Chave Pix</span><br><strong>${esc(APOIO.pix)}</strong><br><span class="mut">${esc(APOIO.autor)}</span></p>
    <button type="button" class="btn" id="btnPix">Copiar chave Pix</button>`;
  $("#sobreTxt").textContent = B.atribuicao + B.versoes.filter((v) => v.atribuicao).map((v) => "\n\n" + v.nome + ":\n" + v.atribuicao).join("");
  $("#vozIdioma").textContent = `Versão atual: ${versaoAtual().nome}. A voz segue o idioma da versão.`;
}

// ============================================================ COMPARTILHAR VERSÍCULO
// Gera um cartão (imagem 1080×1350, vinho e dourado) com o versículo e manda junto o texto e o link
// do site. No Android abre o "compartilhar" do sistema (WhatsApp, status, Instagram...); no navegador
// usa o compartilhar do celular ou, no computador, baixa a imagem e copia o texto.
const SITE = CFG.site || "https://abibliaia.com/"; // site oficial (domínio próprio)
// Aceita um versículo (número) ou vários do mesmo capítulo (lista), ex.: [i16, i17, i18]
const listaVs = (x) => [...new Set([].concat(x))].sort((a, b) => a - b);
const SOBRE = "⁰¹²³⁴⁵⁶⁷⁸⁹", sobrescrito = (n) => String(n).replace(/\d/g, (d) => SOBRE[d]);
// "João 3:16" · "João 3:16-18" · "João 3:16-17, 20" (versículos que a versão junta ao vizinho não quebram a sequência)
function refDeLista(x) {
  const is = listaVs(x);
  if (is.length === 1) return refDe(is[0]);
  const juntos = (a, b) => { for (let k = a + 1; k < b; k++) if (txt(k) != null) return false; return true; };
  const partes = []; let ini = is[0], ant = is[0];
  for (const i of [...is.slice(1), null]) {
    if (i !== null && juntos(ant, i)) { ant = i; continue; }
    partes.push(VS[ini] === VS[ant] ? `${VS[ini]}` : `${VS[ini]}-${VS[ant]}`);
    ini = ant = i;
  }
  return `${B.livros[LV[is[0]]].nome} ${CP[is[0]]}:${partes.join(", ")}`;
}
const linkDoVerso = (x) => {
  const is = listaVs(x), a = is[0], z = is[is.length - 1];
  const ref = a === z ? refDe(a) : `${B.livros[LV[a]].nome} ${CP[a]}:${VS[a]}-${VS[z]}`;
  return `${SITE}#v=${encodeURIComponent(ref)}`;
};
const limpo1 = (i) => limpar(txtOu(i)).replace(/\s+([,;:.!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
// vários versículos: cada um com o número pequeno na frente (¹⁶ Porque Deus… ¹⁷ Porque…)
const textoLimpo = (x) => { const is = listaVs(x); return is.length === 1 ? limpo1(is[0]) : is.map((i) => `${sobrescrito(VS[i])} ${limpo1(i)}`).join(" "); };

let iconeCartao = null;
function carregarIconeCartao() {
  return iconeCartao ||= new Promise((ok) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ok(null); im.src = "icone-192.png"; });
}
function quebrarLinhas(ctx, texto, largura) {
  const linhas = []; let atual = "";
  for (const p of texto.split(/\s+/)) {
    const teste = atual ? atual + " " + p : p;
    if (ctx.measureText(teste).width > largura && atual) { linhas.push(atual); atual = p; } else atual = teste;
  }
  if (atual) linhas.push(atual);
  return linhas;
}
async function cartaoDoVerso(i) {
  const W = 1080, H = 1350, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d"), serif = getComputedStyle(document.documentElement).getPropertyValue("--serif") || "serif";
  const fundo = g.createLinearGradient(0, 0, W, H);
  fundo.addColorStop(0, "#6b2230"); fundo.addColorStop(0.55, "#4a1520"); fundo.addColorStop(1, "#24090f");
  g.fillStyle = fundo; g.fillRect(0, 0, W, H);
  const luz = g.createRadialGradient(W / 2, 260, 10, W / 2, 260, 620);
  luz.addColorStop(0, "rgba(255,231,168,.22)"); luz.addColorStop(1, "rgba(255,231,168,0)");
  g.fillStyle = luz; g.fillRect(0, 0, W, H);
  g.strokeStyle = "rgba(217,180,106,.55)"; g.lineWidth = 3; g.strokeRect(40, 40, W - 80, H - 80);
  const icone = await carregarIconeCartao();
  if (icone) { g.save(); g.beginPath(); g.roundRect?.(W / 2 - 60, 90, 120, 120, 28); g.clip(); g.drawImage(icone, W / 2 - 60, 90, 120, 120); g.restore(); }
  // texto do versículo: diminui a letra até caber. Com vários versículos, o número de cada um sai pequeno e dourado
  const is = listaVs(i), larg = 860, topo = 270, base = 1000;
  const tk = [{ t: "“", cola: true }];
  for (const v of is) {
    if (is.length > 1) tk.push({ t: String(VS[v]), n: true });
    for (const w of limpo1(v).split(/\s+/)) if (w) tk.push({ t: w });
  }
  tk[tk.length - 1] = { t: tk[tk.length - 1].t + "”" };
  let tam = 66, linhas, alt;
  const fN = () => `700 ${Math.round(tam * 0.55)}px system-ui, sans-serif`, fT = () => `${tam}px ${serif}`;
  const larguraTk = (k) => { g.font = k.n ? fN() : fT(); return g.measureText(k.t).width; };
  const esp = (k) => (k.cola ? 0 : k.n ? tam * 0.18 : (g.font = fT(), g.measureText(" ").width));
  const quebrar = () => {
    const out = []; let lin = [], w = 0;
    const medir = (l) => l.reduce((s, k, n) => s + larguraTk(k) + (n ? esp(l[n - 1]) : 0), 0);
    for (const k of tk) {
      const wk = larguraTk(k), extra = lin.length ? esp(lin[lin.length - 1]) : 0;
      if (lin.length && !k.n && w + extra + wk > larg) {
        const leva = []; // número do versículo (ou aspas) desce junto com a palavra seguinte
        while (lin.length > 1 && (lin[lin.length - 1].n || lin[lin.length - 1].cola)) leva.unshift(lin.pop());
        if (lin.length && !(lin.length === 1 && (lin[0].n || lin[0].cola))) { out.push(lin); lin = [...leva, k]; w = medir(lin); continue; }
        lin.push(...leva);
      }
      lin.push(k); w = medir(lin);
    }
    if (lin.length) out.push(lin);
    return out;
  };
  do { linhas = quebrar(); alt = linhas.length * tam * 1.38; tam -= 2; } while (alt > base - topo && tam > 24);
  tam += 2; linhas = quebrar(); alt = linhas.length * tam * 1.38;
  const cabem = Math.floor((base - topo) / (tam * 1.38)); // texto muito longo: corta com "…" (o texto completo vai junto)
  if (linhas.length > cabem) {
    linhas = linhas.slice(0, cabem); const ult = linhas[cabem - 1];
    while (ult.length > 1 && ult[ult.length - 1].n) ult.pop();
    ult[ult.length - 1] = { t: ult[ult.length - 1].t.replace(/[,;:.]?$/, "") + " …”" }; alt = cabem * tam * 1.38;
  }
  const rtl = versaoAtual().idioma === "he" && txt(is[0]) != null, dir = rtl ? -1 : 1; // hebraico: da direita para a esquerda
  g.textAlign = rtl ? "right" : "left"; g.textBaseline = "middle"; if (rtl) g.direction = "rtl";
  let y = topo + (base - topo - alt) / 2 + tam * 0.69;
  for (const lin of linhas) {
    const ws = lin.map(larguraTk), total = ws.reduce((s, w, k) => s + w + (k ? esp(lin[k - 1]) : 0), 0);
    let x = W / 2 - dir * total / 2;
    lin.forEach((k, n) => {
      if (n) x += dir * esp(lin[n - 1]);
      g.font = k.n ? fN() : fT(); g.fillStyle = k.n ? "#e7c47a" : "#f7ecdf";
      g.fillText(k.t, x, k.n ? y - tam * 0.22 : y); x += dir * ws[n];
    });
    y += tam * 1.38;
  }
  g.textAlign = "center"; g.direction = "ltr";
  g.font = `700 46px ${serif}`; g.fillStyle = "#e7c47a";
  g.fillText(`${refDeLista(i)}`, W / 2, Math.min(y + 40, 1090));
  g.font = `500 26px system-ui, sans-serif`; g.fillStyle = "rgba(247,236,223,.7)";
  g.fillText(versaoAtual().nome || versaoAtual().sigla, W / 2, Math.min(y + 92, 1140));
  // rodapé: nome do app e onde baixar
  g.fillStyle = "rgba(217,180,106,.6)"; g.fillRect(W / 2 - 60, 1170, 120, 3);
  g.font = `700 38px ${serif}`; g.fillStyle = "#f7ecdf"; g.fillText("Bíblia IA", W / 2, 1218);
  g.font = `400 25px system-ui, sans-serif`; g.fillStyle = "#e7c47a";
  g.fillText(SITE.replace(/^https?:\/\//, "").replace(/\/$/, ""), W / 2, 1262);
  return c;
}
function textoParaCompartilhar(i) {
  return `“${textoLimpo(i)}”\n— ${refDeLista(i)} (${versaoAtual().sigla})\n\n📖 Bíblia IA: grátis, sem anúncios e funciona sem internet.\n${linkDoVerso(i)}`;
}

async function compartilharVerso(i) {
  const ref = refDeLista(i), texto = textoParaCompartilhar(i), nome = `versiculo-${ref.replace(/[^\p{L}\p{N}]+/gu, "-")}.png`;
  try {
    const canvas = await cartaoDoVerso(i);
    const P = window.Capacitor?.Plugins;
    if (NATIVO && P?.Share && P?.Filesystem) { // Android: grava a imagem no cache e abre o compartilhar
      const base64 = canvas.toDataURL("image/png").split(",")[1];
      const { uri } = await P.Filesystem.writeFile({ path: "versiculo.png", data: base64, directory: "CACHE" });
      await P.Share.share({ title: ref, text: texto, files: [uri], dialogTitle: listaVs(i).length > 1 ? "Compartilhar versículos" : "Compartilhar versículo" });
      return;
    }
    const blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
    const arq = new File([blob], nome, { type: "image/png" });
    if (navigator.canShare?.({ files: [arq] })) { await navigator.share({ files: [arq], text: texto, title: ref }); return; }
    // computador: baixa a imagem e copia o texto com o link
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nome;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast((await copiar(texto)) ? "Imagem baixada e texto copiado com o link" : "Imagem baixada");
  } catch (e) {
    if (e?.name === "AbortError" || /cancel/i.test(String(e?.message || e))) return; // a pessoa desistiu
    console.error(e);
    toast((await copiar(texto)) ? "Não deu para gerar a imagem; o texto foi copiado" : "Não foi possível compartilhar");
  }
}

// Link do site com versículo (#v=João%203%3A16): abre direto no capítulo, com o versículo destacado.
function abrirLinkDeVersiculo() {
  const m = /[#&]v=([^&]+)/.exec(location.hash || "");
  if (!m) return false;
  let ref = ""; try { ref = decodeURIComponent(m[1].replace(/\+/g, " ")); } catch { return false; }
  const r = referencia(ref);
  if (!r || !r.length) return false;
  history.replaceState(null, "", location.pathname + location.search);
  fecharOverlays(); estado.plano = null; ir("ler");
  abrirCapitulo(capDe(r[0]), r[0]);
  if (/:/.test(ref) && r.length <= 30) for (const i of r.slice(1)) { // #v=João 3:16-18: destaca todos
    const el = $("#v" + VS[i]); if (!el) continue;
    el.classList.add("destaque"); setTimeout(() => el.classList.remove("destaque"), 2500);
  }
  return true;
}

// ============================================================ BUSCA POR VOZ
// Android: abre a janelinha de voz do próprio celular (VozPlugin.java). O app não pede permissão de
// microfone: quem escuta é o serviço de voz do sistema e o app recebe só o texto.
// Site no Chrome: reconhecimento de voz do navegador. Windows/Linux: o botão não aparece.
const VOZ_NATIVA = NATIVO ? window.Capacitor?.Plugins?.Voz : null;
const VozWeb = !NATIVO && !DESKTOP ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;
const idiomaBusca = () => ({ en: "en-US", es: "es-ES", fr: "fr-FR" }[versaoAtual().idioma] || "pt-BR");
let reconhecendo = null;

async function prepararMic() {
  let ok = false;
  if (VOZ_NATIVA) { try { ok = !!(await VOZ_NATIVA.disponivel()).ok; } catch { ok = false; } }
  else ok = !!VozWeb;
  $("#mic").hidden = !ok;
}

// "Primeira Coríntios capítulo treze" vira "1 Coríntios 13"; tira o ponto final que o ditado põe.
const NUM_FALADO = { um: 1, uma: 1, dois: 2, duas: 2, "três": 3, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20 };
function textoFalado(t) {
  t = t.trim().replace(/[.!?]+$/, "");
  t = t.replace(/^(primeir[oa]|1[ºª])\s+/i, "1 ").replace(/^(segund[oa]|2[ºª])\s+/i, "2 ").replace(/^(terceir[oa]|3[ºª])\s+/i, "3 ");
  const numeros = t.replace(/\b(cap[ií]tulo|vers[ií]culo)s?\b/gi, " ")
    .replace(/\b([a-zêé]+)\b/gi, (w) => NUM_FALADO[w.toLowerCase()] ?? w).replace(/\s{2,}/g, " ").trim();
  // só troca palavras por números quando vira uma referência ("João três dezesseis" -> "João 3 16")
  if (/\b(cap[ií]tulo|vers[ií]culo)\b/i.test(t) || referencia(numeros)?.length) return numeros;
  return t.replace(/\s{2,}/g, " ").trim();
}
function buscarFalado(t) {
  t = textoFalado(t);
  if (!t) return;
  $("#q").value = t;
  ir("buscar");
  executarBusca();
}

async function falarBusca() {
  const bt = $("#mic");
  if (VOZ_NATIVA) {
    if (bt.classList.contains("ouvindo")) return;
    bt.classList.add("ouvindo");
    try {
      const { texto } = await VOZ_NATIVA.ouvir({ idioma: idiomaBusca(), aviso: "Fale o que você quer encontrar na Bíblia" });
      if (texto) buscarFalado(texto);
    } catch (e) { console.error(e); toast("A busca por voz não está disponível neste celular"); }
    finally { bt.classList.remove("ouvindo"); }
    return;
  }
  if (!VozWeb) return;
  if (reconhecendo) { reconhecendo.stop(); return; } // tocar de novo para de ouvir
  const r = new VozWeb();
  reconhecendo = r;
  r.lang = idiomaBusca(); r.interimResults = true; r.maxAlternatives = 1;
  let final = "";
  r.onresult = (e) => {
    let t = ""; for (const res of e.results) t += res[0].transcript;
    $("#q").value = t;
    if (e.results[e.results.length - 1].isFinal) final = t;
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") toast("Permita o microfone no navegador para buscar falando");
    else if (e.error !== "no-speech" && e.error !== "aborted") toast("Não entendi. Toque no microfone e tente de novo");
  };
  r.onend = () => { reconhecendo = null; bt.classList.remove("ouvindo"); if (final.trim()) buscarFalado(final); };
  bt.classList.add("ouvindo"); toast("Pode falar…");
  try { r.start(); } catch { reconhecendo = null; bt.classList.remove("ouvindo"); }
}

// ============================================================ VERSÍCULO DO DIA
// Todo dia um versículo da lista de web/vdia.json (feita pelo preparar_vdia.py). A IA escolhe, dentro
// da lista, os que mais combinam com o que a pessoa leu e abriu nos últimos dias (embeddings guardados,
// sem o modelo e sem internet); 1 dia em cada 4 é uma surpresa fora desse tema. Tudo fica no aparelho.
// No Android, os próximos 14 dias vão para o widget da tela inicial (ele funciona mesmo sem abrir o app).
let VDIA = null;              // [{i, ref, t}]
const DIAS_WIDGET = 14;
const dataLocal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const capDe = (i) => capId[LV[i]][CP[i] - 1];
function semente(s) { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

function registrarLeitura(cap, verso = null) {
  S.lidos = [cap, ...(S.lidos || []).filter((c) => c !== cap)].slice(0, 20);
  if (verso !== null) registrarInteresse(verso); else salvar();
}
function registrarInteresse(i) {
  S.interesse = [i, ...(S.interesse || []).filter((x) => x !== i)].slice(0, 30);
  salvar();
}

// Média dos embeddings do que a pessoa leu/abriu (os mais recentes pesam mais).
function vetorInteresse() {
  if (!EMB) return null;
  const dim = B.dims, v = new Float32Array(dim);
  let peso = 0;
  const somar = (i, p) => { const o = i * dim; for (let j = 0; j < dim; j++) v[j] += EMB[o + j] * p; peso += p; };
  (S.interesse || []).slice(0, 20).forEach((i, k) => { if (i >= 0 && i < N) somar(i, 2 / (1 + k * 0.2)); });
  (S.lidos || []).slice(0, 10).forEach((c, k) => {
    const C = CAPS[c]; if (!C) return;
    const n = C.fim - C.ini, passo = Math.max(1, Math.floor(n / 8)), qtd = Math.ceil(n / passo);
    for (let i = C.ini; i < C.fim; i += passo) somar(i, 1 / (1 + k * 0.3) / qtd);
  });
  return peso ? v : null;
}

function escolherVdia(data, vet, usados) {
  const r = semente("vdia " + data);
  let cand = VDIA.filter((x) => !usados.has(x.i));
  if (cand.length < 20) cand = VDIA.slice();
  if (vet && r % 4 !== 0) { // 3 dias em 4: perto do que a pessoa tem lido
    const dim = B.dims;
    cand = cand.map((x) => { let a = 0; const o = x.i * dim; for (let j = 0; j < dim; j++) a += EMB[o + j] * vet[j]; return [x, a]; })
      .sort((a, b) => b[1] - a[1]).slice(0, 12).map((a) => a[0]);
  }
  return cand[(r >>> 3) % cand.length];
}

// Texto para mostrar: a versão que a pessoa lê (português, inglês, espanhol, francês) ou a Almeida.
function textoVdia(x) {
  const V = versaoAtual();
  if (V.id === "almeida" || V.idioma === "he" || V.idioma === "el") return x.t;
  const t = txt(x.i);
  return t ? limpar(t).replace(/\s+([,;:.!?])/g, "$1").replace(/\s{2,}/g, " ").trim() : x.t;
}

async function planejarVdia() {
  if (!VDIA) {
    try { VDIA = await (await fetch("vdia.json")).json(); } catch (e) { console.error(e); return null; }
  }
  if (!VDIA.length) return null;
  const agora = new Date(), datas = [];
  for (let k = 0; k < DIAS_WIDGET; k++) datas.push(dataLocal(new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + k)));
  const M = (S.vdia ||= {});
  const antigos = Object.keys(M).filter((d) => d < datas[0]).sort();
  for (const d of antigos.slice(0, Math.max(0, antigos.length - 90))) delete M[d];
  const usados = new Set(antigos.map((d) => M[d]));
  const vet = vetorInteresse();
  datas.forEach((d, k) => {
    if (k === 0 && VDIA.some((x) => x.i === M[d])) { usados.add(M[d]); return; } // o de hoje não muda depois de escolhido
    const x = escolherVdia(d, vet, usados);
    M[d] = x.i; usados.add(x.i);
  });
  salvar();
  const porI = new Map(VDIA.map((x) => [x.i, x]));
  return datas.map((d) => { const x = porI.get(M[d]); return { d, i: x.i, ref: x.ref, t: textoVdia(x) }; });
}

async function atualizarVdia() {
  const lista = await planejarVdia();
  if (!lista) return;
  estado.vdia = lista[0];
  mostrarVdia();
  if (PREFS) {
    try {
      const dias = Object.fromEntries(lista.map((x) => [x.d, { ref: x.ref, t: x.t, i: x.i }]));
      await PREFS.set({ key: "vdia", value: JSON.stringify({ v: 1, dias }) });
    } catch (e) { console.error("widget", e); }
  }
}

function mostrarVdia() {
  const x = estado.vdia; if (!x) return;
  $("#vdiaTxt").textContent = x.t;
  $("#vdiaRef").textContent = x.ref;
  vdiaVisivel();
  if (estado.view === "mais") renderVdiaMais();
}
// No computador o versículo do dia fica no botão da barra e abre como janelinha
function vdiaPop(abrir) {
  if (abrir && !estado.vdia) return;
  document.body.classList.toggle("vdia-pop", !!abrir);
  $("#btnVdia").setAttribute("aria-expanded", String(!!abrir));
  if (abrir && estado.vdia) { S.vdiaVisto = estado.vdia.d; salvar(); $("#btnVdia").classList.remove("novo"); }
}
function vdiaVisivel() {
  $("#vdia").hidden = !estado.vdia || S.vdiaVisto === estado.vdia.d || !!estado.plano;
  $("#btnVdia").hidden = !estado.vdia;
  $("#btnVdia").classList.toggle("novo", !!estado.vdia && S.vdiaVisto !== estado.vdia.d);
}
function renderVdiaMais() {
  const x = estado.vdia, el = $("#vdiaMais");
  if (!x) return;
  el.innerHTML = `<p class="vt">${esc(x.t)}</p><p class="vr">${esc(x.ref)}</p>
    <div class="bts2"><button type="button" class="btn" id="vdiaLerMais">Ler o capítulo</button>
    <button type="button" class="btn sec" id="vdiaCompMais">Compartilhar</button></div>
    <p class="mut" style="margin-top:12px">A IA escolhe o versículo de cada dia pensando no que você tem lido, aqui mesmo no aparelho.</p>` +
    (ANDROID ? `<p class="mut"><strong>Na tela inicial do celular:</strong> toque e segure num espaço vazio da tela inicial › <em>Widgets</em> › <em>Bíblia IA</em> › arraste o <em>Versículo do dia</em>. Ele troca sozinho todo dia, mesmo sem abrir o app.</p>` : "");
}
function lerVdia() {
  const x = estado.vdia; if (!x) return;
  S.vdiaVisto = x.d; salvar(); $("#vdia").hidden = true;
  fecharOverlays(); estado.plano = null; ir("ler");
  abrirCapitulo(capDe(x.i), x.i);
}

// Tocou no widget: o Android guarda o versículo em "abrir_vdia"; o app abre direto no capítulo.
async function abrirPeloWidget() {
  if (!PREFS) return;
  try {
    const { value } = await PREFS.get({ key: "abrir_vdia" });
    if (value == null) return;
    await PREFS.remove({ key: "abrir_vdia" });
    const i = parseInt(value, 10);
    if (!(i >= 0 && i < N)) return;
    if (estado.vdia && estado.vdia.i === i) { S.vdiaVisto = estado.vdia.d; salvar(); $("#vdia").hidden = true; }
    fecharOverlays(); estado.plano = null; ir("ler");
    abrirCapitulo(capDe(i), i);
  } catch (e) { console.error(e); }
}

// ============================================================ início
function ligarEventos() {
  document.querySelectorAll("#abas button").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.v === "planos") estado.planoAberto = null;
    if (b.dataset.v === estado.view && b.dataset.v === "planos") renderPlanos();
    ir(b.dataset.v);
    if (b.dataset.v === "buscar") setTimeout(() => !$("#q").value && $("#q").focus(), 50);
  }));
  // leitor
  // no computador, "Livros" abre a lista de livros e a referência abre os capítulos do livro atual
  const noPC = () => matchMedia("(min-width:1100px) and (hover:hover) and (pointer:fine)").matches;
  $("#btnRef").addEventListener("click", () => abrirSeletor(noPC() ? CAPS[estado.cap].b : null));
  $("#btnLivros").addEventListener("click", () => abrirSeletor());
  document.querySelectorAll(".irBusca").forEach((b) => b.addEventListener("click", () => $("#abas button[data-v=buscar]").click()));
  $("#btnVdia").addEventListener("click", (e) => { e.stopPropagation(); vdiaPop(!document.body.classList.contains("vdia-pop")); });
  document.addEventListener("click", (e) => { if (document.body.classList.contains("vdia-pop") && !e.target.closest("#vdia")) vdiaPop(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") vdiaPop(false); });
  $("#selFechar").addEventListener("click", () => history.back());
  $("#selConteudo").addEventListener("click", (e) => {
    const bt = e.target.closest("button"); if (!bt) return;
    if (bt.dataset.ordem) { S.ordem = bt.dataset.ordem; salvar(); return abrirSeletor(); }
    if (bt.dataset.livros) return abrirSeletor();
    if (bt.dataset.b !== undefined) {
      const b = +bt.dataset.b;
      if (B.livros[b].caps.length === 1) { estado.plano = null; history.back(); abrirCapitulo(capId[b][0]); }
      else abrirSeletor(b);
    } else if (bt.dataset.id !== undefined) { estado.plano = null; history.back(); abrirCapitulo(+bt.dataset.id); }
  });
  $("#ant").addEventListener("click", () => navegar(-1));
  $("#prox").addEventListener("click", () => navegar(1));
  $("#mic").addEventListener("click", falarBusca);
  $("#folhaCompartilhar").addEventListener("click", () => { if (folhaI != null) compartilharVerso(folhaI); });
  $("#vdiaCompartilhar").addEventListener("click", () => { if (estado.vdia) compartilharVerso(estado.vdia.i); });
  window.addEventListener("hashchange", abrirLinkDeVersiculo);
  $("#vdiaLer").addEventListener("click", lerVdia);
  ["#vdiaFechar", "#vdiaLer", "#vdiaCompartilhar"].forEach((q) => $(q).addEventListener("click", () => vdiaPop(false)));
  $("#vdiaFechar").addEventListener("click", () => { if (estado.vdia) { S.vdiaVisto = estado.vdia.d; salvar(); } vdiaVisivel(); });
  $("#vdiaMais").addEventListener("click", (e) => {
    if (e.target.id === "vdiaLerMais") lerVdia();
    else if (e.target.id === "vdiaCompMais" && estado.vdia) compartilharVerso(estado.vdia.i);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { abrirPeloWidget(); if (estado.vdia && estado.vdia.d !== dataLocal()) atualizarVdia(); }
    else atualizarVdia(); // ao sair do app: o widget já recebe os próximos dias com o que foi lido agora
  });
  $("#planoSair").addEventListener("click", () => { estado.plano = null; atualizarNavCap(); S.cap = estado.cap; salvar(); });
  const fonte = (d) => { S.fonte = Math.max(15, Math.min(28, S.fonte + d)); document.documentElement.style.setProperty("--fs", S.fonte + "px"); salvar(); };
  $("#btnVersao").addEventListener("click", () => abrirFolha2(htmlVersoes()));
  $("#folha2").addEventListener("click", (e) => {
    if (e.target.closest("a[data-baixar]")) { toast("Baixando… veja as notificações / downloads"); setTimeout(() => history.back(), 400); return; }
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.fechar) history.back();
    else if (b.dataset.fonte) fonte(+b.dataset.fonte);
    else if (b.dataset.versao) { history.back(); trocarVersao(b.dataset.versao); }
  });
  $("#folhaComparar").addEventListener("click", () => { const i = folhaI; $("#folha").hidden = true; history.replaceState({ v: estado.view }, ""); compararVersoes(i); });
  document.documentElement.style.setProperty("--fs", S.fonte + "px");
  const tocarVs = (e) => {
    const p = e.target.closest(".vs"); if (!p || !(e.type === "click" || e.key === "Enter")) return;
    if (mv.ativo) alternarSelecao(+p.dataset.i); else abrirFolha(+p.dataset.i);
  };
  $("#capitulo").addEventListener("click", tocarVs);
  $("#capitulo").addEventListener("keydown", tocarVs);
  // folha
  $("#fundo").addEventListener("click", () => history.back());
  $("#folhaFechar").addEventListener("click", () => history.back());
  $("#folhaVarios").addEventListener("click", () => {
    const i = folhaI; $("#folha").hidden = $("#fundo").hidden = true;
    history.replaceState({ v: estado.view, ov: "mv" }, ""); // o "voltar" do celular sai da seleção
    entrarSelecao(i);
  });
  $("#mvComp").addEventListener("click", () => { if (mv.is.size) compartilharVerso([...mv.is]); });
  $("#mvCopiar").addEventListener("click", async () => {
    const is = [...mv.is]; if (!is.length) return;
    const ok = await copiar(`${textoLimpo(is)} (${refDeLista(is)}, ${versaoAtual().sigla})`);
    toast(ok ? (is.length > 1 ? "Versículos copiados" : "Versículo copiado") : "Não foi possível copiar");
  });
  $("#mvSair").addEventListener("click", fecharSelecao);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && mv.ativo) fecharSelecao(); });
  $("#folhaSem").addEventListener("click", () => { const i = folhaI; $("#folha").hidden = $("#fundo").hidden = true; mostrarSemelhantes(i); });
  $("#folhaCopiar").addEventListener("click", async () => {
    const ok = await copiar(`${limpar(txtOu(folhaI))} (${refDe(folhaI)}, ${versaoAtual().sigla})`);
    toast(ok ? "Versículo copiado" : "Não foi possível copiar");
  });
  // busca
  let timer;
  $("#f").addEventListener("submit", (e) => { e.preventDefault(); $("#q").blur(); executarBusca(); });
  $("#q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(executarBusca, 350); });
  $("#chips").addEventListener("click", (e) => { if (e.target.tagName === "BUTTON") { $("#q").value = e.target.textContent; executarBusca(); } });
  document.querySelectorAll(".modos button").forEach((b) => b.addEventListener("click", () => {
    estado.modo = b.dataset.m;
    document.querySelectorAll(".modos button").forEach((x) => x.setAttribute("aria-pressed", x === b));
    if (estado.semDe === null) executarBusca();
  }));
  $("#origem").addEventListener("click", (e) => {
    const b = e.target.closest("[data-abrir]"); if (!b) return;
    const i = +b.dataset.abrir; estado.plano = null; ir("ler"); abrirCapitulo(capId[LV[i]][CP[i] - 1], i);
  });
  const tocarRes = (e) => {
    const sem = e.target.closest("[data-sem]");
    if (sem) { e.stopPropagation(); return mostrarSemelhantes(+sem.dataset.sem); }
    const li = e.target.closest("li.res");
    if (li && (e.type === "click" || e.key === "Enter")) {
      const i = +li.dataset.i;
      estado.plano = null; ir("ler"); abrirCapitulo(capId[LV[i]][CP[i] - 1], i);
    }
  };
  $("#lista").addEventListener("click", tocarRes);
  $("#lista").addEventListener("keydown", tocarRes);
  // voz
  $("#btnOuvir").addEventListener("click", () => (voz.ativo ? pararAudio() : ouvir()));
  $("#plPausa").addEventListener("click", pausarAudio);
  $("#plParar").addEventListener("click", pararAudio);
  $("#folhaOuvir").addEventListener("click", () => { const i = folhaI; history.back(); setTimeout(() => ouvir(i), 50); });
  if (temVoz && !TTS_NATIVO) { speechSynthesis.cancel(); speechSynthesis.addEventListener?.("voiceschanged", () => estado.view === "mais" && renderMais()); }
  // IA
  $("#iaDeNovo").addEventListener("click", () => { estado.iaErro = null; carregarIA(); });
  // aba Mais
  $("#v-mais").addEventListener("click", (e) => {
    const id = e.target.id;
    if (id === "btnBaixar") baixarTudo();
    else if (id === "btnApagar") apagarDownload();
    else if (id === "btnIAdeNovo") { estado.iaErro = null; carregarIA(); }
    else if (id === "btnPix") copiar(APOIO.pix).then((ok) => toast(ok ? "Chave Pix copiada" : "Não foi possível copiar"));
    else if (id === "btnTestarVoz") { if (temVoz) { voz.token++; pararFala(); falar(limpar(txtOu(0)), () => {}); } }
  });
  $("#v-mais").addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "selVoz") { S.vozes = S.vozes || {}; S.vozes[idiomaAtual()] = t.value; }
    else if (t.id === "chkCont") S.continuar = t.checked;
    else if (t.id === "chkAcomp") S.acompanhar = t.checked;
    salvar();
  });
  $("#v-mais").addEventListener("input", (e) => {
    if (e.target.id === "velVoz") { S.velocidade = +e.target.value; $("#velTxt").textContent = S.velocidade.toFixed(1) + "×"; salvar(); }
  });
  // planos
  $("#planosConteudo").addEventListener("click", (e) => {
    const card = e.target.closest(".plano");
    if (card) { renderPlano(card.dataset.p); window.scrollTo(0, 0); return; }
    const bt = e.target.closest("[data-acao]"); if (!bt) return;
    const { acao, p } = bt.dataset, d = +bt.dataset.d;
    if (acao === "voltar") { estado.planoAberto = null; renderPlanos(); }
    else if (acao === "comecar") { S.planos[p] = { inicio: hojeISO(), feitos: [] }; salvar(); renderPlano(p); }
    else if (acao === "ler") lerPlano(p, d);
    else if (acao === "marcar") {
      if (!S.planos[p]) S.planos[p] = { inicio: hojeISO(), feitos: [] };
      const f = S.planos[p].feitos, k = f.indexOf(d);
      if (k >= 0) f.splice(k, 1); else f.push(d);
      salvar(); const y = window.scrollY; renderPlano(p); window.scrollTo(0, y);
    } else if (acao === "reiniciar") {
      if (bt.dataset.conf) { delete S.planos[p]; salvar(); renderPlano(p); toast("Plano recomeçado"); }
      else { bt.dataset.conf = "1"; bt.textContent = "Toque de novo para confirmar"; }
    }
  });
  $("#planosConteudo").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.classList.contains("plano")) e.target.click(); });
}

async function iniciar() {
  try {
    const r = await fetch("biblia.json");
    if (!r.ok) throw new Error(r.status);
    B = await r.json();
  } catch (e) {
    $("#carregaTxt").textContent = "Não achei biblia.json. Rode bash celular.sh no notebook.";
    return;
  }
  prepararTexto();
  document.querySelectorAll(".credito").forEach((el) => (el.textContent = "Made by " + APOIO.autor));
  VER.almeida = { ...B.versoes[0], textos: B.textos };
  if (S.versao && S.versao !== "almeida") { try { await carregarVersao(S.versao); } catch { S.versao = "almeida"; } }
  if (!VER[S.versao]) S.versao = "almeida";
  ligarEventos();
  $("#btnVersao").textContent = versaoAtual().sigla;
  history.replaceState({ v: "ler" }, "");
  ir("ler", false);
  abrirCapitulo(Math.min(S.cap || 0, CAPS.length - 1), null, false);
  $("#carregando").hidden = true;
  $("#lista").innerHTML = `<li class="vazio">Digite uma palavra, um tema ou uma referência.</li>`;
  setTimeout(() => { prepararIndice(); if (!window.__semIA) carregarIA(); else carregarEmbeddings(); }, 50);
  abrirPeloWidget();
  abrirLinkDeVersiculo();
  prepararMic();
  setTimeout(async () => { if (!window.__semIA) await carregarEmbeddings(); atualizarVdia(); }, 200);
  setTimeout(() => { autoAtualizarGuardado(); verificarNovaVersao(); }, 4000); // depois que tudo abriu
  setTimeout(oferecerApp, 1500);
  window.__app = { cartaoDoVerso, textoParaCompartilhar, compartilharVerso, refDeLista, linkDoVerso, mv, entrarSelecao, alternarSelecao, sairSelecao, acharTema, textoFalado, planejarVdia, atualizarVdia, vetorInteresse, dataLocal, get VDIA() { return VDIA; }, novaVersao, verificarNovaVersao, autoAtualizarGuardado, B, estado, buscar, semelhantes, refDe, diasDoPlano, PLANOS, CAPS, rotuloDia, minutos, voz, trocarVersao, VER, txtOu, S, get EMB() { return EMB; } }; // usado nos testes
  if (!INSTALADO && "serviceWorker" in navigator && self.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
}

iniciar();

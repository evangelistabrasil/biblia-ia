#!/usr/bin/env bash
# Bíblia IA — publica uma nova versão de ponta a ponta:
#   GitHub (site + instaladores) → espera a compilação → baixa o .aab → envia para a Play Store (Teste fechado)
#
# Uso:  bash ~/biblia-ia/atualizar.sh 1.0.24 "O que mudou nesta versão"
set -euo pipefail
REPO="evangelistabrasil/biblia-ia"
V="${1:-}"; NOTAS="${2:-Correções e melhorias.}"
ok(){ printf '\033[32m✔ %s\033[0m\n' "$*"; }; pare(){ printf '\033[31m✗ %s\033[0m\n' "$*"; exit 1; }

[ -n "$V" ] || pare 'falta o número da versão. Exemplo:  bash ~/biblia-ia/atualizar.sh 1.0.24 "O que mudou"'
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || pare "versão inválida: $V (use o formato 1.0.24)"
cd ~/biblia-ia
[ -f ~/enviar_play.py ] || pare "não achei ~/enviar_play.py"
[ -f ~/.play-chave.json ] || pare "não achei a chave ~/.play-chave.json"

# 1) proteções: versão nova e mudanças de verdade
git fetch -q --tags origin || true
git rev-parse -q --verify "refs/tags/v$V" >/dev/null && pare "a versão v$V já existe. Use um número maior."
# compara com a última versão publicada (tag v*), não só com o que falta enviar:
# assim mudanças que já foram para o GitHub (ex.: feitas pelo Claude) também contam
ULTIMA="$(git tag -l 'v*' --sort=-v:refname | head -n1)"
mudou="$(git status --porcelain)$(git rev-list origin/main..HEAD 2>/dev/null || true)$([ -n "$ULTIMA" ] && git rev-list "$ULTIMA"..origin/main 2>/dev/null || true)"
[ -n "$mudou" ] || { echo "Nada mudou no app desde a última versão publicada. Nada foi enviado."; exit 0; }

echo "Vai publicar a versão $V"
echo "Notas: $NOTAS"
read -r -p "Continuar? (s/n) " r; [[ "$r" =~ ^[sS] ]] || { echo "Cancelado."; exit 0; }

# 2) GitHub
bash publicar_github.sh --versao "$V"

# 3) espera a compilação da tag v$V
echo "→ esperando a compilação começar…"
ID=""
for _ in $(seq 1 30); do
  ID=$(gh run list -R "$REPO" --branch "v$V" -L 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)
  [ -n "$ID" ] && break; sleep 10
done
[ -n "$ID" ] || pare "a compilação não apareceu. Veja: https://github.com/$REPO/actions"
echo "→ compilando (uns 5 a 30 minutos)…"
gh run watch "$ID" -R "$REPO" --exit-status --interval 30 >/dev/null || pare "a compilação falhou. Veja: gh run view $ID -R $REPO --log-failed"
ok "compilação terminada"

# 4) baixa o .aab
DEST=~/biblia-ia/loja/v$V
rm -rf "$DEST"; mkdir -p "$DEST"
gh run download "$ID" -R "$REPO" -n loja-android -D "$DEST"
AAB=$(find "$DEST" -name '*.aab' | head -1)
[ -n "$AAB" ] || pare "não achei o .aab em $DEST"
ok "baixado: $AAB"

# 5) Play Store
python3 ~/enviar_play.py --app bibliaia --aab "$AAB" --faixa alpha --notas "$NOTAS" --sim
ok "versão $V publicada no GitHub e enviada para a Play Store"

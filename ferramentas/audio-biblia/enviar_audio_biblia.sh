#!/usr/bin/env bash
# Bíblia IA — envia os áudios de ~/biblia-audio para o Cloud Storage (pasta audio/biblia, leitura pública).
# Envia só o que é novo. Usa o mesmo armazenamento dos áudios do curso Evans (mesmas regras, 5 GB grátis).
# Uso: bash ferramentas/audio-biblia/enviar_audio_biblia.sh
# Made by Evangelista PS
set -euo pipefail
BUCKET="gs://curso-de-frances-evans.firebasestorage.app"
ORIGEM="$HOME/biblia-audio"
command -v gcloud >/dev/null || { echo "Falta o gcloud (o mesmo do curso)."; exit 1; }
[ -d "$ORIGEM" ] || { echo "Não achei $ORIGEM. Gere os áudios antes (gerar_nt.py)."; exit 1; }
echo "Enviando os áudios de $ORIGEM para $BUCKET/audio/biblia ..."
gcloud storage rsync "$ORIGEM" "$BUCKET/audio/biblia" \
  --exclude='.*\.(json|html|tmp)$|\..*' \
  --cache-control='public, max-age=31536000, immutable' \
  --content-type='audio/mpeg' \
  --project=curso-de-frances-evans
echo "✓ Áudios da Bíblia enviados."

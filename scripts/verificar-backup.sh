#!/usr/bin/env bash
# Rodar em estação privada com o certificado e a chave privada de decifragem. Não restaura dados.
set -euo pipefail
umask 077
[[ $# == 3 && "$1" == *.dump.cms ]] || { echo "Uso: bash scripts/verificar-backup.sh /caminho/workflow-....dump.cms certificado-publico.crt chave-privada.pem" >&2; exit 1; }
arq="$(realpath -- "$1")"
[[ -f "$arq.sha256" ]] || { echo "Checksum ausente." >&2; exit 1; }
# Não permite que o manifesto processe / leia arquivos arbitrários.
esperado="$(awk 'NR==1 {print $1}' "$arq.sha256")"
[[ "$esperado" =~ ^[0-9a-f]{64}$ ]] || { echo "Checksum inválido." >&2; exit 1; }
calculado="$(sha256sum -- "$arq" | awk '{print $1}')"
[[ "$calculado" == "$esperado" ]] || { echo "Checksum não corresponde." >&2; exit 1; }
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
openssl cms -decrypt -binary -inform DER -in "$arq" -recip "$2" -inkey "$3" -out "$tmp/base.dump"
pg_restore --list "$tmp/base.dump" > /dev/null
pg_restore --file=/dev/null "$tmp/base.dump"
echo "Checksum, decifragem e leitura integral OK. Ainda é necessário ensaiar a restauração num banco isolado."

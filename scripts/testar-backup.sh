#!/usr/bin/env bash
# Teste real de OpenSSL CMS e SHA-256, utilizando exclusivamente dados fictícios.
set -euo pipefail
umask 077
base="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
tmp="$(mktemp -d)";trap 'rm -rf -- "$tmp"' EXIT
mkdir -m 700 "$tmp/chaves" "$tmp/bin" "$tmp/saida"
# Sem passphrase apenas para a chave efêmera e fictícia deste teste.
openssl req -x509 -newkey rsa:3072 -nodes -keyout "$tmp/chaves/privada.pem" -out "$tmp/chaves/publica.crt" -days 1 -subj "/CN=WorkFlow Teste" >/dev/null 2>&1
export WF_BACKUP_CERT_FINGERPRINT="$(openssl x509 -in "$tmp/chaves/publica.crt" -noout -fingerprint -sha256 | cut -d= -f2)"
export WF_BACKUP_CERT_PUBLICO="$(cat "$tmp/chaves/publica.crt")"
export WF_BACKUP_DATABASE_URL="postgresql://teste:senha-ficticia@db.example.invalid:5432/postgres"
export WF_BACKUP_CA_CERT="$tmp/ca.crt" WF_BACKUP_DIR="$tmp/saida"
touch "$WF_BACKUP_CA_CERT"
# Não abre conexão: substitui pg_dump/pg_restore por adaptadores de teste.
cat > "$tmp/bin/pg_dump" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "$PGSSLMODE" == verify-full && -r "$PGSSLROOTCERT" && "$PGHOST" == db.example.invalid && "$PGDATABASE" == postgres && "$PGUSER" == teste && -f "$PGPASSFILE" ]]
[[ "$*" != *senha-ficticia* && -z "${PGPASSWORD:-}" && -z "${WF_BACKUP_DATABASE_URL:-}" ]]
grep -qx "db.example.invalid:5432:postgres:teste:senha-ficticia" "$PGPASSFILE"
[[ "${WF_SIMULAR_FALHA:-}" != sim ]] || exit 4
for a in "$@";do [[ "$a" == --file=* ]] && printf 'DADOS-EXCLUSIVAMENTE-FICTICIOS\n' > "${a#--file=}";done
SH
cat > "$tmp/bin/pg_restore" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "$#" == 2 ]]
[[ "$1" == --list || "$1" == --file=/dev/null ]]
grep -qx DADOS-EXCLUSIVAMENTE-FICTICIOS "$2"
SH
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH"
bash "$base/backup-workflow.sh"
shopt -s nullglob
arquivos=("$WF_BACKUP_DIR"/*.dump.cms)
[[ "${#arquivos[@]}" == 1 ]]
arquivo="${arquivos[0]}"
[[ -f "$arquivo.sha256" ]]
[[ "$(stat -c %a "$arquivo")" == 600 ]]
[[ "$(stat -c %a "$arquivo.sha256")" == 600 ]]
if grep -aq 'DADOS-EXCLUSIVAMENTE-FICTICIOS' "$arquivo"; then exit 1; fi
bash "$base/verificar-backup.sh" "$arquivo" "$tmp/chaves/publica.crt" "$tmp/chaves/privada.pem"
if WF_BACKUP_CERT_FINGERPRINT="$(printf '%064d' 0)" bash "$base/backup-workflow.sh" >/dev/null 2>&1;then exit 1;fi
if WF_BACKUP_DATABASE_URL="$WF_BACKUP_DATABASE_URL?sslmode=disable" bash "$base/backup-workflow.sh" >/dev/null 2>&1;then exit 1;fi
if WF_SIMULAR_FALHA=sim bash "$base/backup-workflow.sh" >/dev/null 2>&1;then exit 1;fi
arquivos=("$WF_BACKUP_DIR"/*.dump.cms);[[ "${#arquivos[@]}" == 1 ]]
[[ -z "$(find "$WF_BACKUP_DIR" -name '*.dump' -o -name '.wf-tmp.*')" ]]
printf 'x' >> "$arquivo"
if bash "$base/verificar-backup.sh" "$arquivo" "$tmp/chaves/publica.crt" "$tmp/chaves/privada.pem" >/dev/null 2>&1;then exit 1;fi
truncate -s -1 "$arquivo"
python3 - "$arquivo" <<'PY_TAMPER'
from pathlib import Path
import sys
p=Path(sys.argv[1]); b=bytearray(p.read_bytes()); b[-5]^=1; p.write_bytes(b)
PY_TAMPER
sha256sum "$arquivo" > "$arquivo.sha256"
if bash "$base/verificar-backup.sh" "$arquivo" "$tmp/chaves/publica.crt" "$tmp/chaves/privada.pem" >/dev/null 2>&1;then exit 1;fi
echo "Backup: criptografia e decifragem reais, checksum, TLS exigido, falhas sem arquivos parciais — OK (pg_dump/pg_restore simulados)."

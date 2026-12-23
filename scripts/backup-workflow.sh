#!/usr/bin/env bash
# Cria uma cópia lógica do schema workflow e cifra com a chave PÚBLICA indicada.
# Não altera o banco, não envia dados a terceiros e não grava dumps no repositório.
set -euo pipefail
umask 077
fail(){ printf '%s\n' "$*" >&2; exit 1; }
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
: "${WF_BACKUP_DATABASE_URL:?Defina WF_BACKUP_DATABASE_URL por variável secreta}"
: "${WF_BACKUP_CERT_PUBLICO:?Defina o certificado público de backup}"
: "${WF_BACKUP_CERT_FINGERPRINT:?Defina o fingerprint SHA-256 do certificado}"
: "${WF_BACKUP_DIR:?Defina a pasta privada de saída fora do repositório}"
ca="${WF_BACKUP_CA_CERT:-$repo/supabase-ca.crt}"
[[ -r "$ca" ]] || fail "Certificado CA indisponível."
case "$WF_BACKUP_DATABASE_URL" in
  postgres://*|postgresql://*) ;;
  *) fail "A URL precisa ser PostgreSQL.";;
esac
# Impede que parâmetros da URI desativem a verificação do certificado.
[[ "$WF_BACKUP_DATABASE_URL" != *\?* && "$WF_BACKUP_DATABASE_URL" != *\#* ]] || fail "Use uma URI sem query ou fragmento; encode caracteres especiais da senha."
[[ "$WF_BACKUP_DATABASE_URL" =~ ^postgres(ql)?://[^/@:]+:[^/@]+@[a-zA-Z0-9.-]+(:[0-9]+)?/[^/]+$ ]] || fail "URI deve informar usuário, senha, host DNS e banco explícitos."
fpr="${WF_BACKUP_CERT_FINGERPRINT^^}";fpr="${fpr//:/}"
[[ "$fpr" =~ ^[0-9A-F]{64}$ ]] || fail "Fingerprint inválido."
for cmd in pg_dump pg_restore openssl sha256sum realpath flock python3; do command -v "$cmd" >/dev/null || fail "Ferramenta ausente: $cmd"; done
dest="$(realpath -m -- "$WF_BACKUP_DIR")"
[[ "$dest" != "/" && "$dest" != "$repo" && "$dest" != "$repo/"* ]] || fail "Backups não podem ficar no repositório."
if [[ ! -d "$dest" ]]; then mkdir -p -m 700 -- "$dest"; fi
# Não altera permissões de diretórios preexistentes do usuário.
[[ "$(stat -c %a "$dest")" == 700 && "$(stat -c %u "$dest")" == "$(id -u)" ]] || fail "Use diretório exclusivo de backup com permissão 700 e pertencente ao executor."
exec 9>"$dest/.backup.lock"
flock -n 9 || fail "Já existe um backup em execução."
tmp="$(mktemp -d "$dest/.wf-tmp.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Somente certificado X.509 público. Nenhuma chave privada deve chegar ao executor.
if grep -q 'PRIVATE KEY' <<< "$WF_BACKUP_CERT_PUBLICO"; then fail "Não utilize chave privada no executor."; fi
printf '%s\n' "$WF_BACKUP_CERT_PUBLICO" > "$tmp/publico.pem"
unset WF_BACKUP_CERT_PUBLICO
openssl x509 -in "$tmp/publico.pem" -noout -checkend 0 >/dev/null || fail "Certificado público inválido ou vencido."
atual="$(openssl x509 -in "$tmp/publico.pem" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':')"
[[ "$atual" == "$fpr" ]] || fail "Fingerprint diferente do certificado autorizado."
bits="$(openssl x509 -in "$tmp/publico.pem" -noout -pubkey | openssl pkey -pubin -text -noout | sed -n 's/^Public-Key: (\([0-9]*\) bit).*$/\1/p')"
[[ "$bits" =~ ^[0-9]+$ && "$bits" -ge 3072 ]] || fail "Utilize certificado RSA de pelo menos 3072 bits."
# Separa a URI internamente. libpq recebe host/banco/usuário e um pgpass privado;
# a senha não é enviada como argumento de processo nem fica em PGPASSWORD.
python3 - "$tmp" "$ca" <<'PY_DUMP'
import os, sys, subprocess
from urllib.parse import urlsplit, unquote

tmp, ca = sys.argv[1:]
try:
    url = urlsplit(os.environ["WF_BACKUP_DATABASE_URL"])
    host, port = url.hostname, url.port or 5432
    usuario, senha, banco = map(unquote, (url.username or "", url.password or "", url.path[1:]))
    assert host and 0 < port < 65536 and usuario and senha and banco
    assert all(not any(c in v for c in "\r\n\0") for v in (host, usuario, senha, banco))
    def pg_esc(v):
        return str(v).replace("\\", "\\\\").replace(":", "\\:")
    pgpass = os.path.join(tmp, "pgpass")
    with open(pgpass, "x", encoding="utf-8") as f:
        f.write(":".join(map(pg_esc, (host, port, banco, usuario, senha)))+"\n")
    os.chmod(pgpass, 0o600)
except Exception:
    sys.exit("URI de backup inválida.")
env = {k:v for k,v in os.environ.items() if not k.startswith("PG") and k!="WF_BACKUP_DATABASE_URL"}
env.update(PGHOST=host, PGPORT=str(port), PGUSER=usuario, PGDATABASE=banco,
           PGPASSFILE=pgpass, PGSSLMODE="verify-full", PGSSLROOTCERT=os.path.realpath(ca),
           PGCONNECT_TIMEOUT="20")
try:
    r = subprocess.run(["pg_dump", "--no-password", "--format=custom", "--schema=workflow", "--file="+os.path.join(tmp,"base.dump")], env=env)
    sys.exit(r.returncode)
finally:
    os.unlink(pgpass)
PY_DUMP
unset WF_BACKUP_DATABASE_URL
[[ -s "$tmp/base.dump" ]] || fail "Arquivo de backup vazio."
pg_restore --list "$tmp/base.dump" > /dev/null
# Lê/descomprime o arquivo inteiro, gerando SQL para /dev/null; NÃO conecta a um banco.
pg_restore --file=/dev/null "$tmp/base.dump"
nome="workflow-$(date -u +%Y%m%dT%H%M%SZ)-${tmp##*.}.dump.cms"
# CMS AuthEnvelopedData: AES-256-GCM com chave de conteúdo protegida por RSA-OAEP SHA-256.
openssl cms -encrypt -binary -aes-256-gcm -in "$tmp/base.dump" -outform DER -out "$tmp/$nome" \
  -recip "$tmp/publico.pem" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 -keyopt rsa_mgf1_md:sha256
rm -f -- "$tmp/base.dump"
[[ -s "$tmp/$nome" ]] || fail "Arquivo cifrado vazio."
(cd "$tmp" && sha256sum "$nome" > "$nome.sha256")
# Garante permissoes privadas independentemente do OpenSSL.
chmod 600 -- "$tmp/$nome" "$tmp/$nome.sha256"
[[ "$(stat -c %a "$tmp/$nome")" == 600 ]] || fail "Permissao insegura no backup."
[[ "$(stat -c %a "$tmp/$nome.sha256")" == 600 ]] || fail "Permissao insegura no checksum."
mv -- "$tmp/$nome.sha256" "$dest/"
if ! mv -- "$tmp/$nome" "$dest/"; then rm -f -- "$dest/$nome.sha256"; fail "Falha ao publicar backup."; fi
printf 'Backup cifrado e arquivo lógico legível: %s\n' "$nome"

#!/usr/bin/env bash
set -euo pipefail
export WF_EMAIL_ATIVO=false # As funções de envio nos testes são injetadas e simuladas.
cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
for f in database.js index.js comercial.js email-workflow.js saude-workflow.js public/comercial-painel.js public/superadmin.js scripts/*.js; do
  node --check "$f"
done
sed -n '/<script>/,/<\/script>/p' public/painel.html | sed '1d;$d' | node --check
node scripts/testar-comercial.js
node scripts/testar-legais.js
node scripts/testar-email.js
node scripts/testar-recuperacao-rotas.js
node scripts/testar-telas-email.js
node scripts/testar-auditoria.js
node scripts/testar-saude.js
bash scripts/testar-backup.sh
if [[ "${WF_TEST_DATABASE_URL:-}" == "postgresql://workflow_ci:workflow_ci@127.0.0.1:5432/workflow_ci" ]]; then
  node scripts/testar-pg-operacao.js
fi
echo "Conjunto de testes operacional concluído."

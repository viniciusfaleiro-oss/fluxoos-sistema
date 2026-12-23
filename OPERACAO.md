# WorkFlow — preparação operacional e homologação

## Estado desta atualização

A atualização foi preparada a partir da versão comercial com permissões configuráveis,
anterior à branch de documentos legais. Aplicar à `main` (não à branch `documentos-legais`).
As novas rotas de e-mail e o backup agendado ficam desativados por padrão.
Nenhuma assinatura, cobrança, conta Resend, conta Asaas, domínio, mudança em produção
ou envio de e-mail é criado por este pacote. Usuários existentes continuam usando os
links manuais de recuperação gerados pelo proprietário/superadmin.

## 1. Testes antes de publicar

1. No Codespaces de fluxoos-sistema, verificar o patch com git apply --check,
   aplicar e executar `git diff --check`.
2. `bash scripts/testar-operacao.sh` (sem configurar serviços reais).
3. Fazer backup do schema workflow antes de iniciar uma versão com a nova migração.
4. Reiniciar localmente e testar login de proprietário e funcionário, acesso de
   empresa pendente, recuperação manual, portal público, impressão e permissões.
   Conferir `/healthz` (200 com banco disponível; 503 se indisponível).
5. Executar `node scripts/auditar-operacao.js` somente depois de instalar a
   migração nova. A auditoria usa transação somente leitura, mostra contagens,
   não imprime senhas, tokens, dados de clientes ou identificadores individuais.
6. A esteira `.github/workflows/verificar-workflow.yml` foi preparada para rodar
   sem credenciais de produção. Além dos testes de código, usa PostgreSQL 17
   descartável para migração repetível, concorrência e uso único; testa
   pg_dump/pg_restore em banco fictício e roda npm audit. Conferir o resultado
   em Actions antes de promover a versão. A execução no GitHub ainda é pendente.
7. Revisar a migração e a política de cabeçalhos no navegador. A aplicação não
   deve ser incorporada em iframe (abra a porta Codespaces em nova aba). Os
   cabeçalhos são uma camada inicial; ainda há scripts inline e JWT em
   localStorage. Não declarar proteção integral contra XSS.
8. Fazer commit explícito dos arquivos desta atualização. Nunca adicionar
   .env, dumps, certificados privados, chaves, arquivos .patch ou .zip.

### Limites da validação local
Sintaxe, módulos de e-mail, teste de rotas (banco/e-mail e JWT simulados,
bcryptjs real), lógica de telas (DOM/fetch simulados), auditoria, healthcheck,
criptografia/decifragem OpenSSL e detecção de adulteração passaram.
O navegador real não pôde ser iniciado no ambiente de preparação; o servidor
PostgreSQL, o cliente pg_dump e as dependências da aplicação completa não estão
disponíveis aqui. O teste SQL real e a restauração fictícia foram preparados,
não executados aqui. Restauração em ambiente de homologação de um backup real,
teste visual, envio verdadeiro e revisão de segurança externa continuam pendentes.

## 2. E-mail transacional (quando houver domínio)

O fluxo foi preparado com Resend por HTTPS, sem biblioteca adicional.
Acesse o painel do provedor após adquirir o domínio. Verifique o remetente
(SPF/DKIM e política de DMARC adequada), desative rastreamento de cliques/aberturas
para e-mails de segurança e teste numa conta autorizada. Crie uma chave com
permissão apenas de envio e restrita ao domínio. Não compartilhe chaves por chat.
Atualize a minuta de privacidade para incluir o provedor e os fluxos de dados.

Variáveis no ambiente do servidor (Render; valores reais somente no gerenciador de segredos):
- `WF_EMAIL_ATIVO=false` por padrão; mudar para true somente em homologação.
- `WF_URL_PUBLICA`: origem HTTPS do painel, sem caminho, query ou fragmento.
- `WF_EMAIL_REMETENTE`: endereço verificado no domínio próprio, sem nome de exibição.
- `RESEND_API_KEY`: chave secreta do serviço de envio.

O remetente de resposta é useworkflow.saas@gmail.com. Não usar domínio inexistente.
Contas antigas não são presumidas como verificadas: entrar na conta, clicar em
"Confirmar meu e-mail", abrir o link no mesmo navegador e confirmar. O botão
aparece para proprietários e funcionários (inclusive empresas com acesso pendente)
após ativar o serviço. O Superadmin continua com processo administrativo, sem
recuperação pública por e-mail. Depois da confirmação, "Esqueci minha senha" pode
enviar um link de uso único, expiração de 30 minutos. O link fica no fragmento da
URL; a tela retira o fragmento e envia o token pelo corpo do POST.
Solicitações anônimas têm resposta neutra; não invalidam links anteriores.
Até 3 e-mails por conta/hora e intervalo de 2 minutos; IP também limitado.
A senha nova revoga todas as sessões e links pendentes. Aviso de redefinição é
enviado para o endereço confirmado. Envio utiliza fila em memória e pode se perder
em reinício do servidor; em caso de falha o usuário pode solicitar novamente após
o intervalo. Monitorar recusas, filas, bounces e custos; se o volume exigir,
substituir por fila durável. Nenhum token ou endereço completo vai para os logs
do novo módulo. Verificar políticas de log de Render/Resend e não ativar tracking.

## 3. Backups cifrados e automação

A rotina de backup guarda SOMENTE o schema workflow; não inclui todos os serviços
externos, configurações da conta Supabase, variáveis de ambiente ou outros schemas.
O dump usa PostgreSQL 17 na CI (compatível com o servidor 17 identificado
anteriormente; ajustar se a versão do banco mudar), TLS verify-full e CA registrada.
Verifica leitura do arquivo antes de cifrar com CMS AES-256-GCM e RSA-OAEP SHA-256.
A chave privada fica fora do GitHub, Codespaces e Render.
Não configure o backup agendado se o repositório for público ou se a política de
armazenamento/retenção/transferência não estiver validada.

Preparação futura, numa estação privada, fora de qualquer repositório:
1. Gerar par de backup com OpenSSL: `openssl req -x509 -newkey rsa:3072 -keyout workflow-backup-privada.pem -out workflow-backup-publica.crt -days 3650 -subj '/CN=WorkFlow Backup'`.
   Defina uma senha forte para proteger a chave privada quando solicitado;
   guarde a chave e senha em locais seguros separados. A perda da chave
   privada torna as cópias cifradas irrecuperáveis. Não use -nodes para a chave real.
2. Calcular fingerprint: `openssl x509 -in workflow-backup-publica.crt -noout -fingerprint -sha256`.
3. Em Settings > Secrets and variables > Actions de REPOSITÓRIO PRIVADO:
   - Secret WF_BACKUP_DATABASE_URL (URL PostgreSQL de backup, preferencialmente
     papel exclusivo de leitura, session pooler, senha codificada; sem query).
   - Secret WF_BACKUP_CERT_PUBLICO (conteúdo do certificado público PEM, nunca a privada).
   - Variable WF_BACKUP_CERT_FINGERPRINT (somente o valor SHA-256 em hexadecimal).
   - Variable WF_BACKUP_ATIVO = true somente depois de validar todos os controles.
4. Verificar certificado de CA `supabase-ca.crt` na raiz do repo e compatibilidade
   da versão do PostgreSQL. Executar workflow manualmente primeiro. Agendamento
   diário 06:17 UTC; GitHub pode atrasar/omitir execuções agendadas. Cifrado e
   checksum ficam em artifacts privados por 14 dias (limite/configuração da conta
   pode variar). Não são uma cópia definitiva: necessário armazenamento externo
   independente, alertas de falhas, política de retenção aprovada e teste periódico.
5. Baixar a dupla .dump.cms e .sha256 para estação privada.
   `bash scripts/verificar-backup.sh /caminho/arquivo.dump.cms certificado-publico.crt chave-privada.pem`.
   Verifica checksum, decifra e lê todo o arquivo lógico sem restaurar. Nunca
   restaurar no banco de produção sem autorização, plano de recuperação e cópia.
   Ensaiar em banco isolado e verificar contagens/integridade de dados.
6. Manter políticas de proteção, renovação do certificado e rotação da chave
   antiga (a chave anterior ainda é necessária para decifrar arquivos anteriores).
   Backup não é substituto de recuperação testada; formalizar RPO/RTO.

Também é possível executar a rotina localmente com as variáveis acima e
WF_BACKUP_DIR apontando para diretório privado exclusivo fora do repositório, com modo 700.
Ela recusa URL com parâmetros, valida o fingerprint, mantém temporários com
permissões restritas e remove plaintext da pasta temporária ao terminar.
Interrupção abrupta do processo/sistema pode deixar arquivos temporários:
o executor deve ser efêmero ou o diretório protegido e revisado.

## 4. Segurança e operação antes do piloto

- [ ] Confirmar rotação das credenciais de banco e JWT anteriormente compartilhadas
  e excluir segredos dos históricos/repositórios quando aplicável.
- [ ] Teste multiempresa real, inclusive clientes, equipamentos, OS, estoque,
  financeiro, equipe, exportação e portal; verificar que APIs negam acesso
  mesmo quando botões escondidos são acessados diretamente.
- [ ] Auditar tokens públicos legados; não foram rotacionados automaticamente para
  evitar derrubar links já enviados. Reemitir links relevantes e encerrar legados
  com procedimento autorizado.
- [ ] Confirmar que Supabase não permite acessar schema workflow pela API pública
  com chave anon; revisar privilégios e RLS se o schema for exposto. Validar papel
  de banco de menor privilégio para a aplicação e papel separado para backups.
- [ ] MFA no acesso administrativo e contas de infraestrutura. Superadmin é
  separado do usuário comum, mas ainda não tem MFA no aplicativo.
- [ ] A restrição de CORS deve ser avaliada com a URL final do site e dos serviços.
  A política existente segue compatível com os clientes atuais. CORS não substitui
  autenticação nem autorização.
- [ ] Levantamento de dependências atualizado no repositório real; resultado do
  npm audit em CI e revisão manual, teste de segurança externo antes da venda.
- [ ] Logs de acesso, monitoramento, alertas de indisponibilidade e incidentes,
  critérios de suporte, testes de carga e restauração.
- [ ] Atualizar documentos legais com remetente, backup, serviços e retenção,
  rever aceite na branch documentos-legais e testar merge antes de publicar.
- [ ] Organizar piloto com empresas autorizadas, dados mínimos e canal de suporte.

## 5. Asaas: preparação, sem integração ativa

O fluxo atual continua MANUAL. Preços definidos pelo produto: R$149,99/mês
(14999 centavos) e R$1.499,99/ano (149999 centavos). A futura cobrança deve usar
valores definidos no backend e nunca confiar no valor recebido do navegador.

Etapas de homologação:
1. Criar conta Sandbox separada e chave com escopo adequado. Usar ambiente e
   URL exclusivos de Sandbox. Não usar dados de terceiros nem cartões reais.
2. Definir quando se libera o acesso (confirmação ou recebimento, principalmente
   cartão; são eventos distintos), política de renovação, tolerância de
   inadimplência, cancelamento, estorno e chargeback. Confirmar com responsáveis.
3. Checkout hospedado pelo provedor, sem armazenar dados completos de cartão.
   Cadastro inicial pendente; criar referência única empresa/assinatura/cobrança.
   Plano mensal MONTHLY, anual YEARLY; criação de assinatura não libera acesso.
4. Webhook HTTPS autenticado no servidor, comparação segura de segredo;
   persistência dos eventos com id único e processamento idempotente;
   conferir cobrança, assinatura, empresa, valor, ambiente e estado confirmado
   no provedor. Tratar eventos duplicados, fora de ordem, falhas e reprocessamento.
5. Atualizar acesso somente por transação auditada após verificação; não confiar
   no redirecionamento do checkout nem em status enviado pelo cliente.
   Reconciliação periódica; superadmin visualiza pendências e diferenças sem
   sobrescrever automaticamente suspensões manuais.
6. Testar mensal/anual, não pago, duplicado, valor divergente, origem incorreta,
   cancelamento, vencimento, reembolso, estorno/chargeback e falha/reenvio.
   Migrar para produção somente após homologação e revisão jurídica.

Referências: Resend Email API https://resend.com/features/email-api ;
OWASP recuperação https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html ;
PostgreSQL https://www.postgresql.org/docs/current/app-pgdump.html ;
Asaas Sandbox https://docs.asaas.com/docs/sandbox ;
assinaturas https://docs.asaas.com/reference/criar-nova-assinatura ;
eventos https://docs.asaas.com/docs/payment-events ;
idempotência https://docs.asaas.com/docs/como-implementar-idempotencia-em-webhooks .

# WorkFlow — atualização comercial antes do Asaas
Este pacote foi preparado a partir do painel com prazo de entrega e portal do cliente (incluindo a correção de credenciais same-origin). O site institucional na Vercel continua separado. Não é necessário alterar suas dependências nem inserir chaves de pagamento nesta etapa.

## Cuidado antes da publicação
- Faça backup do PostgreSQL, preferencialmente também use um banco separado de homologação. A migração é aditiva, mas modifica o banco ao iniciar o sistema/script.
- Cadastros, peças e ordens existentes continuam no banco. Todas as empresas sem assinatura cadastrada passam a **PENDENTE**, mesmo as antigas. Usuários legados tornam-se proprietários e tokens antigos não serão aceitos. Não há liberação automática.
- Crie o Superadmin e libere explicitamente as empresas de teste pelo painel antes de publicar. Se Codespaces e Render usam a mesma DATABASE_URL, eles compartilham banco e alterações. Evite testar com dados reais.
- Faça a rotação de qualquer credencial de banco ou JWT que possa ter sido exposta anteriormente. Não coloque as credenciais no Git ou em conversas. Mantenha o certificado SSL.
- O acesso a links antigos do cliente continua disponível para consulta mesmo se a assinatura estiver inativa; aprovar/recusar fica bloqueado. O painel da empresa é bloqueado.

## Aplicação
No repositório **fluxoos-sistema**, com a árvore de trabalho limpa, importe o arquivo patch para a raiz e rode:
```bash
git apply --check workflow-mvp-comercial.patch
git apply workflow-mvp-comercial.patch
git diff --check
node --check database.js
node --check index.js
node --check comercial.js
node --check public/comercial-painel.js
node --check public/superadmin.js
node scripts/testar-comercial.js
```
Caso falhe a verificação do patch, não force: a versão local pode ter diferenças. Antes do commit, remova apenas o arquivo patch da raiz (não o adicione ao Git).

## Criar o primeiro Superadmin
Com DATABASE_URL já configurada e sem exibir segredos no terminal:
```bash
read -rp "E-mail do Superadmin: " SUPERADMIN_EMAIL
read -rsp "Senha forte do Superadmin: " SUPERADMIN_PASSWORD
echo
export SUPERADMIN_EMAIL SUPERADMIN_PASSWORD
node scripts/criar-superadmin.js
unset SUPERADMIN_EMAIL SUPERADMIN_PASSWORD
```
Use senha única, longa e gerenciador de senhas. O CLI cria somente a primeira conta administrativa; para redefinir a senha dessa conta, execute o mesmo procedimento passando `--redefinir` ao script. Não há cadastro público de Superadmin.

Inicie com `npm start`. Abra **/superadmin.html** no endereço do Codespace, com o novo usuário. O Superadmin é separado do proprietário de uma empresa. Abra "Gerenciar acesso", escolha TESTE e situação ATIVA e data igual ou posterior a hoje. O prazo é inclusivo e usa horário de São Paulo. Configure apenas as empresas que devem acessar; os planos mensal e anual exibem R$ 149,99 e R$ 1.499,99. Nenhuma cobrança é criada.
Em **/painel.html**, entre novamente com a conta de empresa. Um cadastro novo recebe status PENDENTE.

## Validação real antes de publicar
1. Crie outra empresa fictícia: confirme que login mostra pendência e API de clientes/OS não permite acesso. Ative no Superadmin, entre novamente, suspenda e teste que o painel e API bloqueiam. Teste vencimento e renovação.
2. Teste proprietário e funcionário de empresas distintas: funcionário pode operar clientes, equipamentos, OS e consultar preços de venda/quantidade para orçamento; não pode ver custos, adicionar/movimentar estoque, administrar equipe/configuração, acessar finanças, excluir registros ou cancelar/reabrir OS. Token do Superadmin não dá acesso às APIs operacionais e vice-versa. Desativar funcionário encerra sessões.
3. Em empresa fictícia, crie orçamento com ficha, responsável, prazo e duas peças. Edite orçamento, confira novo link e versão (link antigo inválido), aprove no portal, confira estoque, histórico e progressão dos status. Recuse outro orçamento; reabra e confira o novo link. Simule falta de peça: nenhuma baixa parcial deve permanecer.
4. Cancelar aprovação antes do serviço devolve peças. Após início, cancelar requer confirmação e não devolve automaticamente: faça entrada manual das peças efetivamente recuperadas. Uma OS entregue não retorna a status anterior. Ordens com histórico operacional não são excluídas; arquive. Ordens antigas têm marco de migração, não histórico retroativo.
5. No financeiro, teste receber valor parcial, complementar e bloquear pagamento acima do saldo; estorne e confira saldo. Teste impressão de recibo. Pagamento é registro manual, NÃO cobrança ou estorno bancário. Custos diretos incompletos (incluindo peças antigas sem custo histórico) deixam resultado indisponível. Resultado é estimativa por OS, não lucro líquido contábil.
6. Teste ficha técnica, compartilhamento opcional de diagnóstico/procedimentos, garantia, imprimir comprovante de entrada, orçamento e termo de entrega, enviar link manualmente WhatsApp. Teste personalização com logo pequena. Nunca envie links de um Codespace privado a clientes reais.
7. Teste alterar senha e recuperação (proprietário gera link de funcionário; Superadmin gera link de proprietário). Link privado expira em 30 min, é de uso único, sem envio automático de e-mail; verifique identidade do titular antes de enviar. Teste exportar JSON e guarde em local protegido.
8. Teste todos os fluxos no navegador, inclusive celular; validação real PostgreSQL/Render necessária. Só depois faça commit/push e confirme o deploy no Render. Em seguida repita login, isolamento, aprovação e pagamentos em produção com dados fictícios.

## Escopo e limites atuais
- Um produto único, planos por período, liberação e suspensão manual, trilha de alterações administrativas. Asaas (checkout, API, webhook, sincronização efetiva de cobrança e inadimplência automática) ficou fora.
- Estoque usa baixa no momento da aprovação, e não reserva física separada. O catálogo futuro inclui fornecedores/compras, tarefas, anexos, automações e IA; estes não fazem parte deste pacote. Mensagens pelo WhatsApp precisam de ação humana.
- Recuperação manual, sem MFA ou envio automático; antes de abertura ampla, avaliar MFA para Superadmin, política de privacidade/retenção e procedimento de suporte, backups/restore e disponibilidade do Render.
- Exportação operacional não é backup completo (não inclui segredos de autenticação nem tokens de acesso).
- Teste unitário usa adaptador de banco simulado. O ambiente de desenvolvimento do pacote não dispõe do PostgreSQL real e a execução visual do navegador local não estava disponível. Esta atualização não deve ir diretamente à produção sem os testes acima.

## Complemento — permissões personalizadas
O proprietário pode escolher os acessos no cadastro de um funcionário e depois alterá-los pelo botão **Permissões**, na aba Equipe, incluindo consulta, cadastro/edição, estoque, operações de OS, financeiro e configurações. As consultas indispensáveis a cada ação são incluídas automaticamente. Desmarcar uma consulta na interface desmarca as ações dependentes. Funcionários existentes mantêm as operações anteriores e ganham a tela de estoque somente leitura (saldo e venda já necessários para orçar). Customização não altera assinaturas nem dados antigos. Histórico de mudanças a partir deste complemento é consultável pelo proprietário. O proprietário permanece com todos os acessos. Equipe, recuperação de outras contas, exportação completa, exclusões definitivas e Superadmin não são delegáveis.

- Estoque: cadastro/edição inclui custos, preços e saldo inicial; movimentação manual é separada. Consulta inclui o histórico de movimentações e não inclui preço de custo sem permissão de cadastro/edição.
- Financeiro: consulta inclui custos e resultado estimado; registro de recebimentos e ajuste de custos/estorno são separados.
- Ordens: consulta não retorna token público da OS; edição permite compartilhar o link. Links públicos já conhecidos continuam válidos pelas regras do portal, portanto não distribua links de clientes indevidamente.
- Ao alterar permissões, a versão da sessão do funcionário muda. A API rejeita a sessão anterior e o funcionário precisa entrar novamente. Os controles são verificados no backend; esconder os botões não é a proteção principal. Requisições já iniciadas podem terminar antes da atualização.
- Teste real: conceda somente cadastro de estoque a um funcionário fictício, confirme acesso para cadastrar/editar e consulta do estoque, mas não movimentação; retire essa autorização e confirme que não consegue mais cadastrar peças. Conceda somente consulta financeira, confirme que não pode receber/estornar. Deixe somente consulta de clientes e confirme ausência de OS, equipamentos, estoque e financeiro no menu e respostas HTTP 403 das respectivas APIs. Teste conta sem nenhuma permissão. Confirme que empregado não pode autocadastrar permissões nem alterar usuários de outra empresa e que o histórico registra quem fez cada mudança.

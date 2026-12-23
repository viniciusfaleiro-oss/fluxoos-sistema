# WorkFlow — documentos legais (minutas)

E-mail informado: useworkflow.saas@gmail.com.
Sem CNPJ/identificação jurídica definidos. O arquivo legal/documentos.json está com
publicado=false e contém pendências explícitas. Não é um contrato vigente nem comprova
conformidade com LGPD. Não há aceite retroativo. Não habilite a versão em produção
antes de revisar o conteúdo, os controles técnicos e as condições com orientação jurídica.

## Antes da publicação definitiva
- Identificar responsável jurídico, CPF/CNPJ conforme aplicável, endereço e vigência.
- Definir política de contratação, renovação, cancelamento, reembolso, aviso e suspensão.
- Definir e implementar retenção, exportação pós-cancelamento e exclusão, inclusive backups.
- Conferir contratos, suboperadores, regiões de hospedagem e mecanismos de transferência internacional.
- Verificar registros de acesso e sua retenção legal, cookies, armazenamento e serviços externos.
- Estruturar tratamento de solicitações dos titulares e incidentes; verificar obrigações relacionadas ao encarregado.
- Revisar os textos, retirar as passagens de minuta/pendências no próprio conteúdo e confirmar fatos.
- Validar a integração de aceite em ambiente de testes antes de editar publicado para true e limpar pendencias.
- Atualizar política e contratação antes de integrar Asaas.
- Links públicos de OS permanecem disponíveis conforme regras da assinatura e do orçamento; o cliente final não é obrigado a aceitar o contrato comercial da empresa usuária.

## Testes
node --check legal.js
node --check comercial.js
node --check index.js
node --check public/comercial-painel.js
node scripts/testar-legais.js
node scripts/testar-comercial.js

A migração cria workflow.aceites_legais sem alterar registros anteriores.
Em modo minuta, os links ficam disponíveis para revisão e o login/cadastro mantém as regras atuais.
Depois de publicar, o aceite do usuário e do proprietário ativo da empresa são verificados no backend
antes das operações privadas e SSE. Cada aceite guarda o texto exato, o papel, a empresa, o usuário,
a versão (inclui hash do conteúdo inteiro) e a data no banco. A ciência da política é distinta
do aceite contratual e não substitui consentimentos específicos. Alteração do JSON gera nova versão.
O cliente final não precisa aceitar o contrato da empresa. Nenhum pagamento é implementado aqui.

## Referências para revisão
- LGPD: https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm
- Direitos: https://www.gov.br/anpd/pt-br/assuntos/titular-de-dados/direito-dos-titulares
- Transferência: https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/transferencia-internacional-de-dados
- Marco Civil: https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l12965.htm
- Comércio eletrônico, se aplicável: https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm

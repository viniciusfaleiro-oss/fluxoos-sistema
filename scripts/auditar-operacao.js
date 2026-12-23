/* Auditoria SOMENTE LEITURA: nenhuma alteração ou dado individual é exibido.
   Rode após aplicar a migração operacao.sql. Não usa conectarBanco(), que executa migrações. */
"use strict";
const fs=require("node:fs");
const path=require("node:path");
const verificacoes=[
  ["CRITICO","OS com cliente de outra empresa",`SELECT COUNT(*) FROM workflow.ordens_servico os JOIN workflow.clientes c ON c.id=os.cliente_id WHERE c.empresa_id<>os.empresa_id`],
  ["CRITICO","OS com equipamento de outra empresa ou outro cliente",`SELECT COUNT(*) FROM workflow.ordens_servico os JOIN workflow.equipamentos e ON e.id=os.equipamento_id WHERE e.empresa_id<>os.empresa_id OR e.cliente_id<>os.cliente_id`],
  ["CRITICO","Peças vinculadas a OS de outra empresa",`SELECT COUNT(*) FROM workflow.os_pecas op JOIN workflow.ordens_servico os ON os.id=op.os_id JOIN workflow.estoque e ON e.id=op.estoque_id WHERE e.empresa_id<>os.empresa_id`],
  ["CRITICO","Estoque ou preços negativos",`SELECT COUNT(*) FROM workflow.estoque WHERE quantidade<0 OR preco_custo<0 OR preco_venda<0`],
  ["CRITICO","Pagamento vinculado a OS de outra empresa",`SELECT COUNT(*) FROM workflow.os_pagamentos p JOIN workflow.ordens_servico os ON os.id=p.os_id WHERE p.empresa_id<>os.empresa_id`],
  ["CRITICO","OS com recebimentos superiores ao total",`SELECT COUNT(*) FROM workflow.ordens_servico os JOIN (SELECT os_id,SUM(valor_centavos) AS total FROM workflow.os_pagamentos WHERE estornado_em IS NULL GROUP BY os_id) p ON p.os_id=os.id WHERE p.total>ROUND(os.valor_total::numeric*100)`],
  ["ATENCAO","Links públicos em formato legado ou diferente do atual",`SELECT COUNT(*) FROM workflow.ordens_servico WHERE token_publico !~ '^[0-9a-f]{48}$'`],
  ["ATENCAO","Usuários ativos sem e-mail confirmado",`SELECT COUNT(*) FROM workflow.usuarios WHERE ativo AND (email_verificado_em IS NULL OR email_verificado_endereco IS DISTINCT FROM email)`],
  ["ATENCAO","Links de recuperação válidos de usuários inativos",`SELECT COUNT(*) FROM workflow.recuperacoes_senha r JOIN workflow.usuarios u ON u.id=r.usuario_id WHERE NOT u.ativo AND r.usado_em IS NULL AND r.expira_em>CURRENT_TIMESTAMP`],
  ["ATENCAO","Empresas sem proprietário ativo",`SELECT COUNT(*) FROM workflow.empresas e WHERE NOT EXISTS(SELECT 1 FROM workflow.usuarios u WHERE u.empresa_id=e.id AND u.papel='PROPRIETARIO' AND u.ativo)`],
];
async function auditar(client){
  await client.query("BEGIN READ ONLY");
  try{
    await client.query("SET LOCAL statement_timeout = '20s'");
    const resultados=[];
    for(const [nivel,verificacao,sql] of verificacoes){
      const r=await client.query(sql);const total=Number(r.rows[0].count);
      if(!Number.isSafeInteger(total)||total<0)throw new Error("Resultado de contagem inválido.");
      resultados.push({nivel,verificacao,total});
    }
    await client.query("ROLLBACK");return resultados;
  }catch(e){try{await client.query("ROLLBACK");}catch{}throw e;}
}
async function main(){
  if(!process.env.DATABASE_URL)throw new Error("DATABASE_URL ausente.");
  const {Client}=require("pg");
  const url=new URL(process.env.DATABASE_URL);
  // Parâmetros de URI podem sobrescrever ssl do driver. Nunca aceitar override aqui.
  if(url.search||url.hash)throw new Error("Use DATABASE_URL sem parâmetros para auditoria.");
  const client=new Client({connectionString:url.toString(),ssl:{rejectUnauthorized:true,ca:fs.readFileSync(path.join(__dirname,"..","supabase-ca.crt"),"utf8")},connectionTimeoutMillis:10000});
  try{
    await client.connect();
    const r=await auditar(client);console.table(r);
    if(r.some(x=>x.nivel==="CRITICO"&&x.total>0))process.exitCode=2;
  }finally{await client.end();}
}
if(require.main===module)main().catch(e=>{console.error("Auditoria interrompida:",e.code||e.name);process.exitCode=1;});
module.exports={auditar,verificacoes};

const assert=require("node:assert/strict");
const {auditar,verificacoes}=require("./auditar-operacao");
(async()=>{
 let queries=[];
 const client={async query(q){queries.push(q);return q.startsWith("SELECT")?{rows:[{count:"0"}]}:{};}};
 const r=await auditar(client);
 assert.equal(r.length,verificacoes.length);assert.equal(queries[0],"BEGIN READ ONLY");assert.equal(queries.at(-1),"ROLLBACK");
 assert.ok(r.every(x=>x.total===0));
 assert.ok(verificacoes.every(x=>x[2].startsWith("SELECT COUNT(*)")));
 queries=[];
 const falha={async query(q){queries.push(q);if(q.startsWith("SELECT"))throw new Error("simulado");return {};}};
 await assert.rejects(()=>auditar(falha));assert.equal(queries.at(-1),"ROLLBACK");
 console.log("Auditoria: somente leitura, contagens e encerramento da transação em sucesso e falha — OK (banco simulado).");
})().catch(e=>{console.error(e);process.exit(1);});

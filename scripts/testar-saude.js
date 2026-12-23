const assert=require("node:assert/strict");
const {criarSaude}=require("../saude-workflow");
(async()=>{
 let n=0,t=0,erro=false;
 const db={async get(s){assert.equal(s,"SELECT 1 AS ok");n++;await new Promise(r=>setImmediate(r));if(erro)throw Error("segredo-ficticio");return {ok:1};}};
 const h=criarSaude(()=>db,{agora:()=>t,intervalo:10});
 async function chamar(){const r={statusCode:0,body:null,set(k,v){assert.equal(k,"Cache-Control");assert.equal(v,"no-store");},status(n){this.statusCode=n;return this;},json(x){this.body=x;}};await h({},r);return r;}
 const r=await Promise.all([chamar(),chamar(),chamar()]);assert.equal(n,1);assert.ok(r.every(x=>x.statusCode===200));
 await chamar();assert.equal(n,1);t=11;erro=true;
 const f=await chamar();assert.equal(f.statusCode,503);assert.deepEqual(f.body,{status:"indisponivel"});assert.equal(n,2);
 t=22;erro=false;assert.equal((await chamar()).statusCode,200);
 console.log("Healthcheck: disponibilidade, falha sem dados sensíveis, cache e consulta concorrente única — OK (banco simulado).");
})().catch(e=>{console.error(e);process.exit(1);});

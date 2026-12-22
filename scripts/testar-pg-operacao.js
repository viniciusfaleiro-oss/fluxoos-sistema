/*
 * Integração SQL em PostgreSQL descartável. Não usa DATABASE_URL do WorkFlow.
 * Só aceita o servidor e banco fictícios definidos no workflow de CI.
 */
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {Pool}=require("pg");
const {criarRecuperacao,sha}=require("../email-workflow");
const {instalarComercial}=require("../comercial");
const bcrypt=require("bcryptjs");
const ENDERECO_CI="postgresql://workflow_ci:workflow_ci@127.0.0.1:5432/workflow_ci";
async function main(){
 if(process.env.WF_TEST_DATABASE_URL!==ENDERECO_CI)throw Error("Teste exige exclusivamente o banco local descartável workflow_ci.");
 const pool=new Pool({connectionString:ENDERECO_CI,max:5,options:"-c search_path=workflow,pg_catalog"});
 let criou=false;
 function adaptador(query){
   async function consultar(sql,p=[]){let i=0;return query(sql.replace(/\?/g,()=>"$"+(++i)),p);}
   return {async get(sql,p){return (await consultar(sql,p)).rows[0];},async all(sql,p){return (await consultar(sql,p)).rows;},async run(sql,p){const r=await consultar(sql,p);return {changes:r.rowCount,lastID:r.rows[0]?.id};}};
 }
 const db=adaptador((s,p)=>pool.query(s,p));
 db.transacao=async fn=>{
   const c=await pool.connect();
   try{await c.query("BEGIN");const r=await fn(adaptador((s,p)=>c.query(s,p)));await c.query("COMMIT");return r;}
   catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
 };
 try{
   const existe=await pool.query("SELECT to_regnamespace('workflow') AS schema");
   assert.equal(existe.rows[0].schema,null,"Schema já existe: abortando sem remover dados.");
   await pool.query("CREATE SCHEMA workflow");criou=true;
   await pool.query(`
    CREATE TABLE workflow.usuarios(id SERIAL PRIMARY KEY,empresa_id INTEGER NOT NULL, email TEXT NOT NULL UNIQUE,
       nome TEXT NOT NULL DEFAULT 'TESTE',papel TEXT NOT NULL DEFAULT 'PROPRIETARIO',ativo BOOLEAN NOT NULL DEFAULT true,
       versao_sessao INTEGER NOT NULL DEFAULT 1,senha_hash TEXT NOT NULL,permissoes TEXT[] DEFAULT '{}');
    CREATE TABLE workflow.recuperacoes_senha(id SERIAL PRIMARY KEY,usuario_id INTEGER NOT NULL REFERENCES workflow.usuarios(id),
       token_hash TEXT NOT NULL UNIQUE,expira_em TIMESTAMPTZ NOT NULL,usado_em TIMESTAMPTZ,criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
   `);
   const migracao=fs.readFileSync(path.join(__dirname,"..","migrations","operacao.sql"),"utf8");
   await pool.query(migracao);await pool.query(migracao); // Repetibilidade
   const hash=await bcrypt.hash("SenhaInicialFicticia",4);
   await pool.query("INSERT INTO workflow.usuarios(empresa_id,email,senha_hash) VALUES (1,'conta@example.invalid',$1),(2,'outra@example.invalid',$1)",[hash]);
   const u=await db.get("SELECT * FROM usuarios WHERE id=1"),outro=await db.get("SELECT * FROM usuarios WHERE id=2");
   const mensagens=[];
   const email={ativo:true,mensagem:(tipo,para,token,hash)=>({tipo,para,token,hash}),async enviar(m){mensagens.push(m);}};
   const r=criarRecuperacao({email,db:()=>db});
   r.solicitar(u.email);await r.fila.aguardar();assert.equal(mensagens.length,0);
   r.solicitarVerificacao(u);r.solicitarVerificacao(u);await r.fila.aguardar();assert.equal(mensagens.length,1);
   const codigo=mensagens[0].token;
   assert.equal(await r.confirmar(outro,codigo),false);
   const confirmacoes=await Promise.all([r.confirmar(u,codigo),r.confirmar(u,codigo)]);
   assert.equal(confirmacoes.filter(Boolean).length,1);
   r.solicitar(u.email);r.solicitar(u.email);await r.fila.aguardar();
   assert.equal(mensagens.filter(m=>m.tipo==="recuperacao").length,1);
   const token=mensagens.find(m=>m.tipo==="recuperacao").token;
   assert.equal((await db.get("SELECT token_hash FROM recuperacoes_senha WHERE usuario_id=?",[u.id])).token_hash,sha(token));
   // Handler real de redefinição, concorrência real de transações PostgreSQL.
   const rotas=new Map(),app={};
   for(const m of ["get","post","put","patch","delete"])app[m]=(p,...handlers)=>rotas.set(m+" "+p,handlers);
   const next=(_req,_res,n)=>n();
   instalarComercial({app,getDb:()=>db,segredo:"segredo-ficticio-integracao-sql",loginLimiter:next,registroLimiter:next,emailServico:email,notificarEmpresa(){},encerrarStreams(){}});
   async function redefinir(){
     const res={statusCode:200,status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;},set(){return this;}};
     const h=rotas.get("post /auth/redefinir-senha");
     let t;await h[0]({},res,()=>{t=h[1]({body:{token,senha:"SenhaNovaFicticia123"},headers:{}},res);return t;});await t;return res.statusCode;
   }
   const respostas=await Promise.all([redefinir(),redefinir()]);
   assert.deepEqual(respostas.sort((a,b)=>a-b),[200,400]);
   const nova=await db.get("SELECT versao_sessao,senha_hash FROM usuarios WHERE id=1");
   assert.equal(nova.versao_sessao,2);assert.ok(await bcrypt.compare("SenhaNovaFicticia123",nova.senha_hash));
   assert.equal((await db.get("SELECT versao_sessao FROM usuarios WHERE id=2")).versao_sessao,1);
   console.log("PostgreSQL descartável: migração repetível, concorrência, bloqueios, uso único e segregação — OK.");
 }finally{
   if(criou)await pool.query("DROP SCHEMA workflow CASCADE");
   await pool.end();
 }
}
main().catch(e=>{console.error(e);process.exit(1);});

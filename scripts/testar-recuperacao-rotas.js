// Exercita handlers da API com o adaptador em memória; sem banco real, sem envio real.
const assert=require("node:assert/strict");
const bcrypt=require("bcryptjs");
const jwt=require("jsonwebtoken");
const {instalarComercial}=require("../comercial");
const {sha,tokenNovo}=require("../email-workflow");
const segredo="segredo-ficticio-apenas-teste-de-recuperacao";
const conta={id:11,empresa_id:1,nome:"Teste",email:"teste@example.invalid",papel:"PROPRIETARIO",ativo:true,versao_sessao:1,acesso:"ATIVA",permissoes:[],email_verificado_em:new Date(),email_verificado_endereco:"teste@example.invalid",senha_hash:""};
const outro={id:12,empresa_id:2,nome:"Outra",email:"outro@example.invalid",papel:"PROPRIETARIO",ativo:true,versao_sessao:1,acesso:"ATIVA",permissoes:[]};
const users=[conta,outro],tokens=[],verificacoes=[];let streams=0;
function criarToken(u,origem="MANUAL",email_destino=null,expirado=false){
  const t=tokenNovo();tokens.push({id:tokens.length+1,usuario_id:u.id,token_hash:t.hash,origem,email_destino,expirado,usado:false});return t.token;
}
const db={
 async transacao(fn){return fn(this);},
 async get(s,p=[]){
  if(s.includes("FROM usuarios u JOIN empresas"))return users.find(x=>x.id===p[0]&&x.empresa_id===p[1]);
  if(s.includes("FROM usuarios WHERE email="))return users.find(x=>x.email===p[0]);
  if(s.includes("FROM usuarios WHERE email ="))return users.find(x=>x.email===p[0]);
  if(s.includes("FROM usuarios WHERE id=")||s.includes("FROM usuarios WHERE id ="))return users.find(x=>x.id===p[0]&&(!s.includes("empresa_id=?")||x.empresa_id===p[1]));
  if(s.includes("COUNT(*) FILTER"))return {hora:0,recente:0};
  if(s.includes("FROM recuperacoes_senha")){
   const t=tokens.find(x=>x.token_hash===p[0]&&(!s.includes("usuario_id=?")||x.usuario_id===p[1])&&(!s.includes("usado_em IS NULL")||!x.usado&&!x.expirado));return t;
  }
  if(s.includes("FROM verificacoes_email"))return verificacoes.find(x=>x.usuario_id===p[0]&&x.email_destino===p[1]&&x.token_hash===p[2]&&!x.usado);
  throw new Error("Consulta inesperada: "+s);
 },
 async run(s,p){
  if(s.includes("UPDATE usuarios SET senha_hash")){const u=users.find(x=>x.id===p[1]);u.senha_hash=p[0];u.versao_sessao++;}
  else if(s.includes("UPDATE recuperacoes_senha SET usado_em"))tokens.filter(x=>x.usuario_id===p[0]).forEach(x=>x.usado=true);
  else if(s.includes("UPDATE verificacoes_email SET usado_em"))verificacoes.filter(x=>x.usuario_id===p[0]).forEach(x=>x.usado=true);
  else if(s.includes("INSERT INTO recuperacoes_senha"))tokens.push({id:tokens.length+1,usuario_id:p[0],token_hash:p[1],origem:s.includes("'EMAIL'")?"EMAIL":"MANUAL",email_destino:p[2]||null,usado:false,expirado:false});
  else if(s.includes("INSERT INTO verificacoes_email"))verificacoes.push({id:verificacoes.length+1,usuario_id:p[0],email_destino:p[1],token_hash:p[2],usado:false});
  else if(s.includes("UPDATE usuarios SET email_verificado_em")){const u=users.find(x=>x.id===p[0]);u.email_verificado_em=new Date();u.email_verificado_endereco=u.email;}
  else throw new Error("Escrita inesperada: "+s);
  return {lastID:1,changes:1};
 }
};
const rotas=new Map(),app={};
for(const m of ["get","post","put","patch","delete"])app[m]=(p,...h)=>rotas.set(m+" "+p,h);
const next=(_r,_s,n)=>n();
const sessao=u=>jwt.sign({tipo:"EMPRESA",id:u.id,empresa_id:u.empresa_id,versao:u.versao_sessao},segredo,{algorithm:"HS256",expiresIn:"5m"});
const admin=jwt.sign({tipo:"SUPERADMIN",id:1,versao:1},segredo,{algorithm:"HS256",expiresIn:"5m"});
const mensagens=[];
const emailServico={ativo:true,mensagem:(tipo,para,token,hash)=>({tipo,para,token,hash}),async enviar(m){mensagens.push(m);}};
function instalar(email){
 instalarComercial({app,getDb:()=>db,segredo,loginLimiter:next,registroLimiter:next,emailLimiter:next,notificarEmpresa(){},encerrarStreams(){streams++;},emailServico:email});
}
async function chamada(rota,body={},token=""){
 const req={headers:{authorization:"Bearer "+token},body,params:{},query:{}};
 const r={statusCode:200,body:null,status(n){this.statusCode=n;return this;},json(x){this.body=x;return this;},set(){return this;}};
 const h=rotas.get(rota);assert.ok(h,rota);
 async function passo(i){if(i<h.length){let p;await h[i](req,r,()=>p=passo(i+1));if(p)await p;}}
 await passo(0);return r;
}
const reset="post /auth/redefinir-senha";
(async()=>{
 conta.senha_hash=await bcrypt.hash("SenhaInicialTestando",4);
 instalar({ativo:false});
 assert.equal((await chamada("get /auth/recuperacao-disponivel")).body.ativo,false);
 assert.equal((await chamada("post /auth/solicitar-recuperacao",{email:conta.email})).statusCode,503);
 instalar(emailServico);
 assert.equal((await chamada("get /auth/recuperacao-disponivel")).body.ativo,true);
 const a=await chamada("post /auth/solicitar-recuperacao",{email:"inexistente@example.invalid"});
 const b=await chamada("post /auth/solicitar-recuperacao",{email:conta.email});
 assert.equal(a.statusCode,202);assert.deepEqual(a.body,b.body);
 // Envio roda após resposta; dá espaço à fila sem acessar rede.
 await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
 assert.equal(mensagens.filter(x=>x.tipo==="recuperacao").length,1);
 const auto=mensagens.find(x=>x.tipo==="recuperacao").token;
 assert.ok(tokens.some(t=>t.token_hash===sha(auto)));
 assert.equal((await chamada("post /auth/solicitar-verificacao-email",{},admin)).statusCode,401);
 const antigo=sessao(conta);
 assert.equal((await chamada(reset,{token:criarToken(conta,"EMAIL","errado@example.invalid"),senha:"SenhaNovaFicticia123"})).statusCode,400);
 assert.equal((await chamada(reset,{token:criarToken(conta,"MANUAL",null,true),senha:"SenhaNovaFicticia123"})).statusCode,400);
 const paralelo=criarToken(conta);
 assert.equal((await chamada(reset,{token:auto,senha:"SenhaNovaFicticia123"})).statusCode,200);
 assert.equal(await bcrypt.compare("SenhaNovaFicticia123",conta.senha_hash),true);
 assert.equal((await chamada("get /auth/sessao",{},antigo)).statusCode,401);
 assert.equal((await chamada(reset,{token:auto,senha:"OutraSenhaFicticia123"})).statusCode,400);
 assert.equal((await chamada(reset,{token:paralelo,senha:"OutraSenhaFicticia123"})).statusCode,400);
 assert.equal(streams,1);
 const manual=criarToken(outro);
 const loginOutro=sessao(outro);
 assert.equal((await chamada(reset,{token:manual,senha:"OutraSenhaFicticia123"})).statusCode,200);
 assert.equal((await chamada("get /auth/sessao",{},loginOutro)).statusCode,401);
 assert.equal(await bcrypt.compare("OutraSenhaFicticia123",outro.senha_hash),true);
 assert.equal(streams,2);
 // Regressão: link de verificação exige a sessão da conta que solicitou o link.
 assert.equal((await chamada("post /auth/solicitar-verificacao-email",{},sessao(outro))).statusCode,202);
 await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
 const v=mensagens.find(x=>x.tipo==="verificacao");
 assert.equal(v.para,outro.email);
 assert.equal((await chamada("post /auth/confirmar-email",{token:v.token},sessao(conta))).statusCode,400);
 assert.equal((await chamada("post /auth/confirmar-email",{token:v.token},sessao(outro))).statusCode,200);
 assert.equal((await chamada("post /auth/confirmar-email",{token:v.token},sessao(outro))).statusCode,400);
 assert.equal((await chamada("get /auth/sessao",{},sessao(outro))).body.email_confirmado,true);
 console.log("Rotas de recuperação: respostas neutras, links expirados, endereço vinculado, revogação, uso único, isolamento e recuperação manual — OK (banco/e-mail simulados).");
})().catch(e=>{console.error(e);process.exit(1);});

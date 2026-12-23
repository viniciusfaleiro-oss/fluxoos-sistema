const assert=require("node:assert/strict");
const {criarEmail,criarRecuperacao,criarFila,sha,emailConfirmado}=require("../email-workflow");
const u={id:1,empresa_id:10,email:"conta@example.invalid",ativo:true,versao_sessao:1,email_verificado_em:null,email_verificado_endereco:null};
const outro={id:2,empresa_id:20,email:"outra@example.invalid",ativo:true,versao_sessao:1,email_verificado_em:null,email_verificado_endereco:null};
const users=[u,outro],verificacoes=[],recuperacoes=[],mensagens=[];
let agora=0;
const fake=async(url,o)=>{
  assert.equal(url,"https://api.resend.com/emails");
  assert.equal(o.redirect,"error");assert.equal(o.headers.Authorization,"Bearer chave-ficticia");
  assert.ok(o.headers["Idempotency-Key"]);
  mensagens.push(JSON.parse(o.body));return {ok:true,async json(){return {id:"simulado"};}};
};
const db={
  async transacao(fn){return fn(this);},
  async get(sql,p){
    if(sql.includes("FROM usuarios WHERE email="))return users.find(x=>x.email===p[0]);
    if(sql.includes("FROM usuarios WHERE id="))return users.find(x=>x.id===p[0]&&x.empresa_id===p[1]);
    if(sql.includes("COUNT(*) FILTER")){
      const a=sql.includes("FROM verificacoes_email")?verificacoes:recuperacoes;
      const l=a.filter(x=>x.uid===p[0]);return {hora:l.filter(x=>agora-x.criado<3600).length,recente:l.filter(x=>agora-x.criado<120).length};
    }
    if(sql.includes("SELECT id FROM verificacoes_email"))return verificacoes.find(x=>x.uid===p[0]&&x.email===p[1]&&x.hash===p[2]&&!x.usado&&x.criado+1800>agora);
    throw new Error("Consulta inesperada: "+sql);
  },
  async run(sql,p){
    if(sql.includes("INSERT INTO verificacoes_email"))verificacoes.push({id:verificacoes.length+1,uid:p[0],email:p[1],hash:p[2],criado:agora,usado:false});
    else if(sql.includes("INSERT INTO recuperacoes_senha"))recuperacoes.push({uid:p[0],hash:p[1],email:p[2],criado:agora});
    else if(sql.includes("UPDATE usuarios SET email_verificado_em")){
      const x=users.find(x=>x.id===p[0]);x.email_verificado_em=new Date();x.email_verificado_endereco=x.email;
    }else if(sql.includes("UPDATE verificacoes_email SET"))verificacoes.filter(x=>x.uid===p[0]).forEach(x=>x.usado=true);
    else throw new Error("Escrita inesperada: "+sql);
    return {lastID:1,changes:1};
  }
};
(async()=>{
  assert.deepEqual(criarEmail({}),{ativo:false});
  const env={WF_EMAIL_ATIVO:"true",WF_URL_PUBLICA:"https://app.example.invalid",RESEND_API_KEY:"chave-ficticia",WF_EMAIL_REMETENTE:"contato@example.invalid"};
  for(const url of ["http://app.example.invalid","https://app.example.invalid/path","https://login:password@app.example.invalid","https://app.example.invalid/?foo=1"])assert.throws(()=>criarEmail({...env,WF_URL_PUBLICA:url},fake));
  assert.throws(()=>criarEmail({...env,RESEND_API_KEY:""},fake));
  const email=criarEmail(env,fake);
  const mod=criarRecuperacao({email,db:()=>db});
  const msg=mod.solicitar("nao-existe@example.invalid");
  assert.equal(mod.solicitar(u.email),msg);
  assert.equal(mod.solicitar("invalid"),msg);
  await mod.fila.aguardar();
  assert.equal(mensagens.length,0);assert.equal(recuperacoes.length,0);
  mod.solicitarVerificacao(u);await mod.fila.aguardar();
  assert.equal(mensagens.length,1);assert.equal(verificacoes.length,1);
  const link=mensagens[0].text.match(/https:\/\/app\.example\.invalid\/verificar-email\.html#([0-9a-f]{64})/);
  assert.ok(link);const token=link[1];assert.equal(verificacoes[0].hash,sha(token));assert.notEqual(verificacoes[0].hash,token);
  mod.solicitarVerificacao(u);await mod.fila.aguardar();assert.equal(mensagens.length,1);
  assert.equal(await mod.confirmar(outro,token),false);
  assert.equal(await mod.confirmar({...u,versao_sessao:0},token),false);
  assert.equal(await mod.confirmar(u,"0".repeat(64)),false);
  assert.equal(await mod.confirmar(u,token),true);assert.equal(emailConfirmado(u),true);
  assert.equal(await mod.confirmar(u,token),false);
  assert.equal(mod.solicitar(u.email),msg);
  await mod.fila.aguardar();
  assert.equal(recuperacoes.length,1);assert.equal(mensagens.length,2);
  const reset=mensagens[1].text.match(/https:\/\/app\.example\.invalid\/redefinir-senha\.html#([0-9a-f]{64})/)[1];
  assert.equal(recuperacoes[0].hash,sha(reset));
  mod.solicitar(u.email);await mod.fila.aguardar();assert.equal(recuperacoes.length,1);
  agora=121;mod.solicitar(u.email);await mod.fila.aguardar();assert.equal(recuperacoes.length,2);
  agora=242;mod.solicitar(u.email);await mod.fila.aguardar();assert.equal(recuperacoes.length,3);
  agora=363;mod.solicitar(u.email);await mod.fila.aguardar();assert.equal(recuperacoes.length,3);
  agora=4000;u.ativo=false;mod.solicitar(u.email);await mod.fila.aguardar();assert.equal(recuperacoes.length,3);
  u.ativo=true;u.email="mudou@example.invalid";assert.equal(emailConfirmado(u),false);mod.solicitar(u.email);await mod.fila.aguardar();assert.equal(recuperacoes.length,3);
  mod.solicitarVerificacao(outro);await mod.fila.aguardar();
  const expirado=mensagens.at(-1).text.match(/#([0-9a-f]{64})/)[1];agora+=1801;
  assert.equal(await mod.confirmar(outro,expirado),false);
  u.email=u.email_verificado_endereco;mod.notificarSenha(u,sha(reset));await mod.fila.aguardar();
  assert.match(mensagens.at(-1).subject,/Senha alterada/);
  assert.ok(!mensagens.at(-1).text.includes(reset));
  const fila=criarFila({limite:2,concorrencia:1});let n=0;
  assert.ok(fila.enfileirar(async()=>n++));assert.ok(fila.enfileirar(async()=>n++));assert.equal(fila.enfileirar(async()=>n++),false);
  await fila.aguardar();assert.equal(n,2);
  const falha=criarEmail(env,async()=>({ok:false,status:403,body:{async cancel(){}}}));
  await assert.rejects(()=>falha.enviar(email.mensagem("recuperacao",u.email,reset,sha(reset))),/HTTP 403/);
  console.log("E-mail: configuração inativa, URL confiável, confirmação vinculada à conta, expiração, hash, limite, resposta neutra, alerta e fila — OK (banco/provedor simulados).");
})().catch(e=>{console.error(e);process.exit(1);});

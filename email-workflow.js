"use strict";
const crypto=require("node:crypto");
const CONTATO="useworkflow.saas@gmail.com";
function emailValido(v){return typeof v==="string"&&v.length<=254&&/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v);}
function criarEmail(env=process.env,fetchFn=globalThis.fetch){
  if(env.WF_EMAIL_ATIVO!=="true")return {ativo:false};
  let url;
  try{url=new URL(env.WF_URL_PUBLICA);}catch{throw new Error("WF_URL_PUBLICA inválida.");}
  if(url.protocol!=="https:"||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw new Error("WF_URL_PUBLICA deve ser uma origem HTTPS sem caminho.");
  const chave=env.RESEND_API_KEY,remetente=env.WF_EMAIL_REMETENTE;
  if(typeof chave!=="string"||!chave.trim()||!emailValido(remetente))throw new Error("Configure o remetente verificado e a chave de envio antes de ativar e-mails.");
  const origem=url.origin;
  async function enviar({para,assunto,texto,idempotencia}){
    if(!emailValido(para))throw new Error("Endereço inválido.");
    const r=await fetchFn("https://api.resend.com/emails",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{Authorization:"Bearer "+chave,"Content-Type":"application/json","Idempotency-Key":idempotencia},
      body:JSON.stringify({from:"WorkFlow <"+remetente+">",to:[para],subject:assunto,text:texto,reply_to:CONTATO})
    });
    if(!r.ok){await r.body?.cancel();throw new Error("Serviço de e-mail recusou o envio (HTTP "+r.status+").");}
    const data=await r.json();
    if(typeof data.id!=="string"||!data.id)throw new Error("Resposta inválida do serviço de e-mail.");
  }
  function mensagem(tipo,para,token,hash){
    if(tipo==="recuperacao")return {para,assunto:"WorkFlow | Redefinição de senha",idempotencia:"wf-recuperacao-"+hash,
      texto:"Foi solicitada a redefinição da senha da sua conta WorkFlow.\n\nAbra o link abaixo em até 30 minutos e escolha uma nova senha:\n"+origem+"/redefinir-senha.html#"+token+"\n\nCaso não tenha solicitado, ignore este e-mail. Nenhuma senha foi alterada. Não encaminhe este link.\nSuporte: "+CONTATO};
    if(tipo==="verificacao")return {para,assunto:"WorkFlow | Confirme seu e-mail",idempotencia:"wf-verificacao-"+hash,
      texto:"Confirme o e-mail da sua conta WorkFlow. Abra o link abaixo no mesmo navegador em que estiver conectado à sua conta, em até 30 minutos:\n"+origem+"/verificar-email.html#"+token+"\n\nSe você não solicitou esta verificação, ignore a mensagem.\nSuporte: "+CONTATO};
    return {para,assunto:"WorkFlow | Senha alterada",idempotencia:"wf-alerta-"+hash,
      texto:"A senha da sua conta WorkFlow foi redefinida. As sessões anteriores foram encerradas. Se você não fez esta alteração, fale imediatamente com o suporte: "+CONTATO+"\n"+origem+"/painel.html"};
  }
  return {ativo:true,enviar,mensagem};
}
const sha=v=>crypto.createHash("sha256").update(v).digest("hex");
function tokenNovo(){const token=crypto.randomBytes(32).toString("hex");return {token,hash:sha(token)};}
function emailConfirmado(u){return !!(u?.email_verificado_em&&u.email_verificado_endereco===u.email);}
const MENSAGEM_RECUPERACAO="Se houver uma conta elegível com esse e-mail, enviaremos as instruções de recuperação. Confira também a caixa de spam ou procure o responsável pelo acesso.";
const MENSAGEM_VERIFICACAO="Se o e-mail ainda não estiver confirmado, enviaremos um link de verificação. Abra-o estando conectado à sua conta.";
// Fila em memória: resposta pública não aguarda consulta nem envio. Limite evita crescimento sem controle.
// Caso o processo seja reiniciado durante o envio, o usuário poderá solicitar novamente após o intervalo.
function criarFila({limite=32,concorrencia=2,log=()=>{}}={}){
  let executando=0;const itens=[];const espera=[];
  function processar(){
    while(executando<concorrencia&&itens.length){
      const tarefa=itens.shift();executando++;
      Promise.resolve().then(tarefa).catch(()=>log()).finally(()=>{executando--;processar();if(!executando&&!itens.length)espera.splice(0).forEach(f=>f());});
    }
  }
  return {enfileirar(fn){if(executando+itens.length>=limite)return false;itens.push(fn);setImmediate(processar);return true;},
    aguardar(){return !executando&&!itens.length?Promise.resolve():new Promise(r=>espera.push(r));}};
}
function criarRecuperacao({email,db,fila=criarFila({log:()=>console.warn("WorkFlow: falha ao processar e-mail.")})}){
  function agendar(m){return fila.enfileirar(()=>email.enviar(m));}
  async function emitirRecuperacao(endereco){
    const gerado=await db().transacao(async tx=>{
      const u=await tx.get("SELECT id,email,ativo,email_verificado_em,email_verificado_endereco FROM usuarios WHERE email=? FOR UPDATE",[endereco]);
      if(!u?.ativo||!emailConfirmado(u))return null;
      const r=await tx.get(`SELECT COUNT(*) FILTER(WHERE criado_em > CURRENT_TIMESTAMP - INTERVAL '1 hour') AS hora,
        COUNT(*) FILTER(WHERE criado_em > CURRENT_TIMESTAMP - INTERVAL '2 minutes') AS recente
        FROM recuperacoes_senha WHERE usuario_id=? AND origem='EMAIL'`,[u.id]);
      if(Number(r.hora)>=3||Number(r.recente)>0)return null;
      // Solicitação anônima nunca invalida link manual ou link de recuperação já enviado.
      const {token,hash}=tokenNovo();
      await tx.run(`INSERT INTO recuperacoes_senha(usuario_id,token_hash,expira_em,origem,email_destino)
        VALUES (?,?,CURRENT_TIMESTAMP + INTERVAL '30 minutes','EMAIL',?)`,[u.id,hash,u.email]);
      return {token,hash,para:u.email};
    });
    if(gerado)await email.enviar(email.mensagem("recuperacao",gerado.para,gerado.token,gerado.hash));
  }
  function solicitar(endereco){
    if(email.ativo&&emailValido(endereco))fila.enfileirar(()=>emitirRecuperacao(endereco.toLowerCase().trim()));
    return MENSAGEM_RECUPERACAO;
  }
  async function emitirVerificacao(conta){
    const gerado=await db().transacao(async tx=>{
      const u=await tx.get("SELECT id,email,ativo,versao_sessao,email_verificado_em,email_verificado_endereco FROM usuarios WHERE id=? AND empresa_id=? FOR UPDATE",[conta.id,conta.empresa_id]);
      if(!u?.ativo||u.versao_sessao!==conta.versao_sessao||emailConfirmado(u)||!emailValido(u.email))return null;
      const r=await tx.get(`SELECT COUNT(*) FILTER(WHERE criado_em > CURRENT_TIMESTAMP - INTERVAL '1 hour') AS hora,
        COUNT(*) FILTER(WHERE criado_em > CURRENT_TIMESTAMP - INTERVAL '2 minutes') AS recente
        FROM verificacoes_email WHERE usuario_id=?`,[u.id]);
      if(Number(r.hora)>=3||Number(r.recente)>0)return null;
      const {token,hash}=tokenNovo();
      await tx.run(`INSERT INTO verificacoes_email(usuario_id,email_destino,token_hash,expira_em)
        VALUES (?,?,?,CURRENT_TIMESTAMP + INTERVAL '30 minutes')`,[u.id,u.email,hash]);
      return {token,hash,para:u.email};
    });
    if(gerado)await email.enviar(email.mensagem("verificacao",gerado.para,gerado.token,gerado.hash));
  }
  function solicitarVerificacao(conta){
    if(email.ativo)fila.enfileirar(()=>emitirVerificacao(conta));
    return MENSAGEM_VERIFICACAO;
  }
  async function confirmar(conta,token){
    if(!email.ativo||typeof token!=="string"||!/^[0-9a-f]{64}$/.test(token))return false;
    return db().transacao(async tx=>{
      const u=await tx.get("SELECT id,email,ativo,versao_sessao FROM usuarios WHERE id=? AND empresa_id=? FOR UPDATE",[conta.id,conta.empresa_id]);
      if(!u?.ativo||u.versao_sessao!==conta.versao_sessao)return false;
      const r=await tx.get(`SELECT id FROM verificacoes_email WHERE usuario_id=? AND email_destino=? AND token_hash=? AND usado_em IS NULL AND expira_em>CURRENT_TIMESTAMP FOR UPDATE`,[u.id,u.email,sha(token)]);
      if(!r)return false;
      await tx.run("UPDATE usuarios SET email_verificado_em=CURRENT_TIMESTAMP,email_verificado_endereco=email WHERE id=?",[u.id]);
      await tx.run("UPDATE verificacoes_email SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[u.id]);
      return true;
    });
  }
  function notificarSenha(u,hash){
    if(email.ativo&&emailConfirmado(u)&&emailValido(u.email))agendar(email.mensagem("alerta",u.email,null,hash));
  }
  return {ativo:email.ativo,solicitar,solicitarVerificacao,confirmar,notificarSenha,fila};
}
module.exports={criarEmail,criarRecuperacao,criarFila,emailConfirmado,emailValido,sha,tokenNovo,MENSAGEM_RECUPERACAO,MENSAGEM_VERIFICACAO};

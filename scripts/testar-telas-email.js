// Teste da lógica das telas com DOM e fetch simulados. Não substitui teste visual no navegador.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
function elemento(extra={}){return {hidden:false,disabled:false,textContent:"",eventos:{},addEventListener(n,f){this.eventos[n]=f;},...extra};}
async function tela(nome,elementos,fetch,hash="",sessao=null){
 const html=fs.readFileSync(path.join(__dirname,"..","public",nome),"utf8");
 const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 const estado={limpouHash:false};
 vm.runInNewContext(script,{document:{getElementById(id){assert.ok(elementos[id],id);return elementos[id];}},fetch,
   location:{hash,pathname:"/"+nome},history:{replaceState(_,_2,p){assert.equal(p,"/"+nome);estado.limpouHash=true;}},localStorage:{getItem(k){assert.equal(k,"fluxoos_token");return sessao;}},decodeURIComponent});
 await new Promise(r=>setImmediate(r));return estado;
}
const resposta=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
(async()=>{
 const btn=elemento(),form=elemento({hidden:true,elements:{email:{value:"teste@example.invalid"}},querySelector(){return btn;},reset(){this.elements.email.value="";}}),msg=elemento(),intro=elemento();
 await tela("recuperar-senha.html",{form,msg,intro},async url=>{assert.equal(url,"/auth/recuperacao-disponivel");return resposta({ativo:false});});
 assert.equal(form.hidden,true);assert.match(intro.textContent,/indisponível/);
 await tela("recuperar-senha.html",{form,msg,intro},async(url,o)=>{
   if(url==="/auth/recuperacao-disponivel")return resposta({ativo:true});
   assert.equal(url,"/auth/solicitar-recuperacao");assert.equal(JSON.parse(o.body).email,"teste@example.invalid");
   return resposta({mensagem:"Instruções se houver conta elegível."},202);
 });
 assert.equal(form.hidden,false);
 await form.eventos.submit({preventDefault(){}});
 assert.equal(form.hidden,true);assert.match(msg.textContent,/elegível/);
 const token="a".repeat(64),confirmar=elemento({hidden:true}),msg2=elemento();
 let estado=await tela("verificar-email.html",{confirmar,msg:msg2},async()=>{throw Error("Sem sessão não envia");},"#"+token,null);
 assert.equal(estado.limpouHash,true);assert.equal(confirmar.hidden,true);assert.match(msg2.textContent,/Entre na sua conta/);
 estado=await tela("verificar-email.html",{confirmar,msg:msg2},async(url,o)=>{
   assert.equal(url,"/auth/confirmar-email");assert.equal(o.headers.Authorization,"Bearer sessao-ficticia");assert.equal(JSON.parse(o.body).token,token);return resposta({mensagem:"E-mail confirmado."});
 },"#"+token,"sessao-ficticia");
 assert.equal(estado.limpouHash,true);assert.equal(confirmar.hidden,false);
 await confirmar.eventos.click();
 assert.equal(confirmar.hidden,true);assert.match(msg2.textContent,/confirmado/);
 console.log("Telas: indisponibilidade, envio, confirmação com sessão e limpeza do token da URL — OK (DOM/fetch simulados).");
})().catch(e=>{console.error(e);process.exit(1);});

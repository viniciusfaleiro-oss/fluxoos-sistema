"use strict";
const $ = id=>document.getElementById(id);
const key="workflow_superadmin_token";
const token=()=>sessionStorage.getItem(key);
const e=v=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
const data=v=>v?String(v).split("-").reverse().join("/"):"—";
const rotulos={ATIVA:"Ativa",PENDENTE:"Pendente",VENCIDA:"Vencida",SUSPENSA:"Suspensa"};
let empresas=[],versao=0;
function sair(){++versao;sessionStorage.removeItem(key);empresas=[];$("painel").hidden=true;$("login").hidden=false;$("sair-admin").hidden=true;$("empresas").replaceChildren();$("eventos").replaceChildren();$("stats").replaceChildren();$("modal-conteudo").replaceChildren();if($("modal").open)$("modal").close();$("login-admin").reset();}
async function api(url,opts={}){
 const t=token();const r=await fetch(url,{...opts,cache:"no-store",headers:{"Content-Type":"application/json",...(t?{Authorization:"Bearer "+t}:{})}});
 const b=await r.json();
 if(!r.ok){if(r.status===401&&url!=="/superadmin/login"&&t===token())sair();throw new Error(b.erro||"Erro na requisição.");}
 return b;
}
function erro(e){$("mensagem").textContent=e.message;}
function formSubmit(f,fn){f.addEventListener("submit",async ev=>{ev.preventDefault();const b=f.querySelector("button");if(b.disabled)return;b.disabled=true;$("mensagem").textContent="";try{await fn(Object.fromEntries(new FormData(f)))}catch(e){erro(e);alert(e.message);}finally{b.disabled=false;}});}
function render(){
 const busca=$("busca").value.trim().toLowerCase(),f=$("filtro").value;
 $("stats").innerHTML=[["Empresas",empresas.length],["Ativas",empresas.filter(x=>x.acesso==="ATIVA").length],["Pendentes",empresas.filter(x=>x.acesso==="PENDENTE").length],["Vencidas / suspensas",empresas.filter(x=>["VENCIDA","SUSPENSA"].includes(x.acesso)).length]].map(([l,n])=>`<div><small>${l}</small><b>${n}</b></div>`).join("");
 $("empresas").innerHTML=empresas.filter(x=>(!f||x.acesso===f)&&(!busca||String(x.id)===busca||String(x.nome).toLowerCase().includes(busca))).map(x=>`<tr><td><strong>#${Number(x.id)} · ${e(x.nome)}</strong><br><small>${e(x.telefone)}</small></td><td>${e(x.plano||"TESTE")}</td><td><span class="tag ${e(x.acesso)}">${e(rotulos[x.acesso]||x.acesso)}</span></td><td>${data(x.acesso_ate)}</td><td>${Number(x.usuarios)}</td><td>${Number(x.ordens)}</td><td><div class="actions"><button onclick="assinatura(${Number(x.id)})">Gerenciar acesso</button><button class="secondary" onclick="proprietarios(${Number(x.id)})">Proprietários</button></div></td></tr>`).join("")||'<tr><td colspan="7">Nenhuma empresa encontrada.</td></tr>';
}
async function carregar(){
 const t=token(),v=++versao;if(!t)return;
 const [lista,eventos]=await Promise.all([api("/superadmin/empresas"),api("/superadmin/eventos")]);
 if(t!==token()||v!==versao)return;
 empresas=lista;render();$("eventos").innerHTML=eventos.map(x=>`<tr><td>${e(new Date(x.criado_em).toLocaleString("pt-BR"))}</td><td>#${Number(x.empresa_id)}</td><td>${e(x.admin_nome)}</td><td>${e(x.tipo)}</td><td><small>${e(JSON.stringify(x.detalhes))}</small></td></tr>`).join("")||'<tr><td colspan="5">Nenhuma ação registrada.</td></tr>';
 $("painel").hidden=false;$("login").hidden=true;$("sair-admin").hidden=false;$("mensagem").textContent="";
}
function modal(titulo,html){$("modal-titulo").textContent=titulo;$("modal-conteudo").innerHTML=html;if(!$("modal").open)$("modal").showModal();return $("modal-conteudo");}
function assinatura(id){
 const x=empresas.find(x=>x.id===id);if(!x)return;
 const c=modal("Assinatura · "+x.nome,`<p>Liberação manual. Ativar exige uma data válida. O sistema não verifica pagamentos nesta versão.</p><form><label>Plano<select name="plano"><option value="TESTE">Teste</option><option value="MENSAL">Mensal · R$ 149,99</option><option value="ANUAL">Anual · R$ 1.499,99</option></select></label><label>Situação<select name="status"><option value="PENDENTE">Pendente</option><option value="ATIVA">Ativa</option><option value="SUSPENSA">Suspensa</option></select></label><label>Acesso até (inclusive)<input type="date" name="acesso_ate"></label><button>Salvar acesso</button></form>`);
 const f=c.querySelector("form");f.elements.plano.value=x.plano||"TESTE";f.elements.status.value=x.status;f.elements.acesso_ate.value=x.acesso_ate||"";
 formSubmit(f,async b=>{if(b.status==="ATIVA"&&!b.acesso_ate)throw new Error("Informe a data final de acesso.");if(!confirm("Confirmar mudança de acesso para esta empresa?"))return;await api("/superadmin/empresas/"+id+"/assinatura",{method:"PUT",body:JSON.stringify({...b,acesso_ate:b.acesso_ate||null})});$("modal").close();await carregar();});
}
async function proprietarios(id){
 const t=token();
 try{const u=await api("/superadmin/empresas/"+id+"/proprietarios");if(t!==token())return;
 modal("Proprietários · Empresa #"+id,u.map(x=>`<p><strong>${e(x.nome)}</strong><br>${e(x.email)} · ${x.ativo?"Ativo":"Inativo"}<br>${x.ativo?`<button class="secondary" onclick="recuperar(${id},${Number(x.id)})">Gerar link de recuperação</button>`:""}</p>`).join("<hr>")||"<p>Nenhum proprietário encontrado.</p>");
 }catch(e){erro(e);}
}
async function recuperar(id,uid){
 if(!confirm("Confirme a identidade do proprietário antes de entregar o link. Gerar recuperação privada de 30 minutos?"))return;
 try{const t=token(),r=await api("/superadmin/empresas/"+id+"/proprietarios/"+uid+"/recuperacao",{method:"POST"});if(t!==token())return;prompt("Link privado (30 minutos). Entregue somente ao titular:",location.origin+"/redefinir-senha.html#"+encodeURIComponent(r.token));await carregar();}catch(e){erro(e);}
}
formSubmit($("login-admin"),async b=>{const r=await api("/superadmin/login",{method:"POST",body:JSON.stringify(b)});sessionStorage.setItem(key,r.token);$("login-admin").reset();await carregar();});
$("sair-admin").onclick=sair;$("fechar").onclick=()=>$("modal").close();$("atualizar").onclick=()=>carregar().catch(erro);$("busca").oninput=render;$("filtro").onchange=render;
if(token())carregar().catch(erro);

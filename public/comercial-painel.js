"use strict";
let sessaoComercial = null;
let sessaoPedido = 0;
let verificandoSessao = false;
let equipeComercial = [];
let financeiroComercial = null;
let configCarregada = false;
let logoEmpresa = null;
let logoPedido = 0;
let versaoComercial = 0;
const elCom = id => document.getElementById(id);
function atualizarEmailUI(u){
  for(const id of ["verificar-email-painel","verificar-email-pendente"])elCom(id)?.classList.toggle("hidden",!(u?.recuperacao_email_ativa&&!u.email_confirmado));
}
let solicitandoVerificacao=false;
async function solicitarEmailConfirmacao(){
  if(solicitandoVerificacao)return;
  const t=getToken();solicitandoVerificacao=true;
  try{
    const r=await api("/auth/solicitar-verificacao-email",{method:"POST",body:"{}"});
    if(t===getToken())alert(r.mensagem);
  }catch(e){if(t===getToken())alert(e.message);}
  finally{solicitandoVerificacao=false;}
}
let documentosRegistro=null;
async function consultarDocumentosRegistro(){
  const r=await fetch("/legal/documentos",{cache:"no-store"});
  if(!r.ok)throw new Error("Não foi possível verificar os documentos legais. Tente novamente.");
  return r.json();
}
function aplicarDocumentosRegistro(docs){
  documentosRegistro=docs;
  const grupo=elCom("registro-legal");
  grupo.hidden=!docs.publicado;
  for(const c of grupo.querySelectorAll("input[type=checkbox]")){
    c.checked=false;c.disabled=!docs.publicado;c.required=docs.publicado;
  }
}
function mostrarLegal(u){
  telaComercial("legal");
  const form=elCom("form-legal");
  form.reset();form.hidden=!u.legal.pendente;
  elCom("legal-info").textContent=u.legal.pendente
    ?"Leia os documentos vigentes (versão "+u.legal.rotulo+") e confirme para continuar."
    :"Aguarde o responsável pela empresa aceitar os documentos vigentes.";
}
async function aceitarDocumentos(e){
  e.preventDefault();
  const form=e.target, token=getToken(), versao=sessaoComercial?.legal?.versao;
  try{
    await api("/auth/documentos/aceitar",{method:"POST",body:JSON.stringify({versao_documentos:versao,aceite_termos:form.elements.aceite_termos.checked,ciencia_privacidade:form.elements.ciencia_privacidade.checked})});
    if(token===getToken())atualizarAuth();
  }catch(err){alert(err.message);}
}
document.addEventListener("DOMContentLoaded",()=>elCom("form-legal").addEventListener("submit",aceitarDocumentos));
const ehProprietario = () => sessaoComercial?.papel === "PROPRIETARIO";
const PERMISSOES_UI = [
  ["CLIENTES_CONSULTAR","Clientes — consultar",[]],
  ["CLIENTES_EDITAR","Clientes — cadastrar e editar",["CLIENTES_CONSULTAR"]],
  ["EQUIPAMENTOS_CONSULTAR","Equipamentos — consultar",["CLIENTES_CONSULTAR"]],
  ["EQUIPAMENTOS_EDITAR","Equipamentos — cadastrar e editar",["EQUIPAMENTOS_CONSULTAR"]],
  ["OS_CONSULTAR","Ordens de serviço — consultar, histórico e documentos",["CLIENTES_CONSULTAR","EQUIPAMENTOS_CONSULTAR"]],
  ["OS_EDITAR","Ordens de serviço — criar, editar, ficha, compartilhar link e avançar status",["OS_CONSULTAR","ESTOQUE_CONSULTAR"]],
  ["OS_GERENCIAR","Ordens de serviço — cancelar, reabrir e arquivar/restaurar",["OS_EDITAR"]],
  ["ESTOQUE_CONSULTAR","Estoque — consultar saldo, venda e movimentações",[]],
  ["ESTOQUE_CADASTRAR","Estoque — cadastrar e editar peças, ver custos e definir preços",["ESTOQUE_CONSULTAR"]],
  ["ESTOQUE_MOVIMENTAR","Estoque — registrar entradas e saídas manuais",["ESTOQUE_CONSULTAR"]],
  ["FINANCEIRO_CONSULTAR","Financeiro — consultar valores, custos, recebimentos e emitir recibos",[]],
  ["FINANCEIRO_RECEBER","Financeiro — registrar pagamentos",["FINANCEIRO_CONSULTAR"]],
  ["FINANCEIRO_AJUSTAR","Financeiro — estornar pagamentos e editar custos",["FINANCEIRO_CONSULTAR"]],
  ["EMPRESA_CONFIGURAR","Configurações — editar dados, logo e garantia padrão",[]]
];
const PERMISSOES_PADRAO_UI=["CLIENTES_CONSULTAR","CLIENTES_EDITAR","EQUIPAMENTOS_CONSULTAR","EQUIPAMENTOS_EDITAR","OS_CONSULTAR","OS_EDITAR","ESTOQUE_CONSULTAR"];
const pode = p => ehProprietario() || (Array.isArray(sessaoComercial?.permissoes) && sessaoComercial.permissoes.includes(p));
const PERMISSAO_PAGINA = {ordens:"OS_CONSULTAR",clientes:"CLIENTES_CONSULTAR",equipamentos:"EQUIPAMENTOS_CONSULTAR",estoque:"ESTOQUE_CONSULTAR",financeiro:"FINANCEIRO_CONSULTAR",configuracoes:"EMPRESA_CONFIGURAR"};
function podePagina(nome) {
  if(nome==="dashboard")return true;
  if(nome==="equipe")return ehProprietario();
  return Object.hasOwn(PERMISSAO_PAGINA,nome)&&pode(PERMISSAO_PAGINA[nome]);
}
function aplicarPermissoesUI(){
  document.body.dataset.permissoes=PERMISSOES_UI.map(([p])=>p).filter(p=>pode(p)).join(" ");
  elCom("dashboard-sem-os").classList.toggle("hidden",pode("OS_CONSULTAR"));
}
function montarPermissoes(container,selecionadas=[]){
  container.innerHTML=PERMISSOES_UI.map(([p,label])=>`<label class="inline permissao-item"><input type="checkbox" name="permissoes" value="${p}" ${selecionadas.includes(p)?"checked":""}><span>${label}</span></label>`).join("");
  const campos=()=>[...container.querySelectorAll('input[name="permissoes"]')];
  const porId=p=>campos().find(c=>c.value===p);
  function ativar(p){
    const c=porId(p);if(!c)return;c.checked=true;
    (PERMISSOES_UI.find(([id])=>id===p)?.[2]||[]).forEach(ativar);
  }
  function desativar(p){
    const c=porId(p);if(!c)return;c.checked=false;
    for(const [id,,deps] of PERMISSOES_UI)if(deps.includes(p))desativar(id);
  }
  campos().forEach(c=>c.addEventListener("change",()=>c.checked?ativar(c.value):desativar(c.value)));
  campos().filter(c=>c.checked).forEach(c=>ativar(c.value));
}

const dataCom = v => v ? String(v).slice(0,10).split("-").reverse().join("/") : "—";
const dinheiroCom = v => v == null ? "—" : formataMoeda(Number(v)/100);
const estadosAcesso = { PENDENTE:"Aguardando liberação", ATIVA:"Ativa", SUSPENSA:"Acesso suspenso", VENCIDA:"Assinatura vencida" };
const STATUS_RECEBIMENTO = ["APROVADO","EM_ANDAMENTO","PRONTO","ENTREGUE"];
function limparComercial() {
  ++sessaoPedido; ++versaoComercial; ++logoPedido;
  sessaoComercial = null; atualizarEmailUI(null); equipeComercial = []; financeiroComercial = null; configCarregada = false; logoEmpresa = null;
  document.body.classList.remove("funcionario");
  document.body.removeAttribute("data-permissoes");
  for (const id of ["lista-equipe","financeiro-ordens","financeiro-pagamentos","resumo-financeiro","config-assinatura","comercial-conteudo"]) elCom(id).replaceChildren();
  for (const id of ["form-equipe","form-config-empresa","filtro-financeiro"]) elCom(id).reset();
  montarPermissoes(elCom("permissoes-novo-funcionario"),PERMISSOES_PADRAO_UI);
  elCom("nome-empresa-conectada").textContent = "";
  elCom("empresa-logo-previa").removeAttribute("src"); elCom("empresa-logo-previa").classList.add("hidden");
  document.querySelectorAll('select[name="tecnico_id"]').forEach(s => s.replaceChildren(new Option("Sem responsável","")));
  if(elCom("dialog-comercial").open) elCom("dialog-comercial").close();
}
function telaComercial(tela) {
  for(const [id,t] of [["box-auth","login"],["box-painel","painel"],["box-pendente","pendente"],["box-legal","legal"]]) elCom(id).classList.toggle("hidden",tela!==t);
}
async function autenticarPainelComercial() {
  const token = getToken(), pedido = ++sessaoPedido;
  pararSincronizacao();
  if(!token){sessaoComercial=null;telaComercial("login");mostrarAcesso("login");return;}
  telaComercial("pendente");
  elCom("pendente-titulo").textContent="Verificando acesso...";
  elCom("pendente-info").textContent="";
  try {
    const u = await api("/auth/sessao");
    if(token !== getToken() || pedido !== sessaoPedido) return;
    sessaoComercial=u;
    atualizarEmailUI(u);
    if(u.legal?.pendente || u.legal?.empresa_pendente) {mostrarLegal(u);return;}
    if(u.acesso !== "ATIVA") {mostrarPendenteComercial(u);return;}
    document.body.classList.toggle("funcionario",!ehProprietario());
    aplicarPermissoesUI();
    elCom("nome-empresa-conectada").textContent=u.empresa_nome;
    elCom("status-sessao").textContent=u.nome+" · "+(ehProprietario()?"Proprietário":"Funcionário");
    elCom("btn-sair").classList.remove("hidden");
    telaComercial("painel");mostrarPagina("dashboard");
    if(pode("OS_EDITAR"))carregarResponsaveis().catch(e=>console.warn(e.message));
    carregarTudo();iniciarSincronizacao();
  } catch(e) {
    if(token!==getToken() || pedido!==sessaoPedido)return;
    elCom("pendente-titulo").textContent="Não foi possível verificar o acesso";
    elCom("pendente-info").textContent=e.message;
  }
}
function mostrarPendenteComercial(u) {
  telaComercial("pendente");
  elCom("pendente-titulo").textContent=estadosAcesso[u.acesso]||"Acesso indisponível";
  elCom("pendente-info").textContent=(u.empresa_nome||"Sua empresa")+" · "+(u.plano||"Plano a definir")+(u.acesso_ate?" · Acesso até "+dataCom(u.acesso_ate):"")+". Entre em contato com a administração do WorkFlow para regularizar o acesso.";
}
function bloquearAcessoComercial(acesso) {
  const u={...sessaoComercial,acesso};
  pararSincronizacao();
  cancelarEdicaoOS(true); cancelarEdicaoCliente(true); cancelarEdicaoEquipamento(true);
  limparEstadoEstoque(); limparComercial(); sessaoComercial=u;
  limparDadosPainel(); elCom("lista-estoque").replaceChildren(); elCom("conteudo-detalhes-cliente").replaceChildren(); elCom("conteudo-detalhes-equipamento").replaceChildren(); document.querySelectorAll("dialog[open]").forEach(d=>d.close());
  mostrarPendenteComercial(u);
}
async function verificarSessaoAtiva() {
  if(verificandoSessao || sessaoComercial?.acesso!=="ATIVA")return;
  const token=getToken(); verificandoSessao=true;
  try {
    const u=await api("/auth/sessao");
    if(token!==getToken() || sessaoComercial?.acesso!=="ATIVA")return;
    atualizarEmailUI(u);
    if(u.legal?.pendente || u.legal?.empresa_pendente){sair();return;}
    if(u.acesso!=="ATIVA")bloquearAcessoComercial(u.acesso);
    else if(u.papel!==sessaoComercial.papel || JSON.stringify(u.permissoes)!==JSON.stringify(sessaoComercial.permissoes)){sair();}
  } catch(e){console.warn(e.message);}
  finally {verificandoSessao=false;}
}
function transicoesComerciais(os){
  if(os.arquivada||!pode("OS_EDITAR"))return [];
  const mapa={ORCAMENTO:["APROVADO","NAO_APROVADO","CANCELADO"],APROVADO:["EM_ANDAMENTO","CANCELADO"],EM_ANDAMENTO:["PRONTO","CANCELADO"],PRONTO:["ENTREGUE","EM_ANDAMENTO","CANCELADO"],NAO_APROVADO:["ORCAMENTO"]};
  return (mapa[os.status]||[]).filter(s=>pode("OS_GERENCIAR")||!["CANCELADO","ORCAMENTO"].includes(s));
}
async function carregarResponsaveis() {
  if(!pode("OS_EDITAR"))return [];
  const t=getToken(), lista=await api("/equipe/responsaveis");
  if(t!==getToken()||sessaoComercial?.acesso!=="ATIVA")return [];
  preencherResponsaveis(elCom("form-os").elements.tecnico_id,lista);
  return lista;
}
function preencherResponsaveis(select,lista,preferido=select.value) {
  select.replaceChildren(new Option("Sem responsável",""));
  for(const u of lista.filter(u=>u.ativo))select.add(new Option(u.nome,String(u.id)));
  select.value=lista.some(u=>u.ativo&&String(u.id)===String(preferido))?String(preferido):"";
}
function lerFichaFormulario(form){
  const fd=new FormData(form);
  const campos=["tecnico_id","estado_entrada","acessorios","diagnostico","procedimentos","observacoes_internas","garantia"];
  return {...Object.fromEntries(campos.map(c=>[c,fd.get(c)||null])),compartilhar_laudo:fd.has("compartilhar_laudo")};
}
function dialogComercial(titulo,html){
  const d=elCom("dialog-comercial");
  elCom("comercial-titulo").textContent=titulo;
  elCom("comercial-conteudo").innerHTML=html;
  if(!d.open)d.showModal();
  return elCom("comercial-conteudo");
}
async function abrirFichaOS(id){
  const token=getToken();
  try{
    const [os,lista]=await Promise.all([api("/os/"+id),api("/equipe/responsaveis")]);
    if(token!==getToken()||sessaoComercial?.acesso!=="ATIVA")return;
    const destino=dialogComercial("Ficha técnica · OS #"+id,"");
    destino.append(elCom("template-ficha").content.cloneNode(true));
    const form=destino.querySelector("form");
    preencherResponsaveis(form.elements.tecnico_id,lista,os.tecnico_id);
    for(const c of ["estado_entrada","acessorios","diagnostico","procedimentos","observacoes_internas","garantia"])form.elements[c].value=os[c]||"";
    form.elements.compartilhar_laudo.checked=os.compartilhar_laudo;
    vincularForm(form,async()=>{
      await api("/os/"+id+"/ficha",{method:"PATCH",body:JSON.stringify({...lerFichaFormulario(form),atualizado_original:os.atualizado_em})});
      if(token!==getToken())return;
      elCom("dialog-comercial").close();await carregarTudo();await verDetalhesOS(id);
    });
  }catch(e){alert(e.message);}
}
async function abrirHistoricoOS(id){
  const t=getToken();try{
    const lista=await api("/os/"+id+"/historico");
    if(t!==getToken()||sessaoComercial?.acesso!=="ATIVA")return;
    dialogComercial("Histórico · OS #"+id,lista.map(h=>`<p class="comercial-msg"><strong>${escapeHTML(h.descricao)}</strong><br><small>${escapeHTML(new Date(h.criado_em).toLocaleString("pt-BR"))} · ${escapeHTML(h.usuario_nome||h.origem)}${h.versao?" · versão "+Number(h.versao):""}</small></p>`).join("<hr>")||"<p>Nenhum evento registrado.</p>");
  }catch(e){alert(e.message);}
}
function vincularForm(form,acao){
  form.addEventListener("submit",async e=>{
    e.preventDefault();const b=form.querySelector('button:not([type]),button[type="submit"]');
    if(b?.disabled)return;if(b)b.disabled=true;
    try{await acao(Object.fromEntries(new FormData(form)));}catch(err){alert(err.message);}finally{if(b)b.disabled=false;}
  });
}
function abrirSenha(){
  if(!getToken()||!sessaoComercial)return;
  const c=dialogComercial("Alterar senha",'<form><label>Senha atual<input name="senha_atual" required type="password" autocomplete="current-password"></label><label>Nova senha (mínimo 10 caracteres)<input name="nova_senha" type="password" required minlength="10" maxlength="72" autocomplete="new-password"></label><label>Confirmar nova senha<input name="confirmacao" type="password" required autocomplete="new-password"></label><button>Alterar senha</button></form>');
  vincularForm(c.querySelector("form"),async b=>{
    if(b.nova_senha!==b.confirmacao)throw new Error("As senhas não coincidem.");
    await api("/auth/alterar-senha",{method:"POST",body:JSON.stringify({senha_atual:b.senha_atual,nova_senha:b.nova_senha})});
    sair();alert("Senha alterada. Entre novamente.");
  });
}
function carregarPaginaComercial(nome) {
  if(!podePagina(nome))return;
  const fn={financeiro:carregarFinanceiro,equipe:carregarEquipe,configuracoes:carregarConfiguracoes}[nome];
  if(fn)fn().catch(e=>{if(podePagina(nome))alert(e.message);});
}
async function carregarEquipe(){
  const t=getToken(),l=await api("/equipe");
  if(t!==getToken()||!ehProprietario())return;
  equipeComercial=l;
  elCom("lista-equipe").innerHTML=l.map(u=>`<tr><td>${escapeHTML(u.nome)}</td><td>${escapeHTML(u.email)}</td><td>${u.papel==="PROPRIETARIO"?"Proprietário":"Funcionário"}</td><td>${u.ativo?"Ativo":"Inativo"}</td><td>${u.papel==="FUNCIONARIO"?`<div class="acoes-os"><button class="btn-secondary" onclick="editarFuncionario(${Number(u.id)},false)">Editar</button><button class="btn-secondary" onclick="editarPermissoesFuncionario(${Number(u.id)})">Permissões</button><button class="btn-secondary" onclick="editarFuncionario(${Number(u.id)},true)">${u.ativo?"Desativar":"Ativar"}</button>${u.ativo?`<button class="btn-secondary" onclick="recuperarFuncionario(${Number(u.id)})">Redefinir senha</button>`:""}</div>`:"—"}</td></tr>`).join("");
}
async function editarFuncionario(id,alternar){
  const u=equipeComercial.find(u=>u.id===id);if(!u)return;
  const nome=alternar?u.nome:prompt("Nome do funcionário",u.nome);
  if(!nome || (alternar&&!confirm((u.ativo?"Desativar":"Ativar")+" este usuário? A sessão atual será encerrada.")))return;
  try{await api("/equipe/"+id,{method:"PATCH",body:JSON.stringify({nome,ativo:alternar?!u.ativo:u.ativo})});await carregarEquipe();await carregarResponsaveis();}catch(e){alert(e.message);}
}
function editarPermissoesFuncionario(id){
  if(!ehProprietario())return;
  const u=equipeComercial.find(u=>u.id===id && u.papel==="FUNCIONARIO");if(!u)return;
  const c=dialogComercial("Permissões · "+u.nome,`<p class="muted">Marque apenas os acessos necessários. Ao liberar uma operação, as consultas que ela exige são liberadas também. Exclusões definitivas, equipe e exportação são exclusivas do proprietário.</p>
  <form><div class="permissoes-grid"></div><div class="acoes-os"><button>Salvar permissões</button><button type="button" class="btn-secondary" id="ver-historico-permissoes">Histórico das alterações</button></div></form><div id="historico-permissoes"></div>`);
  montarPermissoes(c.querySelector(".permissoes-grid"),u.permissoes||[]);
  const form=c.querySelector("form");
  vincularForm(form,async()=>{
    if(!confirm("Confirmar alteração? A sessão atual do funcionário será encerrada."))return;
    const t=getToken();
    await api("/equipe/"+id+"/permissoes",{method:"PUT",body:JSON.stringify({permissoes:new FormData(form).getAll("permissoes")})});
    if(t!==getToken()||!ehProprietario())return;
    elCom("dialog-comercial").close();await carregarEquipe();alert("Permissões atualizadas.");
  });
  c.querySelector("#ver-historico-permissoes").onclick=async()=>{
    try{
      const t=getToken(),lista=await api("/equipe/"+id+"/permissoes/historico");
      if(t!==getToken()||!ehProprietario()||!c.querySelector("#historico-permissoes"))return;
      const rotular=ps=>ps.map(p=>PERMISSOES_UI.find(([id])=>id===p)?.[1]||p).join("; ")||"Nenhuma";
      c.querySelector("#historico-permissoes").innerHTML=lista.map(h=>`<p class="comercial-msg"><strong>${escapeHTML(h.autor)} · ${escapeHTML(new Date(h.criado_em).toLocaleString("pt-BR"))}</strong><br><small>Anterior: ${escapeHTML(rotular(h.anteriores))}<br>Novo: ${escapeHTML(rotular(h.novas))}</small></p>`).join("<hr>")||"<p>Nenhuma alteração registrada.</p>";
    }catch(e){alert(e.message);}
  };
}
async function recuperarFuncionario(id){
  if(!confirm("Gerar link de recuperação válido por 30 minutos? Compartilhe apenas com o funcionário correto."))return;
  try{
    const t=getToken(),r=await api("/equipe/"+id+"/recuperacao",{method:"POST"});
    if(t!==getToken())return;
    prompt("Copie o link privado de recuperação (expira em 30 minutos):",location.origin+"/redefinir-senha.html#"+encodeURIComponent(r.token));
  }catch(e){alert(e.message);}
}
async function carregarConfiguracoes(){
  configCarregada=false;elCom("salvar-config-empresa").disabled=true;
  const t=getToken(),pedido=++logoPedido,empresa=await api("/empresa/configuracoes");
  if(t!==getToken()||pedido!==logoPedido||!pode("EMPRESA_CONFIGURAR"))return;
  const f=elCom("form-config-empresa");
  for(const c of ["nome","telefone","endereco","email_contato","horario_atendimento","instrucoes_retirada","garantia_padrao"])f.elements[c].value=empresa[c]||"";
  elCom("empresa-logo-arquivo").value="";logoEmpresa=empresa.logo_data;atualizarLogoEmpresa();
  elCom("config-assinatura").textContent=(sessaoComercial.plano||"")+" · "+estadosAcesso[sessaoComercial.acesso]+" · Até "+dataCom(sessaoComercial.acesso_ate);
  configCarregada=true;elCom("salvar-config-empresa").disabled=false;
}
function atualizarLogoEmpresa(){
  const img=elCom("empresa-logo-previa"),valida=typeof logoEmpresa==="string"&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logoEmpresa);
  img.classList.toggle("hidden",!valida);
  if(valida)img.src=logoEmpresa;else img.removeAttribute("src");
}
function removerLogoEmpresa(){if(configCarregada){++logoPedido;logoEmpresa=null;elCom("empresa-logo-arquivo").value="";atualizarLogoEmpresa();elCom("salvar-config-empresa").disabled=false;}}
elCom("empresa-logo-arquivo").addEventListener("change",()=>{
  if(!configCarregada)return;
  const file=elCom("empresa-logo-arquivo").files[0];if(!file)return;
  if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>250*1024){alert("Use PNG, JPEG ou WebP de até 250 KB.");elCom("empresa-logo-arquivo").value="";return;}
  const pedido=++logoPedido,r=new FileReader();
  elCom("salvar-config-empresa").disabled=true;
  r.onload=()=>{if(pedido!==logoPedido)return;logoEmpresa=r.result;atualizarLogoEmpresa();elCom("salvar-config-empresa").disabled=false;};
  r.onerror=()=>{if(pedido!==logoPedido)return;elCom("salvar-config-empresa").disabled=false;alert("Não foi possível ler a imagem.");};
  r.readAsDataURL(file);
});
async function exportarEmpresa(){
  if(!confirm("Exportar os dados privados da empresa? Guarde o arquivo com segurança."))return;
  try{
    const t=getToken(),r=await api("/empresa/exportar");
    if(t!==getToken()||!ehProprietario())return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(r,null,2)],{type:"application/json"}));
    const a=document.createElement("a");a.href=url;a.download="workflow-empresa-"+sessaoComercial.empresa_id+"-"+new Date().toISOString().slice(0,10)+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
  }catch(e){alert(e.message);}
}
async function carregarFinanceiro(){
  const t=getToken(),pedido=++versaoComercial;
  const q=new URLSearchParams(new FormData(elCom("filtro-financeiro")));
  for(const [k,v] of [...q])if(!v)q.delete(k);
  const r=await api("/financeiro?"+q);
  if(t!==getToken()||pedido!==versaoComercial||!pode("FINANCEIRO_CONSULTAR"))return;
  financeiroComercial=r;
  const ordens=r.ordens.filter(o=>STATUS_RECEBIMENTO.includes(o.status));
  const recebido=r.pagamentos.filter(p=>!p.estornado_em).reduce((n,p)=>n+Number(p.valor_centavos),0);
  const pendente=ordens.filter(o=>o.pendente_centavos!==null).reduce((n,o)=>n+o.pendente_centavos,0);
  elCom("resumo-financeiro").textContent="Recebido no período: "+dinheiroCom(recebido)+" · A receber (todas as OS aprovadas): "+dinheiroCom(pendente)+(ordens.some(o=>o.pendente_centavos===null)?" · Existem valores antigos inválidos.":"");
  elCom("financeiro-ordens").innerHTML=ordens.map(o=>`<tr><td><strong>#${Number(o.id)} · ${escapeHTML(o.cliente_nome)}</strong><br><small>${escapeHTML(o.item_descricao)} · ${escapeHTML(rotuloStatus(o.status))}${o.arquivada?" · Arquivada":""}</small></td><td>${dinheiroCom(o.total_centavos)}</td><td>${dinheiroCom(o.recebido_centavos)}</td><td>${dinheiroCom(o.pendente_centavos)}</td><td>${dinheiroCom(o.custo_conhecido_centavos)}${o.custos_completos?"":"<br><small>Parcial</small>"}</td><td>${o.custos_completos?dinheiroCom(o.resultado_centavos):"Incompleto"}</td><td><div class="acoes-os">${!o.arquivada&&o.pendente_centavos>0?`<button data-permissao="FINANCEIRO_RECEBER" onclick="receberOS(${Number(o.id)})">Receber</button>`:""}<button data-permissao="FINANCEIRO_AJUSTAR" class="btn-secondary" onclick="custosOS(${Number(o.id)})">Custos</button></div></td></tr>`).join("")||'<tr><td colspan="7">Nenhuma ordem aprovada.</td></tr>';
  elCom("financeiro-pagamentos").innerHTML=r.pagamentos.map(p=>`<tr><td>${dataCom(p.data_pagamento)}</td><td>#${Number(p.os_id)} · ${escapeHTML(p.cliente_nome)}<br><small>${escapeHTML(p.usuario_nome)} · ${escapeHTML(p.observacao||"")}</small></td><td>${dinheiroCom(p.valor_centavos)}</td><td>${escapeHTML(p.forma)}</td><td>${p.estornado_em?"Estornado · "+escapeHTML(p.motivo_estorno):"Registrado"}</td><td>${p.estornado_em?"—":`<div class="acoes-os"><button class="btn-secondary" onclick="imprimirRecibo(${Number(p.id)})">Recibo</button><button data-permissao="FINANCEIRO_AJUSTAR" class="btn-secondary" onclick="estornarPagamento(${Number(p.id)})">Estornar</button></div>`}</td></tr>`).join("")||'<tr><td colspan="6">Nenhum pagamento no período.</td></tr>';
}
function receberOS(id){
  const o=financeiroComercial?.ordens.find(o=>o.id===id);if(!o)return;
  const c=dialogComercial("Recebimento · OS #"+id,`<p>Saldo: <strong>${dinheiroCom(o.pendente_centavos)}</strong></p><form><label>Valor (R$)<input name="valor" type="number" min="0.01" max="${o.pendente_centavos/100}" step="0.01" required></label><label>Forma<select name="forma">${["PIX","DINHEIRO","DEBITO","CREDITO","BOLETO","TRANSFERENCIA","OUTRO"].map(x=>`<option>${x}</option>`).join("")}</select></label><label>Data<input name="data_pagamento" type="date" required></label><label>Observação<input name="observacao" maxlength="500"></label><button>Registrar pagamento</button></form>`);
  const form=c.querySelector("form");form.elements.data_pagamento.value=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  vincularForm(form,async b=>{await api("/financeiro/os/"+id+"/pagamentos",{method:"POST",body:JSON.stringify(b)});elCom("dialog-comercial").close();await carregarFinanceiro();});
}
function custosOS(id){
  const o=financeiroComercial?.ordens.find(o=>o.id===id);if(!o)return;
  const c=dialogComercial("Custos diretos · OS #"+id,`<p>Peças: ${dinheiroCom(o.custo_pecas_centavos)}. ${Number(o.pecas_sem_custo)>0?"Há peças antigas sem custo registrado. O resultado permanecerá incompleto.":""}</p><p class="muted">Informe zero quando não houver custo. Em branco significa desconhecido.</p><form><label>Custo real da mão de obra (R$)<input name="custo_mao_obra" type="number" min="0" step="0.01" value="${o.custo_mao_obra_centavos==null?"":Number(o.custo_mao_obra_centavos)/100}"></label><label>Outros custos diretos (R$)<input name="outros_custos" type="number" min="0" step="0.01" value="${o.outros_custos_centavos==null?"":Number(o.outros_custos_centavos)/100}"></label><button>Salvar custos</button></form>`);
  vincularForm(c.querySelector("form"),async b=>{await api("/financeiro/os/"+id+"/custos",{method:"PATCH",body:JSON.stringify(b)});elCom("dialog-comercial").close();await carregarFinanceiro();});
}
async function estornarPagamento(id){
  const motivo=prompt("Motivo do estorno (registro manual; não devolve dinheiro):");if(!motivo?.trim())return;
  try{await api("/financeiro/pagamentos/"+id+"/estornar",{method:"PATCH",body:JSON.stringify({motivo})});await carregarFinanceiro();}catch(e){alert(e.message);}
}
function compartilharOS(id,whatsapp){
  const os=dadosPainel.ordens.find(o=>o.id===id);if(!os)return;
  const url=location.origin+"/os-cliente/"+encodeURIComponent(os.token_publico);
  if(!whatsapp){if(navigator.clipboard?.writeText)navigator.clipboard.writeText(url).then(()=>alert("Link copiado."),()=>prompt("Copie o link:",url));else prompt("Copie o link:",url);return;}
  const cliente=dadosPainel.clientes.find(c=>c.id===os.cliente_id);
  let numero=String(cliente?.telefone||"").replace(/\D/g,"");
  if([10,11].includes(numero.length))numero="55"+numero;
  if(!/^\d{10,15}$/.test(numero)){alert("Cadastre um telefone com DDD para o cliente.");return;}
  const mensagem="Olá, "+(cliente?.nome||"")+"! Acompanhe sua ordem de serviço #"+id+" da "+sessaoComercial.empresa_nome+": "+url;
  window.open("https://wa.me/"+numero+"?text="+encodeURIComponent(mensagem),"_blank","noopener,noreferrer");
}
async function imprimirComprovante(id,tipo){
  const janela=window.open("","_blank");if(!janela){alert("Permita a abertura de uma nova janela.");return;}
  janela.opener=null;const token=getToken();
  try{
    const [os,empresa]=await Promise.all([api("/os/"+id),api("/empresa/configuracoes")]);
    if(token!==getToken()||sessaoComercial?.acesso!=="ATIVA"){janela.close();return;}
    if(tipo==="entrega"&&os.status!=="ENTREGUE")throw new Error("O termo de entrega exige uma ordem entregue.");
    const cliente=dadosPainel.clientes.find(c=>c.id===os.cliente_id);
    const titulo={entrada:"Comprovante de entrada",orcamento:"Orçamento / ordem de serviço",entrega:"Termo de entrega"}[tipo];
    const e=escapeHTML, campo=(k,v)=>v?`<p><strong>${k}:</strong> ${e(v)}</p>`:"";
    const logo=typeof empresa.logo_data==="string"&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(empresa.logo_data)?`<img src="${e(empresa.logo_data)}" alt="Logo" style="max-width:140px;max-height:80px">`:"";
    const pecas=os.pecas.map(p=>`<tr><td>${e(p.nome)}</td><td>${e(p.quantidade)}</td><td>${formataMoeda(p.preco_unitario)}</td><td>${formataMoeda(p.quantidade*p.preco_unitario)}</td></tr>`).join("");
    janela.document.write(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${e(titulo)} #${id}</title><style>body{font:15px Arial;color:#152b40;max-width:740px;margin:35px auto;padding:20px}h1{font-size:25px}p{white-space:pre-wrap;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse}td,th{padding:9px;border-bottom:1px solid #ccc;text-align:left}.assin{margin-top:70px;display:flex;gap:35px}.assin div{flex:1;border-top:1px solid;padding:10px;text-align:center}@media print{button{display:none}body{margin:0}}</style><body><button id="print">Imprimir / salvar PDF</button><header>${logo}<h2>${e(empresa.nome)}</h2>${campo("Contato",[empresa.telefone,empresa.email_contato].filter(Boolean).join(" · "))}${campo("Endereço",empresa.endereco)}</header><hr><h1>${e(titulo)} #${id}</h1>${campo("Versão",os.versao_orcamento)}${campo("Status atual",rotuloStatus(os.status))}${campo("Criada em",new Date(os.criado_em).toLocaleString("pt-BR"))}${campo("Cliente",cliente?.nome)}${campo("Telefone",cliente?.telefone)}${campo("Item / serviço",os.item_descricao)}${campo("Identificação",os.identificador)}${campo("Defeito informado",os.defeito_relatado)}${campo("Estado de entrada",os.estado_entrada)}${campo("Acessórios",os.acessorios)}${campo("Previsão",os.previsao_entrega?dataCom(os.previsao_entrega):"")}${tipo!=="entrada"?`<h3>Valores</h3><table><thead><tr><th>Peça</th><th>Qtd.</th><th>Unitário</th><th>Subtotal</th></tr></thead><tbody>${pecas}</tbody></table><p>Mão de obra: ${formataMoeda(os.valor_mao_obra)}</p><h3>Total: ${formataMoeda(os.valor_total)}</h3>`:""}${os.compartilhar_laudo&&tipo!=="entrada"?campo("Diagnóstico",os.diagnostico)+campo("Procedimentos",os.procedimentos):""}${campo("Garantia",os.garantia)}${campo("Instruções",empresa.instrucoes_retirada)}<p>Documento de atendimento. Não comprova pagamento nem substitui documento fiscal.</p><div class="assin"><div>Empresa</div><div>Cliente</div></div></body></html>`);
    janela.document.close();janela.document.getElementById("print").addEventListener("click",()=>janela.print());
  }catch(e){janela.close();alert(e.message);}
}
vincularForm(elCom("form-equipe"),async b=>{
  const form=elCom("form-equipe");
  await api("/equipe",{method:"POST",body:JSON.stringify({...b,permissoes:new FormData(form).getAll("permissoes")})});
  form.reset();montarPermissoes(elCom("permissoes-novo-funcionario"),PERMISSOES_PADRAO_UI);await carregarEquipe();await carregarResponsaveis();
});
montarPermissoes(elCom("permissoes-novo-funcionario"),PERMISSOES_PADRAO_UI);
vincularForm(elCom("form-config-empresa"),async b=>{
  if(!configCarregada)throw new Error("Carregue os dados da empresa primeiro.");
  delete b.logo;const t=getToken();await api("/empresa/configuracoes",{method:"PUT",body:JSON.stringify({...b,logo_data:logoEmpresa})});
  if(t!==getToken()||!pode("EMPRESA_CONFIGURAR"))return;elCom("nome-empresa-conectada").textContent=b.nome;sessaoComercial.empresa_nome=b.nome;alert("Configurações salvas.");
});
vincularForm(elCom("filtro-financeiro"),carregarFinanceiro);

async function imprimirRecibo(id){
  const win=window.open("","_blank");if(!win){alert("Permita abrir uma nova janela.");return;}
  win.opener=null;const t=getToken();
  try{
    const [dados,empresa]=await Promise.all([api("/financeiro"),api("/empresa/configuracoes")]);
    if(t!==getToken()||!pode("FINANCEIRO_CONSULTAR")){win.close();return;}
    const p=dados.pagamentos.find(p=>p.id===id);
    if(!p||p.estornado_em)throw new Error("Pagamento indisponível ou estornado.");
    win.document.write(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Recibo #${id}</title><style>body{font:16px Arial;max-width:680px;margin:50px auto;padding:20px;color:#102b43}p{overflow-wrap:anywhere}hr{margin:24px 0}@media print{button{display:none}}</style><body><button id="print">Imprimir / salvar PDF</button><h1>Recibo de pagamento #${id}</h1><h2>${escapeHTML(empresa.nome)}</h2><p>${escapeHTML(empresa.telefone||"")}</p><hr><p>Recebido de <strong>${escapeHTML(p.cliente_nome)}</strong></p><p>Ordem de serviço #${Number(p.os_id)}</p><h2>${dinheiroCom(p.valor_centavos)}</h2><p>Data: ${dataCom(p.data_pagamento)} · Forma: ${escapeHTML(p.forma)}</p><p>Registrado por: ${escapeHTML(p.usuario_nome)}</p><p>Comprovante de pagamento registrado pela empresa. Não substitui documento fiscal.</p><p style="margin-top:65px;border-top:1px solid">Assinatura da empresa</p></body></html>`);
    win.document.close();win.document.getElementById("print").onclick=()=>win.print();
  }catch(e){win.close();alert(e.message);}
}

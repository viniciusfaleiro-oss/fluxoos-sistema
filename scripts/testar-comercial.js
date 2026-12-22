// Teste de regras e rotas com adaptador de banco simulado; não abre conexão ao Supabase.
const assert=require("node:assert/strict");
const jwt=require("jsonwebtoken");
const {criarLegal}=require("../legal");
const documentosConfig=require("../legal/documentos.json");
const {instalarComercial,validarSenha,validarTransicao,centavosLegado,camposFicha,temPermissao,validarPermissoes,PERMISSOES,PERMISSOES_PADRAO}=require("../comercial");
const segredo="teste-local-nao-usar-em-producao-123456";
const assinar=d=>jwt.sign(d,segredo,{algorithm:"HS256",expiresIn:"5m"});
const user={id:7,empresa_id:10,papel:"PROPRIETARIO",ativo:true,versao_sessao:1,nome:"Teste",empresa_nome:"Empresa teste",acesso:"ATIVA",permissoes:[...PERMISSOES_PADRAO]};
const admin={id:4,ativo:true,versao_sessao:1};
const os={id:22,empresa_id:10,status:"APROVADO",arquivada:0,valor_total:100,versao_orcamento:1};
let recebido=2500,insercoes=0,auditorias=0;
let aceitesTeste=[];
let empresaAceitouTeste=false;
const alvo={id:8,empresa_id:10,permissoes:[...PERMISSOES_PADRAO],versao_sessao:1};
const db={
  async get(sql,p=[]){
    if(sql.includes("FROM aceites_legais WHERE"))return {aceitou:aceitesTeste.includes(p[1]),empresa_aceitou:empresaAceitouTeste};
    if(sql.includes("SELECT id,empresa_id,papel,versao_sessao FROM usuarios"))return p[0]===user.empresa_id&&p[1]===user.id?{...user}:undefined;
    if(sql.includes("FROM usuarios u JOIN empresas"))return p[0]===user.id&&p[1]===user.empresa_id?{...user}:undefined;
    if(sql.includes("SELECT id,permissoes FROM usuarios"))return p[0]===alvo.id&&p[1]===alvo.empresa_id?{...alvo}:undefined;
    if(sql.includes("FROM superadmins"))return p[0]===admin.id?admin:undefined;
    if(sql.includes("SELECT * FROM ordens_servico"))return p[0]===os.id&&p[1]===os.empresa_id?os:undefined;
    if(sql.includes(" AS hoje"))return {hoje:"2026-12-22"};
    if(sql.includes("SUM(valor_centavos)"))return {total:recebido};
    throw new Error("Consulta inesperada: "+sql);
  },
  async all(sql,p){assert.equal(p[0],10);return [];},
  async run(sql,p){
    if(sql.includes("INSERT INTO aceites_legais")){assert.equal(p[0],user.empresa_id);assert.equal(p[1],user.id);aceitesTeste.push(user.id);if(p[2]==="PROPRIETARIO")empresaAceitouTeste=true;}
    if(sql.includes("UPDATE usuarios SET permissoes")){assert.equal(p[1],10);assert.equal(p[2],8);alvo.permissoes=p[0];alvo.versao_sessao++;}
    if(sql.includes("INSERT INTO permissoes_historico")){assert.equal(p[0],10);assert.equal(p[1],8);assert.equal(p[2],7);auditorias++;}
    if(sql.includes("INSERT INTO os_pagamentos")){assert.equal(p[0],10);assert.equal(p[1],22);assert.equal(p[2],7);assert.equal(p[3],755);insercoes++;}
    return {lastID:1,changes:1};
  },
  async transacao(fn){return fn(this);}
};
const rotas=new Map();
const app={};
for(const m of ["get","post","put","patch","delete"])app[m]=(p,...h)=>rotas.set(m+" "+p,h);
const next=(_req,_res,n)=>n();
const mod=instalarComercial({app,getDb:()=>db,segredo,loginLimiter:next,registroLimiter:next,notificarEmpresa(){},encerrarStreams(){}});
const token=()=>assinar({tipo:"EMPRESA",id:7,empresa_id:10,versao:1});
const adminToken=assinar({tipo:"SUPERADMIN",id:4,versao:1});
for(const perm of PERMISSOES)app.get("/teste/"+perm,mod.autenticar,mod.permitir(perm),(_req,res)=>res.json({ok:true}));
async function requisicao(rota,t,body={},params={},query={}){
 const r={statusCode:200,body:undefined,status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;},set(){return this;}};
 const h=rotas.get(rota);assert.ok(h,rota);
 const req={headers:{authorization:"Bearer "+t},body,params,query};
 async function passo(i){if(i<h.length){let seguinte;await h[i](req,r,()=>{seguinte=passo(i+1);return seguinte;});if(seguinte)await seguinte;}}
 await passo(0);return r;
}
(async()=>{
 assert.throws(()=>validarSenha("curta"));
 assert.equal(validarSenha("senha123456"),"senha123456");
 assert.equal(centavosLegado(9.99),999);assert.equal(centavosLegado(-1),null);
 assert.equal(camposFicha({compartilhar_laudo:"false"}).compartilhar_laudo,false);
 assert.equal(validarTransicao({status:"APROVADO",arquivada:0},"EM_ANDAMENTO",false),true);
 assert.throws(()=>validarTransicao({status:"ENTREGUE",arquivada:0},"ORCAMENTO",true));
 assert.throws(()=>validarTransicao({status:"APROVADO",arquivada:0},"CANCELADO",false));
 assert.throws(()=>validarTransicao({status:"ORCAMENTO",arquivada:1},"APROVADO",true));
 assert.equal((await requisicao("get /auth/sessao",token())).statusCode,200);
 assert.equal((await requisicao("get /auth/sessao",adminToken)).statusCode,401);
 assert.equal((await requisicao("get /superadmin/empresas",token())).statusCode,401);
 user.acesso="PENDENTE";
 assert.equal((await requisicao("get /auth/sessao",token())).body.acesso,"PENDENTE");
 assert.equal((await requisicao("get /equipe/responsaveis",token())).body.codigo,"ASSINATURA_INATIVA");
 user.acesso="ATIVA";user.papel="FUNCIONARIO";
 assert.equal((await requisicao("get /equipe",token())).statusCode,403);
 assert.equal((await requisicao("get /equipe/responsaveis",token())).statusCode,200);
 assert.equal((await requisicao("get /financeiro",token())).statusCode,403);
 assert.throws(()=>validarPermissoes(["PROPRIETARIO"]));
 assert.throws(()=>validarPermissoes(["SUPERADMIN"]));
 assert.throws(()=>validarPermissoes("FINANCEIRO_CONSULTAR"));
 assert.deepEqual(validarPermissoes([]),[]);
 assert.deepEqual(new Set(validarPermissoes(["OS_EDITAR"])),new Set(["OS_EDITAR","OS_CONSULTAR","CLIENTES_CONSULTAR","EQUIPAMENTOS_CONSULTAR","ESTOQUE_CONSULTAR"]));
 assert.deepEqual(new Set(validarPermissoes(["FINANCEIRO_RECEBER"])),new Set(["FINANCEIRO_RECEBER","FINANCEIRO_CONSULTAR"]));
 assert.equal((await requisicao("put /equipe/:id/permissoes",token(),{permissoes:["FINANCEIRO_RECEBER"]},{id:"8"})).statusCode,403);
 for(const perm of PERMISSOES){
   assert.equal((await requisicao("get /teste/"+perm,token())).statusCode,PERMISSOES_PADRAO.includes(perm)?200:403);
 }
 user.permissoes=validarPermissoes(["ESTOQUE_CADASTRAR"]);
 assert.equal((await requisicao("get /teste/ESTOQUE_CONSULTAR",token())).statusCode,200);
 assert.equal((await requisicao("get /teste/ESTOQUE_CADASTRAR",token())).statusCode,200);
 assert.equal((await requisicao("get /teste/ESTOQUE_MOVIMENTAR",token())).statusCode,403);
 assert.equal((await requisicao("get /teste/OS_CONSULTAR",token())).statusCode,403);
 assert.equal((await requisicao("get /financeiro",token())).statusCode,403);
 user.permissoes=validarPermissoes(["FINANCEIRO_RECEBER"]);
 assert.equal((await requisicao("get /teste/FINANCEIRO_CONSULTAR",token())).statusCode,200);
 assert.equal((await requisicao("get /teste/FINANCEIRO_RECEBER",token())).statusCode,200);
 assert.equal((await requisicao("get /teste/FINANCEIRO_AJUSTAR",token())).statusCode,403);
 assert.equal((await requisicao("patch /financeiro/pagamentos/:id/estornar",token(),{motivo:"Teste"},{id:"1"})).statusCode,403);
 user.permissoes=[];
 assert.equal((await requisicao("get /teste/CLIENTES_CONSULTAR",token())).statusCode,403);
 assert.equal((await requisicao("get /auth/sessao",token())).statusCode,200);
 user.papel="PROPRIETARIO";
 assert.equal(temPermissao(user,"FINANCEIRO_AJUSTAR"),true);
 for(const perm of PERMISSOES)assert.equal((await requisicao("get /teste/"+perm,token())).statusCode,200);
 const conceder=(id,permissoes)=>requisicao("put /equipe/:id/permissoes",token(),{permissoes},{id:String(id)});
 assert.equal((await conceder(8,["SUPERADMIN"])).statusCode,400);
 assert.equal((await conceder(7,["OS_EDITAR"])).statusCode,404);
 assert.equal((await conceder(999,["OS_EDITAR"])).statusCode,404);
 assert.equal((await conceder(8,["ESTOQUE_CADASTRAR"])).statusCode,200);
 assert.deepEqual(new Set(alvo.permissoes),new Set(["ESTOQUE_CONSULTAR","ESTOQUE_CADASTRAR"]));
 assert.equal(alvo.versao_sessao,2);
 assert.equal(auditorias,1);
 assert.equal((await conceder(8,[])).statusCode,200);
 assert.deepEqual(alvo.permissoes,[]);
 assert.equal(auditorias,2);
 const pagar=b=>requisicao("post /financeiro/os/:id/pagamentos",token(),{forma:"PIX",data_pagamento:"2026-12-22",...b},{id:"22"});
 assert.equal((await pagar({valor:"-1"})).statusCode,400);
 assert.equal((await pagar({valor:"7.555"})).statusCode,400);
 assert.equal((await pagar({valor:"75.01"})).statusCode,409);
 assert.equal((await pagar({valor:"7.55",data_pagamento:"2026-12-23"})).statusCode,400);
 assert.equal((await pagar({valor:"7.55"})).statusCode,201);
 assert.equal(insercoes,1);
 assert.equal((await requisicao("post /financeiro/os/:id/pagamentos",token(),{valor:"1",forma:"PIX",data_pagamento:"2026-12-22"},{id:"23"})).statusCode,404);
 user.versao_sessao=2;
 assert.equal((await requisicao("get /auth/sessao",token())).statusCode,401);
 // Instala uma versão fictícia somente no banco simulado, sem publicar a minuta real.
 user.versao_sessao=1;
 const legal=criarLegal({...documentosConfig,publicado:true,pendencias:[],responsavel:"Teste fictício",documento:"Teste",endereco:"Teste",vigencia:"2026-12-22"});
 instalarComercial({app,getDb:()=>db,segredo,loginLimiter:next,registroLimiter:next,notificarEmpresa(){},encerrarStreams(){},legal});
 assert.equal((await requisicao("get /auth/sessao",token())).body.legal.pendente,true);
 assert.equal((await requisicao("get /equipe",token())).body.codigo,"ACEITE_PENDENTE");
 assert.equal((await requisicao("post /auth/registrar",token(),{})).statusCode,400);
 assert.equal((await requisicao("post /auth/documentos/aceitar",adminToken,{})).statusCode,401);
 assert.equal((await requisicao("post /auth/documentos/aceitar",token(),{versao_documentos:"antiga",aceite_termos:true,ciencia_privacidade:true})).statusCode,400);
 assert.equal(aceitesTeste.length,0);
 const aceite={versao_documentos:legal.info.versao,aceite_termos:true,ciencia_privacidade:true,empresa_id:999,usuario_id:999};
 assert.equal((await requisicao("post /auth/documentos/aceitar",token(),aceite)).statusCode,200);
 assert.equal((await requisicao("get /auth/sessao",token())).body.legal.pendente,false);
 assert.equal((await requisicao("get /equipe",token())).statusCode,200);
 user.papel="FUNCIONARIO";aceitesTeste=[];empresaAceitouTeste=false;user.permissoes=[...PERMISSOES_PADRAO];
 assert.equal((await requisicao("post /auth/documentos/aceitar",token(),aceite)).statusCode,200);
 assert.equal((await requisicao("get /equipe/responsaveis",token())).body.codigo,"ACEITE_PENDENTE");
 empresaAceitouTeste=true;
 assert.equal((await requisicao("get /equipe/responsaveis",token())).statusCode,200);
 console.log("Regras comerciais: login, segregação de perfis, permissões configuráveis, assinaturas, transições, pagamentos, aceite versionado e sessão — OK (banco simulado).");
})().catch(e=>{console.error(e);process.exit(1);});

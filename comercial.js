// Controle de acesso, equipe, configuração, histórico, financeiro e Superadmin.
// A cobrança automática pelo Asaas ainda não está integrada.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const {criarEmail,criarRecuperacao,emailConfirmado}=require("./email-workflow");
const { legal: legalPadrao } = require("./legal");

// Hash fictício para igualar o custo de verificação de contas inexistentes.
const HASH_LOGIN_FICTICIO="$2a$12$wk5i1tEUIqQYLYnf59R.MOEeloNgfPZKcTkC07poqy8pGNNhTC3gO";
const MAX_CENTAVOS = 999999999999;
const DATA_HOJE = "(CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date";
const STATUS_ATIVOS = ["ORCAMENTO","APROVADO","EM_ANDAMENTO","PRONTO"];
const STATUS_COM_PAGAMENTO = ["APROVADO","EM_ANDAMENTO","PRONTO","ENTREGUE"];
const FORMAS = ["PIX","DINHEIRO","DEBITO","CREDITO","BOLETO","TRANSFERENCIA","OUTRO"];
const PAPEIS = ["PROPRIETARIO","FUNCIONARIO"];
// Lista fechada. Somente o proprietário pode modificar a concessão de acessos.
const DEPENDENCIAS_PERMISSOES = Object.freeze({
  CLIENTES_CONSULTAR: [],
  CLIENTES_EDITAR: ["CLIENTES_CONSULTAR"],
  EQUIPAMENTOS_CONSULTAR: ["CLIENTES_CONSULTAR"],
  EQUIPAMENTOS_EDITAR: ["EQUIPAMENTOS_CONSULTAR"],
  OS_CONSULTAR: ["CLIENTES_CONSULTAR","EQUIPAMENTOS_CONSULTAR"],
  OS_EDITAR: ["OS_CONSULTAR","ESTOQUE_CONSULTAR"],
  OS_GERENCIAR: ["OS_EDITAR"],
  ESTOQUE_CONSULTAR: [],
  ESTOQUE_CADASTRAR: ["ESTOQUE_CONSULTAR"],
  ESTOQUE_MOVIMENTAR: ["ESTOQUE_CONSULTAR"],
  FINANCEIRO_CONSULTAR: [],
  FINANCEIRO_RECEBER: ["FINANCEIRO_CONSULTAR"],
  FINANCEIRO_AJUSTAR: ["FINANCEIRO_CONSULTAR"],
  EMPRESA_CONFIGURAR: []
});
const PERMISSOES = Object.freeze(Object.keys(DEPENDENCIAS_PERMISSOES));
const PERMISSOES_PADRAO = Object.freeze(["CLIENTES_CONSULTAR","CLIENTES_EDITAR","EQUIPAMENTOS_CONSULTAR","EQUIPAMENTOS_EDITAR","OS_CONSULTAR","OS_EDITAR","ESTOQUE_CONSULTAR"]);
function validarPermissoes(lista) {
  if(!Array.isArray(lista) || lista.length>PERMISSOES.length || lista.some(p=>typeof p!=="string" || !Object.hasOwn(DEPENDENCIAS_PERMISSOES,p))) erro(400,"Selecione permissões válidas de funcionário.");
  const set=new Set();
  function incluir(p){if(set.has(p))return;set.add(p);DEPENDENCIAS_PERMISSOES[p].forEach(incluir);}
  lista.forEach(incluir);
  return PERMISSOES.filter(p=>set.has(p));
}
function temPermissao(u,p) {
  return !!u && Object.hasOwn(DEPENDENCIAS_PERMISSOES,p) && (u.papel==="PROPRIETARIO" || (u.papel==="FUNCIONARIO" && Array.isArray(u.permissoes) && u.permissoes.includes(p)));
}

const ASSINATURA_SQL = `CASE
  WHEN a.status = 'ATIVA' AND a.acesso_ate >= ${DATA_HOJE} THEN 'ATIVA'
  WHEN a.status = 'ATIVA' THEN 'VENCIDA'
  ELSE COALESCE(a.status, 'PENDENTE')
END`;

function erro(status, mensagem) {
  const e = new Error(mensagem);
  e.statusOS = status;
  throw e;
}
function inteiro(v, nome = "ID") {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647 || !["string","number"].includes(typeof v)) erro(400, nome + " inválido.");
  return n;
}
function texto(v, max, nome, obrigatorio = false) {
  if (v == null || v === "") {
    if (obrigatorio) erro(400, nome + " obrigatório.");
    return null;
  }
  if (typeof v !== "string" || v.trim().length > max || (obrigatorio && !v.trim())) erro(400, nome + " inválido.");
  return v.trim() || null;
}
function email(v) {
  const e = texto(v, 254, "E-mail", true).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) erro(400, "E-mail inválido.");
  return e;
}
function validarSenha(v) {
  if (typeof v !== "string" || v.length < 10 || Buffer.byteLength(v,"utf8") > 72) erro(400, "Use uma senha com pelo menos 10 caracteres e até 72 bytes.");
  return v;
}
function dataISO(v, nome = "Data", obrigatorio = false) {
  if (v == null || v === "") {
    if (obrigatorio) erro(400, nome + " obrigatória.");
    return null;
  }
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v.startsWith("0000-")) erro(400, nome + " inválida.");
  const d = new Date(v+"T00:00:00.000Z");
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10)!==v) erro(400,nome+" inválida.");
  return v;
}
function centavos(v, nome, opcional = false) {
  if (v == null || v === "") {
    if (opcional) return null;
    erro(400, nome+" obrigatório.");
  }
  if (!["number","string"].includes(typeof v) || !/^\d{1,10}(\.\d{1,2})?$/.test(String(v))) erro(400,nome+" deve ter até duas casas decimais.");
  const [a,b=""] = String(v).split(".");
  const n = Number(a)*100 + Number(b.padEnd(2,"0"));
  if (!Number.isSafeInteger(n) || n > MAX_CENTAVOS) erro(400,nome+" acima do limite.");
  return n;
}
// Para valores legados em ponto flutuante, a apresentação financeira usa centavos arredondados.
function centavosLegado(v) {
  if (v == null || v === "") return null;
  const n = Math.round(Number(v)*100);
  return Number.isSafeInteger(n) && n >= 0 && n <= MAX_CENTAVOS ? n : null;
}
function logoValida(v) {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || v.length > 350000) erro(400,"A logo deve ter no máximo 250 KB.");
  const m = v.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!m) erro(400,"Envie uma logo PNG, JPEG ou WebP.");
  const b = Buffer.from(m[2],"base64");
  if (b.length > 250*1024 || b.toString("base64") !== m[2]) erro(400,"Arquivo de logo inválido ou maior que 250 KB.");
  const valida = m[1]==="png" ? b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : m[1]==="jpeg" ? b.subarray(0,3).equals(Buffer.from([255,216,255]))
    : b.subarray(0,4).toString()==="RIFF" && b.subarray(8,12).toString()==="WEBP";
  if (!valida) erro(400,"O arquivo não corresponde ao formato informado.");
  return v;
}
function camposFicha(body = {}) {
  return {
    tecnico_id: body.tecnico_id == null || body.tecnico_id === "" ? null : inteiro(body.tecnico_id, "Responsável"),
    estado_entrada: texto(body.estado_entrada, 1000, "Estado de entrada"),
    acessorios: texto(body.acessorios, 1000, "Acessórios"),
    diagnostico: texto(body.diagnostico, 2000, "Diagnóstico"),
    procedimentos: texto(body.procedimentos, 2000, "Procedimentos"),
    observacoes_internas: texto(body.observacoes_internas, 2000, "Observações internas"),
    garantia: texto(body.garantia, 1000, "Garantia"),
    compartilhar_laudo: body.compartilhar_laudo === true
  };
}
async function validarTecnico(tx, empresaId, id) {
  if (!id) return null;
  const u = await tx.get("SELECT id FROM usuarios WHERE empresa_id = ? AND id = ? AND ativo = true FOR SHARE",[empresaId,id]);
  if (!u) erro(400,"Responsável não encontrado entre os usuários ativos.");
  return id;
}
async function auditarOS(tx, {empresaId, osId, usuarioId = null, origem = "EMPRESA", tipo, descricao, versao = null, detalhes = {}}) {
  await tx.run(`INSERT INTO os_historico(empresa_id,os_id,usuario_id,origem,tipo,descricao,versao,detalhes)
    VALUES (?,?,?,?,?,?,?,?::jsonb)`,[empresaId,osId,usuarioId,origem,tipo,descricao,versao,JSON.stringify(detalhes)]);
}
async function aplicarFicha(tx, empresaId, osId, ficha) {
  const tecnico = await validarTecnico(tx, empresaId, ficha.tecnico_id);
  await tx.run(`UPDATE ordens_servico SET tecnico_id=?, estado_entrada=?, acessorios=?, diagnostico=?,
    procedimentos=?, observacoes_internas=?, garantia=?, compartilhar_laudo=?, atualizado_em=CURRENT_TIMESTAMP
    WHERE empresa_id=? AND id=?`,[tecnico,ficha.estado_entrada,ficha.acessorios,ficha.diagnostico,ficha.procedimentos,
    ficha.observacoes_internas,ficha.garantia,ficha.compartilhar_laudo,empresaId,osId]);
}
function transicoesOS(status, proprietario) {
  const mapa = {
    ORCAMENTO: ["APROVADO","NAO_APROVADO","CANCELADO"],
    APROVADO: ["EM_ANDAMENTO","CANCELADO"],
    EM_ANDAMENTO: ["PRONTO","CANCELADO"],
    PRONTO: ["ENTREGUE","EM_ANDAMENTO","CANCELADO"],
    NAO_APROVADO: ["ORCAMENTO"],
    ENTREGUE: [], CANCELADO: []
  };
  return (mapa[status] || []).filter(x => proprietario || !["CANCELADO","ORCAMENTO"].includes(x));
}
async function acessoEmpresa(tx, empresaId, lock = false) {
  const a = await tx.get(`SELECT ${ASSINATURA_SQL} AS acesso, a.status,a.plano,to_char(a.acesso_ate,'YYYY-MM-DD') AS acesso_ate
    FROM assinaturas a WHERE a.empresa_id=? ${lock?"FOR SHARE":""}`,[empresaId]);
  return a || {acesso:"PENDENTE",status:"PENDENTE",plano:"TESTE",acesso_ate:null};
}
function validarTransicao(os, status, proprietario) {
  if (os.arquivada) erro(409,"Restaure a ordem antes de alterar seu status.");
  if (os.status===status) return false;
  if (!transicoesOS(os.status,proprietario).includes(status)) erro(409,"Transição de status não permitida.");
  return true;
}
async function totalRecebido(tx, empresaId, osId) {
  const r = await tx.get(`SELECT COALESCE(SUM(valor_centavos) FILTER (WHERE estornado_em IS NULL),0) AS total
    FROM os_pagamentos WHERE empresa_id=? AND os_id=?`,[empresaId,osId]);
  return Number(r.total);
}

function instalarComercial({app, getDb, segredo, loginLimiter, registroLimiter, notificarEmpresa, encerrarStreams, emailLimiter=loginLimiter, emailServico=criarEmail(), legal=legalPadrao}) {
  const db = () => getDb();
  legal.instalarRotas(app);
  const recuperacao=criarRecuperacao({email:emailServico,db});
  const wrap = fn => async (req,res) => {
    try { await fn(req,res); }
    catch(e) {
      if(e.statusOS) return res.status(e.statusOS).json({erro:e.message});
      if(e.code==="23505") return res.status(409).json({erro:"Este cadastro já existe."});
      console.error("Falha no módulo comercial:",e.code||e.name);
      res.status(500).json({erro:"Não foi possível concluir a operação."});
    }
  };
  const bearer = req => /^Bearer ([^\s]+)$/i.exec(req.headers.authorization||"")?.[1];
  function criarTokenUsuario(u) {
    return jwt.sign({tipo:"EMPRESA",id:u.id,empresa_id:u.empresa_id,versao:u.versao_sessao},segredo,{expiresIn:"7d",algorithm:"HS256"});
  }
  async function sessaoEmpresa(token) {
    let p;
    try { p=jwt.verify(token,segredo,{algorithms:["HS256"]}); } catch { erro(401,"Sessão inválida ou expirada. Entre novamente."); }
    if(p.tipo!=="EMPRESA" || !Number.isInteger(p.id) || !Number.isInteger(p.empresa_id)) erro(401,"Sessão inválida. Entre novamente.");
    const u=await db().get(`SELECT u.id,u.empresa_id,u.nome,u.email,u.papel,u.ativo,u.versao_sessao,u.permissoes,u.email_verificado_em,u.email_verificado_endereco,
       e.nome AS empresa_nome,${ASSINATURA_SQL} AS acesso,a.plano,to_char(a.acesso_ate,'YYYY-MM-DD') AS acesso_ate
       FROM usuarios u JOIN empresas e ON e.id=u.empresa_id LEFT JOIN assinaturas a ON a.empresa_id=e.id
       WHERE u.id=? AND u.empresa_id=?`,[p.id,p.empresa_id]);
    if(!u || !u.ativo || u.versao_sessao!==p.versao || !PAPEIS.includes(u.papel)) erro(401,"Sessão encerrada. Entre novamente.");
    // A sessão consulta o banco em toda operação; permissões não são confiadas ao JWT.
    if(u.papel==="PROPRIETARIO")u.permissoes=[...PERMISSOES];
    else if(!Array.isArray(u.permissoes))u.permissoes=[];
    else u.permissoes=u.permissoes.filter(p=>PERMISSOES.includes(p));
    u.legal = {...legal.info,...await legal.situacao(db(),u)};
    return u;
  }
  function middleware(exigirAcesso) {
    return async (req,res,next) => {
      try {
        const u=await sessaoEmpresa(bearer(req));
        if(exigirAcesso && (u.legal.pendente || u.legal.empresa_pendente)) return res.status(403).json({erro:"Documentos legais pendentes. Entre novamente para verificar.",codigo:"ACEITE_PENDENTE"});
        if(exigirAcesso && u.acesso!=="ATIVA") return res.status(403).json({erro:"A assinatura desta empresa não está ativa.",codigo:"ASSINATURA_INATIVA",acesso:u.acesso});
        req.usuario=u;
        next();
      } catch(e) {
        if(e.statusOS) return res.status(e.statusOS).json({erro:e.message,codigo:"SESSAO_INVALIDA"});
        res.status(503).json({erro:"Não foi possível verificar sua sessão."});
      }
    };
  }
  const autenticar = middleware(true);
  const autenticarConta = middleware(false);
  const proprietario = (req,res,next) => req.usuario?.papel==="PROPRIETARIO" ? next() : res.status(403).json({erro:"Recurso exclusivo do proprietário."});
  const permitir = p => (req,res,next) => temPermissao(req.usuario,p) ? next() : res.status(403).json({erro:"Você não tem permissão para esta operação.",codigo:"PERMISSAO_NEGADA"});
  const permitirAlguma = (...ps) => (req,res,next) => ps.some(p=>temPermissao(req.usuario,p)) ? next() : res.status(403).json({erro:"Você não tem permissão para esta operação.",codigo:"PERMISSAO_NEGADA"});

  app.post("/auth/registrar",registroLimiter,wrap(async(req,res)=>{
    const b=req.body||{};
    legal.validar(b);
    const nome=texto(b.nome_empresa,150,"Nome da empresa",true);
    const tel=texto(b.telefone_empresa,40,"Telefone");
    const usuario=texto(b.nome_usuario,150,"Nome do responsável",true);
    const em=email(b.email);
    const hash=await bcrypt.hash(validarSenha(b.senha),12);
    const u=await db().transacao(async tx=>{
      const emp=await tx.run("INSERT INTO empresas(nome,telefone) VALUES (?,?)",[nome,tel]);
      const id=emp.lastID;
      await tx.run("INSERT INTO assinaturas(empresa_id) VALUES (?) RETURNING empresa_id",[id]);
      const criado=await tx.run("INSERT INTO usuarios(empresa_id,nome,email,senha_hash,papel) VALUES (?,?,?,?,?)",[id,usuario,em,hash,"PROPRIETARIO"]);
      const novo={id:criado.lastID,empresa_id:id,papel:"PROPRIETARIO",versao_sessao:1};
      await legal.registrar(tx,novo);
      return novo;
    });
    res.status(201).json({token:criarTokenUsuario(u),mensagem:"Cadastro realizado. Aguardando liberação da assinatura.",acesso:"PENDENTE"});
  }));
  app.post("/auth/login",loginLimiter,wrap(async(req,res)=>{
    const b=req.body||{};
    const em=typeof b.email==="string"?b.email.toLowerCase().trim():"";
    if(typeof b.senha!=="string" || Buffer.byteLength(b.senha,"utf8")>72 || em.length>254) erro(401,"E-mail ou senha inválidos.");
    const u=await db().get("SELECT id,empresa_id,nome,senha_hash,papel,ativo,versao_sessao FROM usuarios WHERE email=?",[em]);
    const senhaCorreta=await bcrypt.compare(b.senha,u?.senha_hash||HASH_LOGIN_FICTICIO);
    if(!u || !u.ativo || !senhaCorreta) erro(401,"E-mail ou senha inválidos.");
    res.set("Cache-Control","no-store");
    res.json({token:criarTokenUsuario(u),usuario:{id:u.id,nome:u.nome,empresa_id:u.empresa_id,papel:u.papel}});
  }));
  app.get("/auth/sessao",autenticarConta,wrap(async(req,res)=>{
    const {id,empresa_id,nome,email,papel,empresa_nome,acesso,plano,acesso_ate,permissoes,legal:documentos}=req.usuario;
    res.set("Cache-Control","no-store");
    res.json({id,empresa_id,nome,email,papel,empresa_nome,acesso,plano,acesso_ate,permissoes,email_confirmado:emailConfirmado(req.usuario),recuperacao_email_ativa:recuperacao.ativo,legal:documentos});
  }));
  app.get("/auth/recuperacao-disponivel",(_req,res)=>{
    res.set("Cache-Control","no-store");res.json({ativo:recuperacao.ativo});
  });
  app.post("/auth/solicitar-recuperacao",emailLimiter,wrap(async(req,res)=>{
    res.set("Cache-Control","no-store");
    if(!recuperacao.ativo)return res.status(503).json({erro:"Recuperação por e-mail indisponível. Solicite um link ao responsável pelo acesso."});
    const endereco=typeof req.body?.email==="string"?req.body.email.trim():"";
    res.status(202).json({mensagem:recuperacao.solicitar(endereco)});
  }));
  app.post("/auth/solicitar-verificacao-email",autenticarConta,emailLimiter,wrap(async(req,res)=>{
    if(!recuperacao.ativo)erro(503,"Verificação por e-mail indisponível.");
    res.status(202).json({mensagem:recuperacao.solicitarVerificacao(req.usuario)});
  }));
  app.post("/auth/confirmar-email",autenticarConta,emailLimiter,wrap(async(req,res)=>{
    if(!await recuperacao.confirmar(req.usuario,req.body?.token))erro(400,"Link inválido, expirado ou de outra conta.");
    res.json({mensagem:"E-mail confirmado."});
  }));
  app.post("/auth/documentos/aceitar",autenticarConta,wrap(async(req,res)=>{
    if(!legal.info.publicado)erro(409,"Os documentos ainda estão em revisão.");
    legal.validar(req.body);
    await db().transacao(async tx=>{
      const u=await tx.get("SELECT id,empresa_id,papel,versao_sessao FROM usuarios WHERE empresa_id=? AND id=? AND ativo=true FOR SHARE",[req.usuario.empresa_id,req.usuario.id]);
      if(!u || u.versao_sessao!==req.usuario.versao_sessao)erro(401,"Sessão encerrada.");
      await legal.registrar(tx,u);
    });
    res.json({mensagem:"Aceite registrado."});
  }));
  app.post("/auth/alterar-senha",autenticarConta,loginLimiter,wrap(async(req,res)=>{
    const atual=req.body?.senha_atual;
    const nova=validarSenha(req.body?.nova_senha);
    if(typeof atual!=="string" || Buffer.byteLength(atual,"utf8")>72) erro(400,"Senha atual inválida.");
    const hash=await bcrypt.hash(nova,12);
    await db().transacao(async tx=>{
      const u=await tx.get("SELECT senha_hash,versao_sessao FROM usuarios WHERE id=? AND empresa_id=? FOR UPDATE",[req.usuario.id,req.usuario.empresa_id]);
      if(!u || u.versao_sessao!==req.usuario.versao_sessao || !(await bcrypt.compare(atual,u.senha_hash))) erro(400,"Senha atual incorreta ou sessão encerrada.");
      await tx.run("UPDATE usuarios SET senha_hash=?,versao_sessao=versao_sessao+1 WHERE id=? AND empresa_id=?",[hash,req.usuario.id,req.usuario.empresa_id]);
      await tx.run("UPDATE recuperacoes_senha SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[req.usuario.id]);
      await tx.run("UPDATE verificacoes_email SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[req.usuario.id]);
    });
    encerrarStreams(req.usuario.empresa_id,req.usuario.id);
    res.json({mensagem:"Senha alterada. Entre novamente."});
  }));
  async function emitirRecuperacao(tx, usuarioId) {
    const token=crypto.randomBytes(32).toString("hex");
    const hash=crypto.createHash("sha256").update(token).digest("hex");
    await tx.run("UPDATE recuperacoes_senha SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[usuarioId]);
    await tx.run("INSERT INTO recuperacoes_senha(usuario_id,token_hash,expira_em) VALUES (?,?,CURRENT_TIMESTAMP + INTERVAL '30 minutes')",[usuarioId,hash]);
    return token;
  }
  app.post("/auth/redefinir-senha",loginLimiter,wrap(async(req,res)=>{
    const token=req.body?.token;
    if(typeof token!=="string" || !/^[0-9a-f]{64}$/.test(token)) erro(400,"Link de recuperação inválido ou expirado.");
    const nova=validarSenha(req.body?.senha);
    const hash=crypto.createHash("sha256").update(token).digest("hex");
    // Evita executar bcrypt para todo token aleatório; checagem final continua na transação.
    const candidato=await db().get("SELECT id FROM recuperacoes_senha WHERE token_hash=? AND usado_em IS NULL AND expira_em>CURRENT_TIMESTAMP",[hash]);
    if(!candidato)erro(400,"Link de recuperação inválido ou expirado.");
    const senhaHash=await bcrypt.hash(nova,12);
    const usuario=await db().transacao(async tx=>{
      // Bloqueie a conta primeiro, na mesma ordem usada ao emitir/alterar senha.
      const ref=await tx.get("SELECT usuario_id FROM recuperacoes_senha WHERE token_hash=?",[hash]);
      if(!ref) erro(400,"Link de recuperação inválido ou expirado.");
      const u=await tx.get("SELECT id,empresa_id,ativo,email,email_verificado_em,email_verificado_endereco FROM usuarios WHERE id=? FOR UPDATE",[ref.usuario_id]);
      const r=await tx.get(`SELECT id,origem,email_destino FROM recuperacoes_senha
        WHERE token_hash=? AND usuario_id=? AND usado_em IS NULL AND expira_em>CURRENT_TIMESTAMP FOR UPDATE`,[hash,ref.usuario_id]);
      if(!u?.ativo || !r || (r.origem==="EMAIL"&&(!emailConfirmado(u)||r.email_destino!==u.email))) erro(400,"Link de recuperação inválido ou expirado.");
      await tx.run("UPDATE usuarios SET senha_hash=?,versao_sessao=versao_sessao+1 WHERE id=?",[senhaHash,u.id]);
      await tx.run("UPDATE recuperacoes_senha SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[u.id]);
      await tx.run("UPDATE verificacoes_email SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[u.id]);
      return u;
    });
    encerrarStreams(usuario.empresa_id,usuario.id);
    recuperacao.notificarSenha(usuario,hash);
    res.json({mensagem:"Senha redefinida. Entre com sua nova senha."});
  }));

  // Usuários da empresa: o proprietário é a única conta que gerencia a equipe.
  app.get("/equipe/responsaveis",autenticar,permitir("OS_EDITAR"),wrap(async(req,res)=>{
    res.json(await db().all("SELECT id,nome,papel,ativo FROM usuarios WHERE empresa_id=? ORDER BY nome,id",[req.usuario.empresa_id]));
  }));
  app.get("/equipe",autenticar,proprietario,wrap(async(req,res)=>{
    res.json(await db().all("SELECT id,nome,email,papel,ativo,criado_em,permissoes FROM usuarios WHERE empresa_id=? ORDER BY papel DESC,nome",[req.usuario.empresa_id]));
  }));
  app.post("/equipe",autenticar,proprietario,wrap(async(req,res)=>{
    const b=req.body||{};
    const nome=texto(b.nome,150,"Nome",true);const em=email(b.email);
    const hash=await bcrypt.hash(validarSenha(b.senha),12);
    const permissoes=validarPermissoes(b.permissoes===undefined?PERMISSOES_PADRAO:b.permissoes);
    const r=await db().transacao(async tx=>{
      const criado=await tx.run("INSERT INTO usuarios(empresa_id,nome,email,senha_hash,papel,permissoes) VALUES (?,?,?,?,?,?::text[])",[req.usuario.empresa_id,nome,em,hash,"FUNCIONARIO",permissoes]);
      await tx.run("INSERT INTO permissoes_historico(empresa_id,usuario_id,autor_id,anteriores,novas) VALUES (?,?,?,?::text[],?::text[])",[req.usuario.empresa_id,criado.lastID,req.usuario.id,[],permissoes]);
      return criado;
    });
    res.status(201).json({id:r.lastID,permissoes});
  }));
  app.patch("/equipe/:id",autenticar,proprietario,wrap(async(req,res)=>{
    const id=inteiro(req.params.id);const b=req.body||{};
    if(typeof b.ativo!=="boolean") erro(400,"Informe a situação do funcionário.");
    const nome=texto(b.nome,150,"Nome",true);
    await db().transacao(async tx=>{
      const u=await tx.get("SELECT id,ativo FROM usuarios WHERE empresa_id=? AND id=? AND papel='FUNCIONARIO' FOR UPDATE",[req.usuario.empresa_id,id]);
      if(!u)erro(404,"Funcionário não encontrado.");
      await tx.run(`UPDATE usuarios SET nome=?,ativo=?,versao_sessao=versao_sessao+1
        WHERE empresa_id=? AND id=? AND papel='FUNCIONARIO'`,[nome,b.ativo,req.usuario.empresa_id,id]);
      if(u.ativo!==b.ativo){
        await tx.run("UPDATE recuperacoes_senha SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[id]);
        await tx.run("UPDATE verificacoes_email SET usado_em=CURRENT_TIMESTAMP WHERE usuario_id=? AND usado_em IS NULL",[id]);
      }
    });
    encerrarStreams(req.usuario.empresa_id,id);
    res.json({mensagem:"Funcionário atualizado."});
  }));
  app.put("/equipe/:id/permissoes",autenticar,proprietario,wrap(async(req,res)=>{
    const id=inteiro(req.params.id), empresaId=req.usuario.empresa_id;
    const permissoes=validarPermissoes(req.body?.permissoes);
    await db().transacao(async tx=>{
      const u=await tx.get("SELECT id,permissoes FROM usuarios WHERE id=? AND empresa_id=? AND papel='FUNCIONARIO' FOR UPDATE",[id,empresaId]);
      if(!u)erro(404,"Funcionário não encontrado.");
      await tx.run("UPDATE usuarios SET permissoes=?::text[],versao_sessao=versao_sessao+1 WHERE empresa_id=? AND id=? AND papel='FUNCIONARIO'",[permissoes,empresaId,id]);
      await tx.run("INSERT INTO permissoes_historico(empresa_id,usuario_id,autor_id,anteriores,novas) VALUES (?,?,?,?::text[],?::text[])",[empresaId,id,req.usuario.id,u.permissoes,permissoes]);
    });
    encerrarStreams(empresaId,id);
    res.json({mensagem:"Permissões atualizadas. O funcionário deverá entrar novamente.",permissoes});
  }));
  app.get("/equipe/:id/permissoes/historico",autenticar,proprietario,wrap(async(req,res)=>{
    const id=inteiro(req.params.id);
    res.json(await db().all(`SELECT h.id,h.anteriores,h.novas,h.criado_em,u.nome AS autor
      FROM permissoes_historico h JOIN usuarios u ON u.empresa_id=h.empresa_id AND u.id=h.autor_id
      WHERE h.empresa_id=? AND h.usuario_id=? ORDER BY h.id DESC LIMIT 100`,[req.usuario.empresa_id,id]));
  }));
  app.post("/equipe/:id/recuperacao",autenticar,proprietario,wrap(async(req,res)=>{
    const id=inteiro(req.params.id);
    const token=await db().transacao(async tx=>{
      const u=await tx.get("SELECT id FROM usuarios WHERE empresa_id=? AND id=? AND papel='FUNCIONARIO' AND ativo=true FOR UPDATE",[req.usuario.empresa_id,id]);
      if(!u) erro(404,"Funcionário ativo não encontrado.");
      return emitirRecuperacao(tx,id);
    });
    res.set("Cache-Control","no-store");res.json({token,expira_minutos:30});
  }));

  const CAMPOS_EMPRESA = "id,nome,telefone,endereco,email_contato,horario_atendimento,instrucoes_retirada,garantia_padrao,logo_data";
  app.get("/empresa/configuracoes",autenticar,permitirAlguma("EMPRESA_CONFIGURAR","OS_CONSULTAR","FINANCEIRO_CONSULTAR"),wrap(async(req,res)=>{
    res.set("Cache-Control","no-store");
    res.json(await db().get("SELECT "+CAMPOS_EMPRESA+" FROM empresas WHERE id=?",[req.usuario.empresa_id]));
  }));
  app.put("/empresa/configuracoes",autenticar,permitir("EMPRESA_CONFIGURAR"),wrap(async(req,res)=>{
    const b=req.body||{};
    const nome=texto(b.nome,150,"Nome da empresa",true);
    const telefone=texto(b.telefone,40,"Telefone");
    const endereco=texto(b.endereco,300,"Endereço");
    const em=b.email_contato?email(b.email_contato):null;
    const horario=texto(b.horario_atendimento,200,"Horário");
    const retirada=texto(b.instrucoes_retirada,500,"Instruções de retirada");
    const garantia=texto(b.garantia_padrao,1000,"Garantia padrão");
    const logo=logoValida(b.logo_data);
    await db().run(`UPDATE empresas SET nome=?,telefone=?,endereco=?,email_contato=?,horario_atendimento=?,
      instrucoes_retirada=?,garantia_padrao=?,logo_data=? WHERE id=?`,[nome,telefone,endereco,em,horario,retirada,garantia,logo,req.usuario.empresa_id]);
    res.json({mensagem:"Configurações salvas."});
  }));

  // Ficha técnica independente: nunca recalcula orçamento, peças ou link.
  app.patch("/os/:id/ficha",autenticar,permitir("OS_EDITAR"),wrap(async(req,res)=>{
    const id=inteiro(req.params.id), empresaId=req.usuario.empresa_id;
    const ficha=camposFicha(req.body);
    await db().transacao(async tx=>{
      const os=await tx.get("SELECT id,status,arquivada,versao_orcamento,atualizado_em FROM ordens_servico WHERE empresa_id=? AND id=? FOR UPDATE",[empresaId,id]);
      if(!os) erro(404,"Ordem não encontrada.");
      if(os.arquivada || !STATUS_ATIVOS.includes(os.status)) erro(409,"A ficha só pode ser alterada em ordens ativas.");
      if(typeof req.body?.atualizado_original!=="string" || new Date(os.atualizado_em).toISOString()!==req.body.atualizado_original) erro(409,"A ordem foi alterada. Reabra a ficha.");
      await aplicarFicha(tx,empresaId,id,ficha);
      await auditarOS(tx,{empresaId,osId:id,usuarioId:req.usuario.id,tipo:"FICHA",descricao:"Ficha técnica atualizada.",versao:os.versao_orcamento});
    });
    notificarEmpresa(empresaId,{tipo:"OS_ATUALIZADA",osId:id});
    res.json({mensagem:"Ficha técnica atualizada."});
  }));
  app.get("/os/:id/historico",autenticar,permitir("OS_CONSULTAR"),wrap(async(req,res)=>{
    const id=inteiro(req.params.id);
    const lista=await db().all(`SELECT h.id,h.tipo,h.descricao,h.origem,h.versao,h.criado_em,u.nome AS usuario_nome
      FROM os_historico h LEFT JOIN usuarios u ON u.empresa_id=h.empresa_id AND u.id=h.usuario_id
      WHERE h.empresa_id=? AND h.os_id=?
      AND (h.tipo NOT IN ('PAGAMENTO','ESTORNO','CUSTOS') OR ?=true)
      ORDER BY h.id DESC LIMIT 200`,[req.usuario.empresa_id,id,temPermissao(req.usuario,"FINANCEIRO_CONSULTAR")]);
    res.json(lista);
  }));

  // Livro de pagamentos manual. Estorno registra a correção; não movimenta dinheiro.
  const SQL_FINANCEIRO = `SELECT os.id,os.cliente_id,c.nome AS cliente_nome,os.item_descricao,os.status,os.arquivada,
    os.valor_total,os.criado_em,os.custo_mao_obra_centavos,os.outros_custos_centavos,
    COALESCE(p.recebido,0) AS recebido_centavos,
    COALESCE(it.custo,0) AS custo_pecas_centavos, COALESCE(it.incompletas,0) AS pecas_sem_custo,
    COALESCE(p.registros,0) AS pagamentos
    FROM ordens_servico os JOIN clientes c ON c.id=os.cliente_id AND c.empresa_id=os.empresa_id
    LEFT JOIN LATERAL (SELECT SUM(valor_centavos) FILTER(WHERE estornado_em IS NULL) AS recebido,COUNT(*) AS registros
      FROM os_pagamentos WHERE empresa_id=os.empresa_id AND os_id=os.id) p ON true
    LEFT JOIN LATERAL (SELECT SUM(custo_unitario_centavos::numeric*quantidade) AS custo,
      COUNT(*) FILTER(WHERE custo_unitario_centavos IS NULL) AS incompletas FROM os_pecas WHERE os_id=os.id) it ON true`;
  function financeiroOS(os) {
    const total=centavosLegado(os.valor_total), recebido=Number(os.recebido_centavos);
    const mao=os.custo_mao_obra_centavos==null?null:Number(os.custo_mao_obra_centavos);
    const outros=os.outros_custos_centavos==null?null:Number(os.outros_custos_centavos);
    const pecas=Number(os.custo_pecas_centavos);
    const conhecidos=pecas+(mao??0)+(outros??0);
    const completo=mao!==null&&outros!==null&&Number(os.pecas_sem_custo)===0&&Number.isSafeInteger(conhecidos)&&total!==null;
    return {...os,total_centavos:total,recebido_centavos:recebido,pendente_centavos:total===null?null:Math.max(0,total-recebido),
      custo_conhecido_centavos:Number.isSafeInteger(conhecidos)?conhecidos:null,custos_completos:completo,
      resultado_centavos:completo?total-conhecidos:null};
  }
  app.get("/financeiro",autenticar,permitir("FINANCEIRO_CONSULTAR"),wrap(async(req,res)=>{
    const inicio=dataISO(req.query.inicio,"Data inicial"), fim=dataISO(req.query.fim,"Data final");
    if(inicio&&fim&&inicio>fim) erro(400,"Período inválido.");
    const id=req.usuario.empresa_id;
    const resultado=await db().transacao(async tx=>{
      const ordens=await tx.all(SQL_FINANCEIRO+" WHERE os.empresa_id=? ORDER BY os.id DESC",[id]);
      const pagamentos=await tx.all(`SELECT p.id,p.os_id,p.valor_centavos,p.forma,to_char(p.data_pagamento,'YYYY-MM-DD') AS data_pagamento,
        p.observacao,p.estornado_em,p.motivo_estorno,u.nome AS usuario_nome,c.nome AS cliente_nome
        FROM os_pagamentos p JOIN usuarios u ON u.id=p.usuario_id AND u.empresa_id=p.empresa_id
        JOIN ordens_servico os ON os.id=p.os_id AND os.empresa_id=p.empresa_id
        JOIN clientes c ON c.id=os.cliente_id AND c.empresa_id=os.empresa_id
        WHERE p.empresa_id=? AND (?::date IS NULL OR p.data_pagamento>=?::date)
        AND (?::date IS NULL OR p.data_pagamento<=?::date)
        ORDER BY p.data_pagamento DESC,p.id DESC`,[id,inicio,inicio,fim,fim]);
      return {ordens:ordens.map(financeiroOS),pagamentos};
    });
    res.json(resultado);
  }));
  app.post("/financeiro/os/:id/pagamentos",autenticar,permitir("FINANCEIRO_RECEBER"),wrap(async(req,res)=>{
    const id=inteiro(req.params.id),empresaId=req.usuario.empresa_id,b=req.body||{};
    const valor=centavos(b.valor,"Valor do pagamento");if(valor<=0) erro(400,"Valor deve ser maior que zero.");
    if(!FORMAS.includes(b.forma)) erro(400,"Forma de pagamento inválida.");
    const data=dataISO(b.data_pagamento,"Data do pagamento",true);
    const obs=texto(b.observacao,500,"Observação");
    const r=await db().transacao(async tx=>{
      const os=await tx.get("SELECT * FROM ordens_servico WHERE id=? AND empresa_id=? FOR UPDATE",[id,empresaId]);
      if(!os) erro(404,"Ordem não encontrada.");
      if(os.arquivada || !STATUS_COM_PAGAMENTO.includes(os.status)) erro(409,"Somente ordens aprovadas, em reparo, prontas ou entregues podem receber pagamentos.");
      const hoje=await tx.get(`SELECT to_char(${DATA_HOJE},'YYYY-MM-DD') AS hoje`);
      if(data>hoje.hoje) erro(400,"Não é possível registrar pagamento futuro.");
      const total=centavosLegado(os.valor_total);
      const recebido=await totalRecebido(tx,empresaId,id);
      if(total===null||valor>total-recebido) erro(409,"Valor superior ao saldo a receber.");
      const pag=await tx.run(`INSERT INTO os_pagamentos(empresa_id,os_id,usuario_id,valor_centavos,forma,data_pagamento,observacao)
        VALUES (?,?,?,?,?,?,?)`,[empresaId,id,req.usuario.id,valor,b.forma,data,obs]);
      await auditarOS(tx,{empresaId,osId:id,usuarioId:req.usuario.id,tipo:"PAGAMENTO",descricao:"Pagamento registrado.",versao:os.versao_orcamento,detalhes:{pagamento_id:pag.lastID,valor_centavos:valor}});
      return pag.lastID;
    });
    res.status(201).json({id:r});
  }));
  app.patch("/financeiro/pagamentos/:id/estornar",autenticar,permitir("FINANCEIRO_AJUSTAR"),wrap(async(req,res)=>{
    const id=inteiro(req.params.id),empresaId=req.usuario.empresa_id;
    const motivo=texto(req.body?.motivo,500,"Motivo do estorno",true);
    await db().transacao(async tx=>{
      const ref=await tx.get("SELECT os_id FROM os_pagamentos WHERE empresa_id=? AND id=?",[empresaId,id]);
      if(!ref) erro(404,"Pagamento não encontrado.");
      const os=await tx.get("SELECT id,versao_orcamento FROM ordens_servico WHERE empresa_id=? AND id=? FOR UPDATE",[empresaId,ref.os_id]);
      const p=await tx.get("SELECT id,estornado_em FROM os_pagamentos WHERE empresa_id=? AND id=? FOR UPDATE",[empresaId,id]);
      if(!os || !p) erro(404,"Pagamento não encontrado.");
      if(p.estornado_em) erro(409,"Pagamento já estornado.");
      await tx.run("UPDATE os_pagamentos SET estornado_em=CURRENT_TIMESTAMP,estornado_por=?,motivo_estorno=? WHERE empresa_id=? AND id=?",[req.usuario.id,motivo,empresaId,id]);
      await auditarOS(tx,{empresaId,osId:os.id,usuarioId:req.usuario.id,tipo:"ESTORNO",descricao:"Estorno registrado.",versao:os.versao_orcamento,detalhes:{pagamento_id:id,motivo}});
    });
    res.json({mensagem:"Estorno registrado. Nenhum dinheiro foi movimentado pelo sistema."});
  }));
  app.patch("/financeiro/os/:id/custos",autenticar,permitir("FINANCEIRO_AJUSTAR"),wrap(async(req,res)=>{
    const id=inteiro(req.params.id),empresaId=req.usuario.empresa_id,b=req.body||{};
    const mao=centavos(b.custo_mao_obra,"Custo da mão de obra",true);
    const outros=centavos(b.outros_custos,"Outros custos",true);
    await db().transacao(async tx=>{
      const os=await tx.get("SELECT id,versao_orcamento FROM ordens_servico WHERE empresa_id=? AND id=? FOR UPDATE",[empresaId,id]);
      if(!os) erro(404,"Ordem não encontrada.");
      await tx.run("UPDATE ordens_servico SET custo_mao_obra_centavos=?,outros_custos_centavos=? WHERE empresa_id=? AND id=?",[mao,outros,empresaId,id]);
      await auditarOS(tx,{empresaId,osId:id,usuarioId:req.usuario.id,tipo:"CUSTOS",descricao:"Custos diretos atualizados.",versao:os.versao_orcamento});
    });
    res.json({mensagem:"Custos atualizados."});
  }));

  // Exportação privada da empresa, sem hashes de senha, tokens públicos ou segredos.
  app.get("/empresa/exportar",autenticar,proprietario,wrap(async(req,res)=>{
    const id=req.usuario.empresa_id;
    const dados=await db().transacao(async tx=>{
      // Snapshot consistente, somente leitura.
      await tx.get("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
      const empresa=await tx.get("SELECT "+CAMPOS_EMPRESA+" FROM empresas WHERE id=?",[id]);
      const clientes=await tx.all("SELECT * FROM clientes WHERE empresa_id=? ORDER BY id",[id]);
      const equipamentos=await tx.all("SELECT * FROM equipamentos WHERE empresa_id=? ORDER BY id",[id]);
      const estoque=await tx.all("SELECT * FROM estoque WHERE empresa_id=? ORDER BY id",[id]);
      const ordens=(await tx.all("SELECT * FROM ordens_servico WHERE empresa_id=? ORDER BY id",[id])).map(({token_publico,...o})=>o);
      const pecas=await tx.all("SELECT p.* FROM os_pecas p JOIN ordens_servico os ON os.id=p.os_id WHERE os.empresa_id=? ORDER BY p.id",[id]);
      const pagamentos=await tx.all("SELECT * FROM os_pagamentos WHERE empresa_id=? ORDER BY id",[id]);
      const historico=await tx.all("SELECT * FROM os_historico WHERE empresa_id=? ORDER BY id",[id]);
      const movimentacoes=await tx.all("SELECT * FROM movimentacoes_estoque WHERE empresa_id=? ORDER BY id",[id]);
      const equipe=await tx.all("SELECT id,nome,email,papel,ativo,permissoes FROM usuarios WHERE empresa_id=? ORDER BY id",[id]);
      const historico_permissoes=await tx.all("SELECT * FROM permissoes_historico WHERE empresa_id=? ORDER BY id",[id]);
      return {empresa,clientes,equipamentos,estoque,ordens,pecas,pagamentos,historico,movimentacoes,equipe,historico_permissoes};
    });
    res.set("Cache-Control","no-store");
    res.json({gerado_em:new Date().toISOString(),...dados});
  }));

  // Identidade e sessão do Superadmin são separadas das sessões das empresas.
  async function autenticarSuperadmin(req,res,next) {
    try {
      let p;try{p=jwt.verify(bearer(req),segredo,{algorithms:["HS256"]});}catch{erro(401,"Sessão administrativa inválida.");}
      if(p.tipo!=="SUPERADMIN" || !Number.isInteger(p.id)) erro(401,"Sessão administrativa inválida.");
      const a=await db().get("SELECT id,nome,email,ativo,versao_sessao FROM superadmins WHERE id=?",[p.id]);
      if(!a?.ativo||a.versao_sessao!==p.versao) erro(401,"Sessão administrativa encerrada.");
      req.admin=a;next();
    }catch(e){if(e.statusOS)return res.status(e.statusOS).json({erro:e.message});res.status(503).json({erro:"Não foi possível verificar a sessão."});}
  }
  app.post("/superadmin/login",loginLimiter,wrap(async(req,res)=>{
    const b=req.body||{};
    const em=typeof b.email==="string"?b.email.toLowerCase().trim():"";
    if(typeof b.senha!=="string"||Buffer.byteLength(b.senha,"utf8")>72||em.length>254)erro(401,"E-mail ou senha inválidos.");
    const a=await db().get("SELECT * FROM superadmins WHERE email=?",[em]);
    const senhaCorreta=await bcrypt.compare(b.senha,a?.senha_hash||HASH_LOGIN_FICTICIO);
    if(!a?.ativo||!senhaCorreta)erro(401,"E-mail ou senha inválidos.");
    res.set("Cache-Control","no-store");
    res.json({token:jwt.sign({tipo:"SUPERADMIN",id:a.id,versao:a.versao_sessao},segredo,{expiresIn:"2h",algorithm:"HS256"}),nome:a.nome});
  }));
  app.get("/superadmin/empresas",autenticarSuperadmin,wrap(async(req,res)=>{
    const empresas=await db().all(`SELECT e.id,e.nome,e.telefone,e.criado_em,${ASSINATURA_SQL} AS acesso,
      COALESCE(a.status,'PENDENTE') AS status, a.plano,to_char(a.acesso_ate,'YYYY-MM-DD') AS acesso_ate,
      (SELECT COUNT(*) FROM usuarios u WHERE u.empresa_id=e.id AND u.ativo) AS usuarios,
      (SELECT COUNT(*) FROM ordens_servico os WHERE os.empresa_id=e.id) AS ordens
      FROM empresas e LEFT JOIN assinaturas a ON a.empresa_id=e.id ORDER BY e.id DESC`);
    res.set("Cache-Control","no-store");res.json(empresas);
  }));
  app.get("/superadmin/empresas/:id/proprietarios",autenticarSuperadmin,wrap(async(req,res)=>{
    res.json(await db().all("SELECT id,nome,email,ativo FROM usuarios WHERE empresa_id=? AND papel='PROPRIETARIO' ORDER BY id",[inteiro(req.params.id)]));
  }));
  app.put("/superadmin/empresas/:id/assinatura",autenticarSuperadmin,wrap(async(req,res)=>{
    const id=inteiro(req.params.id),b=req.body||{};
    if(!["PENDENTE","ATIVA","SUSPENSA"].includes(b.status)||!["TESTE","MENSAL","ANUAL"].includes(b.plano))erro(400,"Situação ou plano inválido.");
    const ate=dataISO(b.acesso_ate,"Data de acesso",b.status==="ATIVA");
    await db().transacao(async tx=>{
      const a=await tx.get("SELECT status,plano,to_char(acesso_ate,'YYYY-MM-DD') AS acesso_ate FROM assinaturas WHERE empresa_id=? FOR UPDATE",[id]);
      if(!a)erro(404,"Empresa não encontrada.");
      const hoje=await tx.get(`SELECT to_char(${DATA_HOJE},'YYYY-MM-DD') AS hoje`);
      if(b.status==="ATIVA"&&ate<hoje.hoje)erro(400,"A data de acesso não pode estar vencida.");
      await tx.run("UPDATE assinaturas SET status=?,plano=?,acesso_ate=?,atualizado_em=CURRENT_TIMESTAMP WHERE empresa_id=?",[b.status,b.plano,ate,id]);
      await tx.run("INSERT INTO plataforma_eventos(admin_id,empresa_id,tipo,detalhes) VALUES (?,?,?,?::jsonb)",[req.admin.id,id,"ASSINATURA",JSON.stringify({anterior:a,novo:{status:b.status,plano:b.plano,acesso_ate:ate}})]);
    });
    encerrarStreams(id);
    res.json({mensagem:"Acesso atualizado manualmente."});
  }));
  app.post("/superadmin/empresas/:id/proprietarios/:usuarioId/recuperacao",autenticarSuperadmin,wrap(async(req,res)=>{
    const id=inteiro(req.params.id),uid=inteiro(req.params.usuarioId);
    const token=await db().transacao(async tx=>{
      const u=await tx.get("SELECT id FROM usuarios WHERE empresa_id=? AND id=? AND papel='PROPRIETARIO' AND ativo=true FOR UPDATE",[id,uid]);
      if(!u)erro(404,"Proprietário ativo não encontrado.");
      const t=await emitirRecuperacao(tx,uid);
      await tx.run("INSERT INTO plataforma_eventos(admin_id,empresa_id,tipo,detalhes) VALUES (?,?,?,?::jsonb)",[req.admin.id,id,"RECUPERACAO",JSON.stringify({usuario_id:uid})]);
      return t;
    });
    res.set("Cache-Control","no-store");res.json({token,expira_minutos:30});
  }));
  app.get("/superadmin/eventos",autenticarSuperadmin,wrap(async(req,res)=>{
    res.json(await db().all(`SELECT p.id,p.empresa_id,p.tipo,p.detalhes,p.criado_em,a.nome AS admin_nome
      FROM plataforma_eventos p JOIN superadmins a ON a.id=p.admin_id ORDER BY p.id DESC LIMIT 200`));
  }));

  return {autenticar,autenticarConta,proprietario,permitir,permitirAlguma,sessaoEmpresa};
}

module.exports={instalarComercial,validarSenha,camposFicha,aplicarFicha,auditarOS,centavosLegado,validarTransicao,totalRecebido,acessoEmpresa,STATUS_ATIVOS,MAX_CENTAVOS,temPermissao,validarPermissoes,PERMISSOES,PERMISSOES_PADRAO};

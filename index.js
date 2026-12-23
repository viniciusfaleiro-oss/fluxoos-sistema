const express = require("express");
const { rateLimit } = require("express-rate-limit");
const cors = require("cors");
const path = require("path");
const crypto = require("crypto");
const {criarSaude}=require("./saude-workflow");
const { conectarBanco } = require("./database");
const { instalarComercial, camposFicha, aplicarFicha, auditarOS, centavosLegado, validarTransicao, totalRecebido, acessoEmpresa, temPermissao } = require("./comercial");

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by"); // Evita anunciar o framework.
app.use((req,res,next)=>{
  res.set("X-Content-Type-Options","nosniff");
  res.set("Referrer-Policy","no-referrer");
  res.set("X-Robots-Tag","noindex, nofollow");
  res.set("X-Frame-Options","DENY");
  // Política inicialmente compatível com os scripts inline do painel.
  res.set("Content-Security-Policy","frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
  if(req.path.startsWith("/auth/")||req.path.startsWith("/superadmin/")||req.path.startsWith("/publico/")||req.path.startsWith("/os-cliente/")||req.path.endsWith(".html"))res.set("Cache-Control","no-store");
  next();
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: {
    erro: "Muitas tentativas de login. Tente novamente em 15 minutos."
  }
});

const registroLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    erro: "Limite de cadastros atingido. Tente novamente em uma hora."
  }
});
const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: {erro:"Muitas solicitações de e-mail. Tente novamente mais tarde."}
});
const portalLeituraLimiter = rateLimit({
  windowMs:60*1000,
  limit:180,
  standardHeaders:true,
  legacyHeaders:false,
  message:{erro:"Muitas consultas. Aguarde um pouco."}
});
const portalRespostaLimiter = rateLimit({
  windowMs:15*60*1000,
  limit:30,
  standardHeaders:true,
  legacyHeaders:false,
  message:{erro:"Muitas solicitações. Tente novamente em alguns minutos."}
});
function validarTokenPublico(req,res,next){
  // Compatibilidade com links legados de 12 hex e os atuais de 48 hex.
  if(!/^(?:[0-9a-f]{12}|[0-9a-f]{48})$/.test(req.params.token||""))return res.status(404).json({erro:"Ordem de serviço não encontrada."});
  next();
}
app.use(cors());
app.use(express.json({limit: "400kb"}));
app.use((req,res,next)=>{ if(req.headers.authorization) res.set("Cache-Control","no-store"); next(); });
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.redirect("/painel.html");
});

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || Buffer.byteLength(JWT_SECRET, "utf8") < 32) {
  throw new Error("JWT_SECRET ausente ou inseguro.");
}
let db;
app.get("/healthz",criarSaude(()=>db));

// ==========================================
// EVENTOS EM TEMPO REAL (SSE)
// ==========================================

const clientesSSE = [];
function encerrarStreams(empresaId, usuarioId = null) {
  for (const c of [...clientesSSE]) {
    if (c.empresa_id === empresaId && (usuarioId === null || usuarioId === c.usuario_id)) c.res.end();
  }
}
function notificarEmpresa(empresaId, payload) {
  clientesSSE.filter(c => c.empresa_id === empresaId && !c.res.writableEnded)
    .forEach(c => c.res.write(`data: ${JSON.stringify(payload)}\n\n`));
}
const { autenticar, proprietario, permitir, sessaoEmpresa } = instalarComercial({
  app, getDb: () => db, segredo: JWT_SECRET, loginLimiter, registroLimiter, emailLimiter,
  notificarEmpresa, encerrarStreams
});

app.get("/eventos", async (req, res) => {
  const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || "")?.[1];
  if (typeof token !== "string") return res.status(401).end();
  let u;
  try { u = await sessaoEmpresa(token); } catch { return res.status(401).end(); }
  if (u.legal.pendente || u.legal.empresa_pendente || u.acesso !== "ATIVA" || !temPermissao(u,"OS_CONSULTAR")) return res.status(403).end();
  res.setHeader("Content-Type","text/event-stream");
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("Connection","keep-alive");
  res.flushHeaders();
  res.write(": conectado\n\n");
  const cliente = { empresa_id:u.empresa_id, usuario_id:u.id, res };
  clientesSSE.push(cliente);
  let checando = false;
  const heartbeat = setInterval(async () => {
    if (checando || res.writableEnded) return;
    checando = true;
    try {
      const atual = await sessaoEmpresa(token);
      if (atual.legal.pendente || atual.legal.empresa_pendente || atual.acesso !== "ATIVA" || !temPermissao(atual,"OS_CONSULTAR")) res.end();
      else if (!res.writableEnded) res.write(": ping\n\n");
    } catch { res.end(); }
    finally { checando = false; }
  },15000);
  res.on("close", () => {
    clearInterval(heartbeat);
    const idx=clientesSSE.indexOf(cliente);
    if(idx!==-1) clientesSSE.splice(idx,1);
  });
});

app.get("/auth/empresa", autenticar, async (req, res) => {
  try {
    const empresa = await db.get(
      "SELECT id, nome FROM empresas WHERE id = ?",
      [req.usuario.empresa_id]
    );

    if (!empresa) {
      return res.status(404).json({
        erro: "Empresa não encontrada."
      });
    }

    res.set("Cache-Control", "no-store");
    res.json(empresa);

  } catch (err) {
    res.status(500).json({
      erro: "Não foi possível identificar a empresa."
    });
  }
});

// ==========================================
// 2. CLIENTES
// ==========================================
function validarDadosCliente(body) {
  const { nome, telefone, documento } = body || {};

  if (
    typeof nome !== "string" ||
    !nome.trim() ||
    nome.trim().length > 150
  ) {
    return { erro: "Informe um nome de cliente válido." };
  }

  if (
    telefone != null &&
    (typeof telefone !== "string" || telefone.length > 40)
  ) {
    return { erro: "Telefone inválido." };
  }

  if (
    documento != null &&
    (typeof documento !== "string" || documento.length > 40)
  ) {
    return { erro: "Documento inválido." };
  }

  return {
    dados: {
      nome: nome.trim(),
      telefone: telefone?.trim() || null,
      documento: documento?.trim() || null
    }
  };
}

function responderErroCliente(res, erro) {
  console.error("Erro na operação de cliente:", erro.code || erro.name);

  return res.status(500).json({
    erro: "Não foi possível concluir a operação."
  });
}

app.post("/clientes", autenticar, permitir("CLIENTES_EDITAR"), async (req, res) => {
  try {
    const { dados, erro } = validarDadosCliente(req.body);

    if (erro) {
      return res.status(400).json({ erro });
    }

    const result = await db.run(
      `INSERT INTO clientes
       (empresa_id, nome, telefone, documento)
       VALUES (?, ?, ?, ?)`,
      [
        req.usuario.empresa_id,
        dados.nome,
        dados.telefone,
        dados.documento
      ]
    );

    res.status(201).json({
      id: result.lastID,
      ...dados
    });

  } catch (erro) {
    responderErroCliente(res, erro);
  }
});

app.get("/clientes", autenticar, permitir("CLIENTES_CONSULTAR"), async (req, res) => {
  try {
    const lista = await db.all(
      "SELECT * FROM clientes WHERE empresa_id = ? ORDER BY id DESC",
      [req.usuario.empresa_id]
    );

    res.json(lista);

  } catch (erro) {
    responderErroCliente(res, erro);
  }
});

app.put("/clientes/:id", autenticar, permitir("CLIENTES_EDITAR"), async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      id > 2147483647
    ) {
      return res.status(400).json({
        erro: "ID inválido."
      });
    }

    const { dados, erro } = validarDadosCliente(req.body);

    if (erro) {
      return res.status(400).json({ erro });
    }

    const cliente = await db.get(
      `UPDATE clientes
       SET nome = ?,
           telefone = ?,
           documento = ?
       WHERE id = ? AND empresa_id = ?
       RETURNING id, nome, telefone, documento`,
      [
        dados.nome,
        dados.telefone,
        dados.documento,
        id,
        req.usuario.empresa_id
      ]
    );

    if (!cliente) {
      return res.status(404).json({
        erro: "Cliente não encontrado."
      });
    }

    res.json({
      mensagem: "Cliente atualizado com sucesso.",
      cliente
    });

  } catch (erro) {
    responderErroCliente(res, erro);
  }
});

// ==========================================
// 3. CONTROLE DE ESTOQUE
// ===============================
app.get("/clientes/:id", autenticar, permitir("CLIENTES_CONSULTAR"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;

    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      id > 2147483647
    ) {
      return res.status(400).json({ erro: "ID inválido." });
    }

    const resultado = await db.transacao(async tx => {
      const cliente = await tx.get(
        `SELECT id, nome, telefone, documento
         FROM clientes
         WHERE id = ? AND empresa_id = ?
         FOR SHARE`,
        [id, empresaId]
      );

      if (!cliente) return null;

      const historico_permitido=temPermissao(req.usuario,"OS_CONSULTAR");
      const ordens = historico_permitido ? await tx.all(
        `SELECT id, item_descricao, identificador,
                status, valor_total, criado_em, arquivada
         FROM ordens_servico
         WHERE cliente_id = ? AND empresa_id = ?
         ORDER BY id DESC`,
        [id, empresaId]
      ) : [];

      return { cliente, ordens, historico_permitido };
    });

    if (!resultado) {
      return res.status(404).json({
        erro: "Cliente não encontrado."
      });
    }

    res.json(resultado);

  } catch (erro) {
    responderErroCliente(res, erro);
  }
});

app.delete("/clientes/:id", autenticar, proprietario, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;

    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      id > 2147483647
    ) {
      return res.status(400).json({ erro: "ID inválido." });
    }

    const resultado = await db.transacao(async tx => {
      const cliente = await tx.get(
        `SELECT id FROM clientes
         WHERE id = ? AND empresa_id = ?
         FOR UPDATE`,
        [id, empresaId]
      );

      if (!cliente) {
        return {
          status: 404,
          erro: "Cliente não encontrado."
        };
      }

      const vinculo = await tx.get(
        `SELECT id FROM ordens_servico
         WHERE cliente_id = ?
         LIMIT 1`,
        [id]
      );

      if (vinculo) {
        return {
          status: 409,
          erro: "Este cliente possui ordens de serviço vinculadas e não pode ser excluído."
        };
      }

      await tx.run(
        "DELETE FROM clientes WHERE id = ? AND empresa_id = ?",
        [id, empresaId]
      );

      return { status: 200 };
    });

    if (resultado.erro) {
      return res.status(resultado.status).json({
        erro: resultado.erro
      });
    }

    res.json({
      mensagem: "Cliente excluído com sucesso."
    });

  } catch (erro) {
    if (erro.code === "23503") {
      return res.status(409).json({
        erro: "Este cliente possui registros vinculados."
      });
    }

    responderErroCliente(res, erro);
  }
});

function validarDadosEquipamento(body) {
  const {
    cliente_id,
    tipo,
    marca,
    modelo,
    identificador,
    observacoes
  } = body || {};

  const clienteId = Number(cliente_id);

  if (
    !Number.isInteger(clienteId) ||
    clienteId <= 0 ||
    clienteId > 2147483647
  ) {
    return { erro: "Selecione um cliente válido." };
  }

  if (
    typeof tipo !== "string" ||
    !tipo.trim() ||
    tipo.trim().length > 100
  ) {
    return { erro: "Informe o tipo do equipamento." };
  }

  const campos = [
    [marca, 100],
    [modelo, 100],
    [identificador, 150],
    [observacoes, 1000]
  ];

  for (const [valor, limite] of campos) {
    if (
      valor != null &&
      (typeof valor !== "string" || valor.length > limite)
    ) {
      return { erro: "Informações do equipamento inválidas." };
    }
  }

  return {
    dados: {
      clienteId,
      tipo: tipo.trim(),
      marca: marca?.trim() || null,
      modelo: modelo?.trim() || null,
      identificador: identificador?.trim() || null,
      observacoes: observacoes?.trim() || null
    }
  };
}

function responderErroEquipamento(res, erro) {
  console.error("Erro no equipamento:", erro.code || erro.name);

  return res.status(500).json({
    erro: "Não foi possível concluir a operação."
  });
}

app.post("/equipamentos", autenticar, permitir("EQUIPAMENTOS_EDITAR"), async (req, res) => {
  try {
    const { dados, erro } = validarDadosEquipamento(req.body);

    if (erro) {
      return res.status(400).json({ erro });
    }

    const empresaId = req.usuario.empresa_id;

    const equipamento = await db.get(
      `INSERT INTO equipamentos
       (empresa_id, cliente_id, tipo, marca, modelo,
        identificador, observacoes)
       SELECT ?, c.id, ?, ?, ?, ?, ?
       FROM clientes c
       WHERE c.id = ? AND c.empresa_id = ?
       RETURNING *`,
      [
        empresaId,
        dados.tipo,
        dados.marca,
        dados.modelo,
        dados.identificador,
        dados.observacoes,
        dados.clienteId,
        empresaId
      ]
    );

    if (!equipamento) {
      return res.status(404).json({
        erro: "Cliente não encontrado."
      });
    }

    res.status(201).json(equipamento);

  } catch (erro) {
    responderErroEquipamento(res, erro);
  }
});

app.get("/equipamentos", autenticar, permitir("EQUIPAMENTOS_CONSULTAR"), async (req, res) => {
  try {
    const empresaId = req.usuario.empresa_id;
    const parametros = [empresaId];

    let filtro = "";

    if (req.query.cliente_id) {
      const clienteId = Number(req.query.cliente_id);

      if (
        !Number.isInteger(clienteId) ||
        clienteId <= 0 ||
        clienteId > 2147483647
      ) {
        return res.status(400).json({
          erro: "Cliente inválido."
        });
      }

      filtro = "AND e.cliente_id = ?";
      parametros.push(clienteId);
    }

    const equipamentos = await db.all(
      `SELECT e.*, c.nome AS cliente_nome
       FROM equipamentos e
       JOIN clientes c ON c.id = e.cliente_id
       AND c.empresa_id = e.empresa_id
       WHERE e.empresa_id = ? ${filtro}
       ORDER BY e.id DESC`,
      parametros
    );

    res.json(equipamentos);

  } catch (erro) {
    responderErroEquipamento(res, erro);
  }
});

app.put("/equipamentos/:id", autenticar, permitir("EQUIPAMENTOS_EDITAR"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;

    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
      return res.status(400).json({ erro: "ID inválido." });
    }

    const { dados, erro } = validarDadosEquipamento(req.body);

    if (erro) {
      return res.status(400).json({ erro });
    }

    const equipamento = await db.get(
      `UPDATE equipamentos e
       SET cliente_id = c.id,
           tipo = ?,
           marca = ?,
           modelo = ?,
           identificador = ?,
           observacoes = ?,
           atualizado_em = CURRENT_TIMESTAMP
       FROM clientes c
       WHERE e.id = ?
         AND e.empresa_id = ?
         AND c.id = ?
         AND c.empresa_id = e.empresa_id
       RETURNING e.*`,
      [
        dados.tipo,
        dados.marca,
        dados.modelo,
        dados.identificador,
        dados.observacoes,
        id,
        empresaId,
        dados.clienteId
      ]
    );

    if (!equipamento) {
      return res.status(404).json({
        erro: "Equipamento ou cliente não encontrado."
      });
    }

    res.json({
      mensagem: "Equipamento atualizado.",
      equipamento
    });

  } catch (erro) {
    if (erro.code === "23503") {
      return res.status(409).json({
        erro: "Não é possível alterar o cliente de um equipamento vinculado a uma OS."
      });
    }

    responderErroEquipamento(res, erro);
  }
});

app.get("/equipamentos/:id", autenticar, permitir("EQUIPAMENTOS_CONSULTAR"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;

    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
      return res.status(400).json({ erro: "ID inválido." });
    }

    const resultado = await db.transacao(async tx => {
      const equipamento = await tx.get(
        `SELECT e.*, c.nome AS cliente_nome
         FROM equipamentos e
         JOIN clientes c
           ON c.id = e.cliente_id
           AND c.empresa_id = e.empresa_id
         WHERE e.id = ? AND e.empresa_id = ?
         FOR SHARE OF e`,
        [id, empresaId]
      );

      if (!equipamento) return null;

      const historico_permitido=temPermissao(req.usuario,"OS_CONSULTAR");
      const ordens = historico_permitido ? await tx.all(
        `SELECT id, item_descricao, status,
                valor_total, criado_em, arquivada
         FROM ordens_servico
         WHERE equipamento_id = ? AND empresa_id = ?
         ORDER BY id DESC`,
        [id, empresaId]
      ) : [];

      return { equipamento, ordens, historico_permitido };
    });

    if (!resultado) {
      return res.status(404).json({
        erro: "Equipamento não encontrado."
      });
    }

    res.json(resultado);

  } catch (erro) {
    responderErroEquipamento(res, erro);
  }
});

app.delete("/equipamentos/:id", autenticar, proprietario, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;

    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
      return res.status(400).json({ erro: "ID inválido." });
    }

    const equipamento = await db.get(
      `DELETE FROM equipamentos
       WHERE id = ? AND empresa_id = ?
       RETURNING id`,
      [id, empresaId]
    );

    if (!equipamento) {
      return res.status(404).json({
        erro: "Equipamento não encontrado."
      });
    }

    res.json({
      mensagem: "Equipamento excluído com sucesso."
    });

  } catch (erro) {
    if (erro.code === "23503") {
      return res.status(409).json({
        erro: "Este equipamento possui ordens de serviço vinculadas e não pode ser excluído."
      });
    }

    responderErroEquipamento(res, erro);
  }
});

function numeroEstoque(valor) {
  if (
    !["number", "string"].includes(typeof valor) ||
    String(valor).trim() === ""
  ) return NaN;

  return Number(valor);
}

function validarDadosEstoque(body, cadastro = false) {
  const dados = body || {};
  const { nome, codigo } = dados;

  if (
    typeof nome !== "string" ||
    !nome.trim() ||
    nome.trim().length > 150
  ) {
    return { erro: "Informe um nome válido para a peça." };
  }

  if (
    codigo != null &&
    (typeof codigo !== "string" || codigo.length > 100)
  ) {
    return { erro: "Código inválido." };
  }

  const custo = numeroEstoque(dados.preco_custo ?? 0);
  const venda = numeroEstoque(dados.preco_venda);
  const minimo = numeroEstoque(dados.estoque_minimo ?? 1);
  const saldo = numeroEstoque(dados.quantidade ?? 0);

  if (
    centavosLegado(custo) === null || custo < 0 ||
    centavosLegado(venda) === null || venda < 0 ||
    !Number.isInteger(minimo) || minimo < 0 ||
    minimo > 2147483647
  ) {
    return { erro: "Preços ou estoque mínimo inválidos." };
  }

  if (
    cadastro &&
    (!Number.isInteger(saldo) || saldo < 0 || saldo > 2147483647)
  ) {
    return { erro: "Quantidade inválida." };
  }

  if (!cadastro && Object.hasOwn(dados, "quantidade")) {
    return { erro: "Altere o saldo pela movimentação de estoque." };
  }

  return {
    nome: nome.trim(),
    codigo: codigo?.trim() || null,
    custo: centavosLegado(custo)/100,
    venda: centavosLegado(venda)/100,
    minimo,
    saldo
  };
}

app.post("/estoque", autenticar, permitir("ESTOQUE_CADASTRAR"), async (req, res) => {
  const dados = validarDadosEstoque(req.body, true);

  if (dados.erro) {
    return res.status(400).json({ erro: dados.erro });
  }

  try {
    const result = await db.transacao(async tx => {
      await configurarMovimentoEstoque(tx, "SALDO_INICIAL", {
        usuarioId: req.usuario.id,
        motivo: "Cadastro da peça"
      });

      return tx.run(
        `INSERT INTO estoque
         (empresa_id, nome, codigo, preco_custo,
          preco_venda, quantidade, estoque_minimo)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          req.usuario.empresa_id,
          dados.nome,
          dados.codigo,
          dados.custo,
          dados.venda,
          dados.saldo,
          dados.minimo
        ]
      );
    });

    res.status(201).json({
      id: result.lastID,
      mensagem: "Item adicionado ao estoque."
    });

  } catch (erro) {
    console.error("Erro no cadastro de estoque:", erro.code);
    res.status(500).json({ erro: "Não foi possível cadastrar a peça." });
  }
});

app.put("/estoque/:id", autenticar, permitir("ESTOQUE_CADASTRAR"), async (req, res) => {
  const id = Number(req.params.id);
  const dados = validarDadosEstoque(req.body);

  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    return res.status(400).json({ erro: "ID inválido." });
  }

  if (dados.erro) {
    return res.status(400).json({ erro: dados.erro });
  }

  try {
    const result = await db.run(
      `UPDATE estoque
       SET nome = ?,
           codigo = ?,
           preco_custo = ?,
           preco_venda = ?,
           estoque_minimo = ?
       WHERE id = ? AND empresa_id = ?`,
      [
        dados.nome,
        dados.codigo,
        dados.custo,
        dados.venda,
        dados.minimo,
        id,
        req.usuario.empresa_id
      ]
    );

    if (result.changes !== 1) {
      return res.status(404).json({ erro: "Peça não encontrada." });
    }

    res.json({ mensagem: "Peça atualizada com sucesso." });

  } catch (erro) {
    console.error("Erro na edição de estoque:", erro.code);
    res.status(500).json({ erro: "Não foi possível atualizar a peça." });
  }
});

app.get("/estoque", autenticar, permitir("ESTOQUE_CONSULTAR"), async (req, res) => {
  const itens = await db.all(
    "SELECT * FROM estoque WHERE empresa_id = ? ORDER BY nome ASC",
    [req.usuario.empresa_id]
  );

  const comAlerta = itens.map(({preco_custo, ...item}) => ({
    ...item,
    ...(temPermissao(req.usuario,"ESTOQUE_CADASTRAR") ? {preco_custo} : {}),
    alerta_baixo: item.quantidade <= item.estoque_minimo,
  }));

  res.json(comAlerta);
});



function idEstoqueValido(id) {
  return Number.isInteger(id) && id > 0 && id <= 2147483647;
}

function erroEstoque(status, mensagem) {
  const erro = new Error(mensagem);
  erro.status = status;
  throw erro;
}

function responderErroEstoque(res, erro) {
  if ([400, 404, 409].includes(erro.status)) {
    return res.status(erro.status).json({ erro: erro.message });
  }

  console.error("Erro no estoque:", erro.code);
  res.status(500).json({ erro: "Não foi possível concluir a operação." });
}

app.post("/estoque/:id/movimentacoes", autenticar, permitir("ESTOQUE_MOVIMENTAR"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;
    const { tipo, motivo } = req.body || {};
    const quantidade = numeroEstoque(req.body?.quantidade);

    if (
      !idEstoqueValido(id) ||
      !["ENTRADA", "SAIDA"].includes(tipo) ||
      !Number.isInteger(quantidade) ||
      quantidade <= 0 ||
      quantidade > 2147483647
    ) {
      erroEstoque(400, "Movimentação inválida.");
    }

    if (
      typeof motivo !== "string" ||
      !motivo.trim() ||
      motivo.trim().length > 300
    ) {
      erroEstoque(400, "Informe o motivo da movimentação.");
    }

    const resultado = await db.transacao(async tx => {
      const item = await tx.get(
        `SELECT id, quantidade FROM estoque
         WHERE id = ? AND empresa_id = ?
         FOR UPDATE`,
        [id, empresaId]
      );

      if (!item) erroEstoque(404, "Peça não encontrada.");

      const variacao = tipo === "ENTRADA" ? quantidade : -quantidade;
      const saldo = item.quantidade + variacao;

      if (saldo < 0) {
        erroEstoque(409, "Estoque insuficiente.");
      }

      if (saldo > 2147483647) {
        erroEstoque(400, "Quantidade acima do limite permitido.");
      }

      await configurarMovimentoEstoque(
        tx,
        tipo === "ENTRADA" ? "ENTRADA_MANUAL" : "SAIDA_MANUAL",
        {
          usuarioId: req.usuario.id,
          motivo: motivo.trim()
        }
      );

      await tx.run(
        `UPDATE estoque SET quantidade = ?
         WHERE id = ? AND empresa_id = ?`,
        [saldo, id, empresaId]
      );

      return {
        mensagem: "Movimentação registrada.",
        saldo_anterior: item.quantidade,
        saldo_posterior: saldo
      };
    });

    res.status(201).json(resultado);

  } catch (erro) {
    responderErroEstoque(res, erro);
  }
});

app.get("/estoque/:id/movimentacoes", autenticar, permitir("ESTOQUE_CONSULTAR"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;
    const cursor = req.query.antes_de == null
      ? null
      : Number(req.query.antes_de);

    if (
      !idEstoqueValido(id) ||
      (cursor !== null && !idEstoqueValido(cursor))
    ) {
      erroEstoque(400, "ID inválido.");
    }

    const item = await db.get(
      "SELECT * FROM estoque WHERE id = ? AND empresa_id = ?",
      [id, empresaId]
    );

    if (!item) erroEstoque(404, "Peça não encontrada.");

    const parametros = [empresaId, id];
    const filtro = cursor === null ? "" : "AND m.id < ?";

    if (cursor !== null) parametros.push(cursor);

    const movimentos = await db.all(
      `SELECT m.*, u.nome AS usuario_nome
       FROM movimentacoes_estoque m
       LEFT JOIN usuarios u
         ON u.id = m.usuario_id
         AND u.empresa_id = m.empresa_id
       WHERE m.empresa_id = ?
         AND m.estoque_id = ?
         ${filtro}
       ORDER BY m.id DESC
       LIMIT 101`,
      parametros
    );

    const pagina = movimentos.slice(0, 100);

    res.json({
      item: temPermissao(req.usuario,"ESTOQUE_CADASTRAR") ? item : Object.fromEntries(Object.entries(item).filter(([k])=>k!=="preco_custo")),
      movimentacoes: pagina,
      proximo_cursor: movimentos.length > 100
        ? pagina[99].id
        : null
    });

  } catch (erro) {
    responderErroEstoque(res, erro);
  }
});

app.delete("/estoque/:id", autenticar, proprietario, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const empresaId = req.usuario.empresa_id;

    if (!idEstoqueValido(id)) {
      erroEstoque(400, "ID inválido.");
    }

    await db.transacao(async tx => {
      const item = await tx.get(
        `SELECT id, quantidade FROM estoque
         WHERE id = ? AND empresa_id = ?
         FOR UPDATE`,
        [id, empresaId]
      );

      if (!item) erroEstoque(404, "Peça não encontrada.");

      if (item.quantidade !== 0) {
        erroEstoque(409, "A peça ainda possui saldo em estoque.");
      }

      await tx.run(
        "DELETE FROM estoque WHERE id = ? AND empresa_id = ?",
        [id, empresaId]
      );
    });

    res.json({ mensagem: "Peça excluída com sucesso." });

  } catch (erro) {
    if (erro.code === "23503") {
      return res.status(409).json({
        erro: "A peça possui histórico de movimentações ou ordens de serviço e não pode ser excluída."
      });
    }

    responderErroEstoque(res, erro);
  }
});

// ==========================================
// 4. ORÇAMENTOS E ORDENS DE SERVIÇO (OS)
// ==========================================

const STATUS_OS_VALIDOS = [
  "ORCAMENTO",
  "APROVADO",
  "NAO_APROVADO",
  "EM_ANDAMENTO",
  "PRONTO",
  "ENTREGUE",
  "CANCELADO",
];

const STATUS_COM_BAIXA = [
  "APROVADO",
  "EM_ANDAMENTO",
  "PRONTO",
  "ENTREGUE",
];

function erroOS(status, mensagem) {
  const erro = new Error(mensagem);
  erro.statusOS = status;
  throw erro;
}

// Prazos são datas civis, sem horário nem conversão de fuso no navegador.
const STATUS_PRAZO_EDITAVEL = ["ORCAMENTO", "APROVADO", "EM_ANDAMENTO", "PRONTO"];
const COLUNAS_PRAZO_OS = `
  to_char(os.previsao_entrega, 'YYYY-MM-DD') AS previsao_entrega_iso,
  COALESCE(
    os.previsao_entrega < (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date
    AND os.arquivada = 0
    AND os.status IN ('APROVADO', 'EM_ANDAMENTO', 'PRONTO'),
    false
  ) AS atrasada,
  COALESCE(
    os.previsao_entrega = (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date
    AND os.arquivada = 0
    AND os.status IN ('APROVADO', 'EM_ANDAMENTO', 'PRONTO'),
    false
  ) AS vence_hoje`;

function validarPrevisaoEntrega(valor) {
  if (valor == null || valor === "") return null;
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor) || valor.startsWith("0000-")) {
    erroOS(400, "Previsão de entrega inválida. Informe uma data no formato AAAA-MM-DD.");
  }
  const data = new Date(valor + "T00:00:00.000Z");
  if (!Number.isFinite(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
    erroOS(400, "Previsão de entrega inválida.");
  }
  return valor;
}

function serializarPrazoOS(os, usuario) {
  const { previsao_entrega_iso, custo_mao_obra_centavos, outros_custos_centavos, token_publico, ...registro } = os;
  return { ...registro, previsao_entrega: previsao_entrega_iso ?? null,
    ...(temPermissao(usuario,"FINANCEIRO_CONSULTAR") ? {custo_mao_obra_centavos,outros_custos_centavos} : {}),
    ...(temPermissao(usuario,"OS_EDITAR") ? {token_publico} : {}) };
}

function responderErroOS(res, erro) {
  if (erro.statusOS) {
    return res.status(erro.statusOS).json({
      erro: erro.message,
    });
  }

  console.error("Erro na operação de OS:", erro.code || erro.name);

  return res.status(500).json({
    erro: "Não foi possível concluir a operação.",
  });
}

async function configurarMovimentoEstoque(
  tx, origem, { osId = null, usuarioId = null, motivo = null } = {}
) {
  await tx.get(
    `SELECT
       set_config('workflow.mov_origem', ?, true) AS origem,
       set_config('workflow.mov_os_id', ?, true) AS os_id,
       set_config('workflow.mov_usuario_id', ?, true) AS usuario_id,
       set_config('workflow.mov_motivo', ?, true) AS motivo`,
    [
      origem,
      String(osId ?? ""),
      String(usuarioId ?? ""),
      String(motivo ?? "")
    ]
  );
}

async function ajustarEstoqueOS(
  tx, empresaId, pecas, baixar, osId, usuarioId = null
) {
  await configurarMovimentoEstoque(
    tx,
    baixar ? "BAIXA_OS" : "DEVOLUCAO_OS",
    {
      osId,
      usuarioId,
      motivo: baixar
        ? "Baixa automática de peças da OS"
        : "Devolução automática de peças da OS"
    }
  );

  const lista = [...pecas].sort(
    (a, b) => a.estoque_id - b.estoque_id
  );

  for (const p of lista) {
    if (
      !Number.isInteger(p.quantidade) ||
      p.quantidade <= 0
    ) {
      erroOS(409, "Quantidade de peça inválida.");
    }

    const resultado = baixar
      ? await tx.run(
          `UPDATE estoque
           SET quantidade = quantidade - ?
           WHERE id = ? AND empresa_id = ?
           AND quantidade >= ?`,
          [
            p.quantidade,
            p.estoque_id,
            empresaId,
            p.quantidade,
          ]
        )
      : await tx.run(
          `UPDATE estoque
           SET quantidade = quantidade + ?
           WHERE id = ? AND empresa_id = ?`,
          [p.quantidade, p.estoque_id, empresaId]
        );

    if (resultado.changes !== 1) {
      erroOS(
        409,
        baixar
          ? `Estoque insuficiente ou peça indisponível: ${p.estoque_id}.`
          : "Não foi possível devolver a peça ao estoque."
      );
    }
  }
}


async function validarVinculoEquipamento(tx, empresaId, clienteId, valor) {
  if (valor == null || valor === "") return null;

  const id = Number(valor);

  if (
    !Number.isInteger(id) ||
    id <= 0 ||
    id > 2147483647 ||
    !["number", "string"].includes(typeof valor)
  ) {
    erroOS(400, "Equipamento inválido.");
  }

  const equipamento = await tx.get(
    `SELECT id FROM equipamentos
     WHERE id = ? AND empresa_id = ? AND cliente_id = ?
     FOR KEY SHARE`,
    [id, empresaId, clienteId]
  );

  if (!equipamento) {
    erroOS(404, "Equipamento não encontrado para este cliente.");
  }

  return equipamento.id;
}

app.post("/os", autenticar, permitir("OS_EDITAR"), async (req, res) => {
  try {
    const {
      cliente_id,
      equipamento_id,
      item_descricao,
      identificador,
      defeito_relatado,
      previsao_entrega,
      valor_mao_obra,
      pecas,
      status,
    } = req.body;

    const empresaId = req.usuario.empresa_id;
    const clienteId = Number(cliente_id);
    const maoObra = Number(valor_mao_obra ?? 0);
    const statusInicial = status || "ORCAMENTO";
    const previsaoEntrega = validarPrevisaoEntrega(previsao_entrega);
    const ficha = camposFicha(req.body.ficha || {});

    if (
      !Number.isInteger(clienteId) ||
      clienteId <= 0 ||
      clienteId > 2147483647 ||
      typeof item_descricao !== "string" ||
      !item_descricao.trim()
    ) {
      erroOS(400, "Cliente e descrição são obrigatórios.");
    }

    if (centavosLegado(maoObra) === null || maoObra < 0) {
      erroOS(400, "Valor da mão de obra inválido.");
    }

    if (!["ORCAMENTO","APROVADO","EM_ANDAMENTO"].includes(statusInicial)) {
      erroOS(400, "Status inválido.");
    }

    if (pecas != null && !Array.isArray(pecas)) {
      erroOS(400, "Lista de peças inválida.");
    }

    const resultado = await db.transacao(async (tx) => {
      const cliente = await tx.get(
        "SELECT id FROM clientes WHERE id = ? AND empresa_id = ?",
        [clienteId, empresaId]
      );

      if (!cliente) {
        erroOS(404, "Cliente não encontrado.");
      }

      const equipamentoId = await validarVinculoEquipamento(
        tx, empresaId, clienteId, equipamento_id
      );

      const pecasValidadas = [];
      let totalPecas = 0;

      for (const p of pecas || []) {
        const estoqueId = Number(p?.estoque_id);
        const qtd = Number(p?.quantidade ?? 1);

        if (
          !Number.isInteger(estoqueId) ||
          estoqueId <= 0 ||
          estoqueId > 2147483647 ||
          !Number.isInteger(qtd) ||
          qtd <= 0 ||
          qtd > 2147483647
        ) {
          erroOS(400, "Peça ou quantidade inválida.");
        }

        const item = await tx.get(
          "SELECT * FROM estoque WHERE id = ? AND empresa_id = ?",
          [estoqueId, empresaId]
        );

        if (!item) {
          erroOS(400, "Peça não encontrada no estoque.");
        }

        if (
          !Number.isFinite(item.preco_venda) ||
          item.preco_venda < 0
        ) {
          erroOS(409, "Preço da peça inválido.");
        }

        const preco = centavosLegado(item.preco_venda);
        if (preco === null) erroOS(400,"Preço da peça acima do limite.");
        totalPecas += preco * qtd;

        pecasValidadas.push({
          estoque_id: item.id,
          quantidade: qtd,
          preco_unitario: preco / 100,
          custo_unitario_centavos: centavosLegado(item.preco_custo),
        });
      }

      const totalCentavos = totalPecas + centavosLegado(maoObra);
      const valorTotal = totalCentavos / 100;

      if (!Number.isSafeInteger(totalCentavos) || totalCentavos > 999999999999) {
        erroOS(400, "Valor total inválido.");
      }

      const tokenPublico = crypto.randomBytes(24).toString("hex");

      const osResult = await tx.run(
        `INSERT INTO ordens_servico
         (empresa_id, cliente_id, equipamento_id, item_descricao,
          identificador, defeito_relatado, status,
          valor_mao_obra, valor_total, token_publico, previsao_entrega)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          empresaId,
          clienteId,
          equipamentoId,
          item_descricao.trim(),
          identificador || null,
          defeito_relatado || null,
          statusInicial,
          centavosLegado(maoObra)/100,
          valorTotal,
          tokenPublico,
          previsaoEntrega,
        ]
      );

      const osId = osResult.lastID;
      const empresa = await tx.get("SELECT garantia_padrao FROM empresas WHERE id=?",[empresaId]);
      if (!ficha.garantia) ficha.garantia = empresa?.garantia_padrao || null;
      await aplicarFicha(tx,empresaId,osId,ficha);

      for (const p of pecasValidadas) {
        await tx.run(
          `INSERT INTO os_pecas
           (os_id, estoque_id, quantidade, preco_unitario, custo_unitario_centavos)
           VALUES (?, ?, ?, ?, ?)`,
          [
            osId,
            p.estoque_id,
            p.quantidade,
            p.preco_unitario,
            p.custo_unitario_centavos,
          ]
        );
      }

      if (STATUS_COM_BAIXA.includes(statusInicial)) {
        await ajustarEstoqueOS(
          tx,
          empresaId,
          pecasValidadas,
          true,
          osId,
          req.usuario.id
        );

        await tx.run(
          `UPDATE ordens_servico
           SET estoque_baixado = 1
           WHERE id = ? AND empresa_id = ?`,
          [osId, empresaId]
        );
      }

      await auditarOS(tx,{empresaId,osId,usuarioId:req.usuario.id,tipo:"CRIACAO",
        descricao:statusInicial==="ORCAMENTO"?"Orçamento criado.":"Ordem criada com autorização registrada pela empresa.",
        versao:1,detalhes:{status:statusInicial,valor_total:valorTotal,previsao_entrega:previsaoEntrega,pecas:pecasValidadas.map(({custo_unitario_centavos,...p})=>p)}});
      return {
        id: osId,
        status: statusInicial,
        previsao_entrega: previsaoEntrega,
        valor_total: valorTotal,
        token_publico: tokenPublico,
        link_acompanhamento: `/os-cliente/${tokenPublico}`,
        api_publica: `/publico/os/${tokenPublico}`,
      };
    });

    res.status(201).json(resultado);
  } catch (erro) {
    responderErroOS(res, erro);
  }
});

app.get("/os", autenticar, permitir("OS_CONSULTAR"), async (req, res) => {
  const incluirArquivadas = req.query.arquivadas === "1";
  const filtroArquivada = incluirArquivadas ? "" : "AND os.arquivada = 0";

  const lista = await db.all(
    `SELECT os.*, ${COLUNAS_PRAZO_OS}, c.nome AS cliente_nome, c.telefone AS cliente_telefone, u.nome AS tecnico_nome
     FROM ordens_servico os
     JOIN clientes c ON c.id = os.cliente_id AND c.empresa_id = os.empresa_id
     LEFT JOIN usuarios u ON u.id=os.tecnico_id AND u.empresa_id=os.empresa_id
     WHERE os.empresa_id = ? ${filtroArquivada}
     ORDER BY os.id DESC`,
    [req.usuario.empresa_id]
  );
  res.json(lista.map(os=>serializarPrazoOS(os,req.usuario)));
});

app.get("/os/:id", autenticar, permitir("OS_CONSULTAR"), async (req, res) => {
  try {
    const empresaId = req.usuario.empresa_id;
    const osId = Number(req.params.id);

    if (
      !Number.isInteger(osId) ||
      osId <= 0 ||
      osId > 2147483647
    ) {
      erroOS(400, "ID inválido.");
    }

    const resultado = await db.transacao(async (tx) => {
      const os = await tx.get(
        `SELECT os.*, ${COLUNAS_PRAZO_OS} FROM ordens_servico os
         WHERE os.id = ? AND os.empresa_id = ?
         FOR SHARE`,
        [osId, empresaId]
      );

      if (!os) {
        erroOS(404, "OS não encontrada.");
      }

      const pecas = await tx.all(
        `SELECT op.estoque_id,
                op.quantidade,
                op.preco_unitario,
                e.nome
         FROM os_pecas op
         JOIN estoque e ON e.id = op.estoque_id
         AND e.empresa_id = ?
         WHERE op.os_id = ?
         ORDER BY op.id`,
        [empresaId, osId]
      );

      const responsavel = os.tecnico_id ? await tx.get("SELECT nome FROM usuarios WHERE empresa_id=? AND id=?",[empresaId,os.tecnico_id]) : null;
      return { ...serializarPrazoOS(os,req.usuario), tecnico_nome:responsavel?.nome || null, pecas };
    });

    res.json(resultado);

  } catch (erro) {
    responderErroOS(res, erro);
  }
});

app.put("/os/:id", autenticar, permitir("OS_EDITAR"), async (req, res) => {
  try {
    const empresaId = req.usuario.empresa_id;
    const osId = Number(req.params.id);

    const {
      cliente_id,
      equipamento_id,
      item_descricao,
      identificador,
      defeito_relatado,
      previsao_entrega,
      previsao_original,
      valor_mao_obra,
      pecas,
      token_original
    } = req.body;

    const clienteId = Number(cliente_id);
    const maoObra = Number(valor_mao_obra ?? 0);
    const previsaoSolicitada = previsao_entrega === undefined
      ? undefined : validarPrevisaoEntrega(previsao_entrega);
    const previsaoOriginal = previsao_original === undefined
      ? undefined : validarPrevisaoEntrega(previsao_original);

    if (
      !Number.isInteger(osId) ||
      osId <= 0 ||
      osId > 2147483647 ||
      !Number.isInteger(clienteId) ||
      clienteId <= 0 ||
      clienteId > 2147483647
    ) {
      erroOS(400, "ID inválido.");
    }

    if (
      typeof item_descricao !== "string" ||
      !item_descricao.trim()
    ) {
      erroOS(400, "Descrição obrigatória.");
    }

    if (centavosLegado(maoObra) === null || maoObra < 0) {
      erroOS(400, "Valor da mão de obra inválido.");
    }

    if (!Array.isArray(pecas)) {
      erroOS(400, "Lista de peças inválida.");
    }

    const resultado = await db.transacao(async (tx) => {
      const os = await tx.get(
        `SELECT *, to_char(previsao_entrega, 'YYYY-MM-DD') AS previsao_entrega_iso FROM ordens_servico
         WHERE id = ? AND empresa_id = ?
         FOR UPDATE`,
        [osId, empresaId]
      );

      if (!os) {
        erroOS(404, "Ordem não encontrada.");
      }

      if (
        os.status !== "ORCAMENTO" ||
        os.estoque_baixado !== 0 ||
        os.arquivada === 1
      ) {
        erroOS(409, "Somente orçamentos ativos podem ser editados.");
      }

      if (token_original !== os.token_publico) {
        erroOS(409, "Este orçamento foi alterado. Atualize a página.");
      }

      const previsaoAtual = os.previsao_entrega_iso ?? null;
      if (previsaoOriginal !== undefined && previsaoOriginal !== previsaoAtual) {
        erroOS(409, "A previsão de entrega foi alterada. Reabra o orçamento.");
      }
      const previsaoEntrega = previsaoSolicitada === undefined ? previsaoAtual : previsaoSolicitada;

      const cliente = await tx.get(
        "SELECT id FROM clientes WHERE id = ? AND empresa_id = ?",
        [clienteId, empresaId]
      );

      if (!cliente) {
        erroOS(404, "Cliente não encontrado.");
      }

      const equipamentoSolicitado =
        equipamento_id === undefined && clienteId === Number(os.cliente_id)
          ? os.equipamento_id
          : equipamento_id;

      const equipamentoId = await validarVinculoEquipamento(
        tx, empresaId, clienteId, equipamentoSolicitado
      );

      const pecasValidadas = [];
      let totalPecas = 0;

      for (const p of pecas) {
        const estoqueId = Number(p?.estoque_id);
        const quantidade = Number(p?.quantidade);

        if (
          !Number.isInteger(estoqueId) ||
          estoqueId <= 0 ||
          estoqueId > 2147483647 ||
          !Number.isInteger(quantidade) ||
          quantidade <= 0 ||
          quantidade > 2147483647
        ) {
          erroOS(400, "Peça ou quantidade inválida.");
        }

        const item = await tx.get(
          "SELECT * FROM estoque WHERE id = ? AND empresa_id = ?",
          [estoqueId, empresaId]
        );

        if (!item) {
          erroOS(400, "Peça não encontrada.");
        }

        if (
          !Number.isFinite(item.preco_venda) ||
          item.preco_venda < 0
        ) {
          erroOS(409, "Preço da peça inválido.");
        }

        const preco = centavosLegado(item.preco_venda);
        if (preco === null) erroOS(400,"Preço da peça acima do limite.");
        totalPecas += preco * quantidade;

        pecasValidadas.push({
          estoque_id: estoqueId,
          quantidade,
          preco_unitario: preco / 100,
          custo_unitario_centavos: centavosLegado(item.preco_custo)
        });
      }

      const totalCentavos = totalPecas + centavosLegado(maoObra);
      const valorTotal = totalCentavos/100;

      if (!Number.isSafeInteger(totalCentavos) || totalCentavos > 999999999999) {
        erroOS(400, "Valor total inválido.");
      }

      const novoToken = crypto.randomBytes(24).toString("hex");

      await tx.run(
        "DELETE FROM os_pecas WHERE os_id = ?",
        [osId]
      );

      for (const p of pecasValidadas) {
        await tx.run(
          `INSERT INTO os_pecas
           (os_id, estoque_id, quantidade, preco_unitario, custo_unitario_centavos)
           VALUES (?, ?, ?, ?, ?)`,
          [
            osId,
            p.estoque_id,
            p.quantidade,
            p.preco_unitario,
            p.custo_unitario_centavos
          ]
        );
      }

      await tx.run(
        `UPDATE ordens_servico
         SET cliente_id = ?,
             equipamento_id = ?,
             item_descricao = ?,
             identificador = ?,
             defeito_relatado = ?,
             previsao_entrega = ?,
             valor_mao_obra = ?,
             valor_total = ?,
             token_publico = ?,
             versao_orcamento = versao_orcamento + 1,
             atualizado_em = CURRENT_TIMESTAMP
         WHERE id = ? AND empresa_id = ?`,
        [
          clienteId,
          equipamentoId,
          item_descricao.trim(),
          identificador || null,
          defeito_relatado || null,
          previsaoEntrega,
          centavosLegado(maoObra)/100,
          valorTotal,
          novoToken,
          osId,
          empresaId
        ]
      );

      await auditarOS(tx,{empresaId,osId,usuarioId:req.usuario.id,tipo:"REVISAO",descricao:"Nova versão do orçamento; link anterior substituído.",
        versao:os.versao_orcamento+1,detalhes:{valor_total:valorTotal,previsao_entrega:previsaoEntrega,pecas:pecasValidadas.map(({custo_unitario_centavos,...p})=>p)}});
      return {
        mensagem: "Orçamento atualizado com sucesso.",
        id: osId,
        previsao_entrega: previsaoEntrega,
        valor_total: valorTotal,
        token_publico: novoToken,
        link_acompanhamento: `/os-cliente/${novoToken}`
      };
    });

    notificarEmpresa(empresaId, {
      tipo: "OS_ATUALIZADA",
      osId,
      status: "ORCAMENTO"
    });

    res.json(resultado);

  } catch (erro) {
    responderErroOS(res, erro);
  }
});

app.patch("/os/:id/previsao", autenticar, permitir("OS_EDITAR"), async (req, res) => {
  try {
    const empresaId = req.usuario.empresa_id;
    const osId = Number(req.params.id);
    if (!Number.isInteger(osId) || osId <= 0 || osId > 2147483647) {
      erroOS(400, "ID inválido.");
    }
    const body = req.body || {};
    if (!Object.hasOwn(body, "previsao_entrega") || !Object.hasOwn(body, "previsao_original")) {
      erroOS(400, "Informe a previsão atual e a nova previsão de entrega.");
    }
    const nova = validarPrevisaoEntrega(body.previsao_entrega);
    const original = validarPrevisaoEntrega(body.previsao_original);

    const resultado = await db.transacao(async (tx) => {
      const os = await tx.get(
        `SELECT id, status, arquivada, versao_orcamento, to_char(previsao_entrega, 'YYYY-MM-DD') AS previsao_entrega
         FROM ordens_servico WHERE id = ? AND empresa_id = ? FOR UPDATE`,
        [osId, empresaId]
      );
      if (!os) erroOS(404, "Ordem não encontrada.");
      if (os.arquivada || !STATUS_PRAZO_EDITAVEL.includes(os.status)) {
        erroOS(409, "Somente ordens ativas podem ter o prazo alterado.");
      }
      if ((os.previsao_entrega ?? null) !== original) {
        erroOS(409, "A previsão foi alterada por outra pessoa. Feche e reabra a edição.");
      }
      if (nova !== original) {
        await tx.run(
          `UPDATE ordens_servico
           SET previsao_entrega = ?, atualizado_em = CURRENT_TIMESTAMP
           WHERE id = ? AND empresa_id = ?`,
          [nova, osId, empresaId]
        );
        await auditarOS(tx,{empresaId,osId,usuarioId:req.usuario.id,tipo:"PRAZO",descricao:"Previsão de entrega alterada.",
          versao:os.versao_orcamento,detalhes:{anterior:original,nova,motivo:typeof body.motivo==="string"?body.motivo.trim().slice(0,500):null}});
      }
      return { id: osId, status: os.status, previsao_entrega: nova };
    });

    notificarEmpresa(empresaId, {
      tipo: "OS_ATUALIZADA", osId, status: resultado.status
    });
    res.json(resultado);
  } catch (erro) {
    responderErroOS(res, erro);
  }
});

app.patch("/os/:id/status", autenticar, permitir("OS_EDITAR"), async (req, res) => {
  try {
    const { status } = req.body || {};
    const empresaId = req.usuario.empresa_id;
    const osId = Number(req.params.id);
    if (!STATUS_OS_VALIDOS.includes(status)) erroOS(400,"Status inválido.");
    if (!Number.isInteger(osId)||osId<=0||osId>2147483647) erroOS(400,"ID inválido.");
    const dono=temPermissao(req.usuario,"OS_GERENCIAR");
    await db.transacao(async tx=>{
      const os=await tx.get("SELECT * FROM ordens_servico WHERE id=? AND empresa_id=? FOR UPDATE",[osId,empresaId]);
      if(!os)erroOS(404,"OS não encontrada.");
      if(!dono && status!==os.status && ["CANCELADO","ORCAMENTO"].includes(status))erroOS(403,"Você não tem permissão para cancelar ou reabrir ordens.");
      if(!validarTransicao(os,status,dono))return;
      if(![0,1].includes(os.estoque_baixado))erroOS(409,"Controle de estoque inconsistente.");
      const pecas=await tx.all("SELECT * FROM os_pecas WHERE os_id=? ORDER BY id",[osId]);
      const estoqueAntes=os.estoque_baixado;
      let estoqueBaixado=estoqueAntes;
      let token=os.token_publico,versao=os.versao_orcamento,movimento=null;
      if(status==="CANCELADO" && await totalRecebido(tx,empresaId,osId)>0)
        erroOS(409,"Registre o estorno dos pagamentos antes de cancelar esta ordem.");
      if (status==="APROVADO") {
        if(estoqueBaixado!==0)erroOS(409,"Esta ordem já possui baixa de estoque. Revise o cadastro.");
        await ajustarEstoqueOS(tx,empresaId,pecas,true,osId,req.usuario.id);
        estoqueBaixado=1;movimento="BAIXA_OS";
      } else if (status==="CANCELADO" && os.status==="APROVADO" && estoqueBaixado===1) {
        // Ainda não iniciado: devolução das peças separadas.
        await ajustarEstoqueOS(tx,empresaId,pecas,false,osId,req.usuario.id);
        estoqueBaixado=0;movimento="DEVOLUCAO_OS";
      } else if (status==="CANCELADO" && ["EM_ANDAMENTO","PRONTO"].includes(os.status)) {
        // Após o início do trabalho, não sabemos quais peças podem retornar fisicamente.
        if(req.body?.confirmar_sem_devolucao!==true)erroOS(409,"Confirme o cancelamento sem devolução automática de peças.");
        movimento="SEM_DEVOLUCAO_AUTOMATICA";
      } else if(status==="ORCAMENTO") {
        if(estoqueBaixado!==0)erroOS(409,"Não é possível reabrir ordem com estoque baixado.");
        versao++;token=crypto.randomBytes(24).toString("hex");
      } else if (STATUS_COM_BAIXA.includes(status) && estoqueBaixado!==1) {
        erroOS(409,"A ordem precisa estar aprovada com a baixa de estoque registrada.");
      }
      await tx.run(`UPDATE ordens_servico SET status=?,estoque_baixado=?,token_publico=?,versao_orcamento=?,
        atualizado_em=CURRENT_TIMESTAMP WHERE id=? AND empresa_id=?`,[status,estoqueBaixado,token,versao,osId,empresaId]);
      await auditarOS(tx,{empresaId,osId,usuarioId:req.usuario.id,tipo:status==="APROVADO"?"APROVACAO":status==="NAO_APROVADO"?"RECUSA":"STATUS",
        descricao:status==="APROVADO"?"Aprovação registrada pela empresa.":status==="NAO_APROVADO"?"Recusa registrada pela empresa.":status==="ORCAMENTO"?"Orçamento reaberto com novo link.": "Status alterado pela empresa.",
        versao,detalhes:{anterior:os.status,novo:status,valor_total:os.valor_total,movimento,pecas:pecas.map(({custo_unitario_centavos,...p})=>p)}});
    });
    notificarEmpresa(empresaId,{tipo:status==="APROVADO"?"ORCAMENTO_APROVADO":"OS_ATUALIZADA",osId,status});
    res.json({mensagem:"Status atualizado."});
  } catch(e){responderErroOS(res,e);}
});
app.patch("/os/:id/arquivar", autenticar, permitir("OS_GERENCIAR"), async (req,res) => {
  try {
    const id=Number(req.params.id),empresaId=req.usuario.empresa_id;
    if(!Number.isInteger(id)||id<=0||id>2147483647)erroOS(400,"ID inválido.");
    if(![true,false,0,1].includes(req.body?.arquivada))erroOS(400,"Situação inválida.");
    const arquivada=req.body.arquivada?1:0;
    await db.transacao(async tx=>{
      const os=await tx.get("SELECT id,arquivada,versao_orcamento FROM ordens_servico WHERE empresa_id=? AND id=? FOR UPDATE",[empresaId,id]);
      if(!os)erroOS(404,"OS não encontrada.");
      if(os.arquivada===arquivada)return;
      await tx.run("UPDATE ordens_servico SET arquivada=?,atualizado_em=CURRENT_TIMESTAMP WHERE id=? AND empresa_id=?",[arquivada,id,empresaId]);
      await auditarOS(tx,{empresaId,osId:id,usuarioId:req.usuario.id,tipo:arquivada?"ARQUIVAR":"RESTAURAR",descricao:arquivada?"Ordem arquivada.":"Ordem restaurada.",versao:os.versao_orcamento});
    });
    notificarEmpresa(empresaId,{tipo:"OS_ATUALIZADA",osId:id,arquivada});
    res.json({mensagem:arquivada?"Ordem arquivada.":"Ordem restaurada.",arquivada});
  }catch(e){responderErroOS(res,e);}
});
app.delete("/os/:id",autenticar,proprietario,async(req,res)=>{
  try{
    const id=Number(req.params.id),empresaId=req.usuario.empresa_id;
    if(!Number.isInteger(id)||id<=0||id>2147483647)erroOS(400,"ID inválido.");
    await db.transacao(async tx=>{
      const os=await tx.get("SELECT * FROM ordens_servico WHERE empresa_id=? AND id=? FOR UPDATE",[empresaId,id]);
      if(!os)erroOS(404,"OS não encontrada.");
      if(os.status!=="ORCAMENTO"||os.estoque_baixado!==0)erroOS(409,"Somente orçamentos sem aprovação e sem baixa de peças podem ser excluídos. Arquive a ordem.");
      const vinculo=await tx.get(`SELECT id FROM os_historico WHERE empresa_id=? AND os_id=? AND tipo IN ('APROVACAO','RECUSA','PAGAMENTO','ESTORNO','STATUS','REGISTRO_EXISTENTE')
        LIMIT 1`,[empresaId,id]);
      const pagamento=await tx.get("SELECT id FROM os_pagamentos WHERE empresa_id=? AND os_id=? LIMIT 1",[empresaId,id]);
      const estoque=await tx.get("SELECT id FROM movimentacoes_estoque WHERE empresa_id=? AND os_id=? LIMIT 1",[empresaId,id]);
      if(vinculo||pagamento||estoque)erroOS(409,"Esta ordem tem histórico operacional. Utilize Arquivar.");
      await auditarOS(tx,{empresaId,osId:id,usuarioId:req.usuario.id,tipo:"EXCLUSAO",descricao:"Orçamento sem aprovação excluído.",versao:os.versao_orcamento,detalhes:{valor_total:os.valor_total}});
      await tx.run("DELETE FROM ordens_servico WHERE id=? AND empresa_id=?",[id,empresaId]);
    });
    notificarEmpresa(empresaId,{tipo:"OS_ATUALIZADA",osId:id,excluida:true});
    res.json({mensagem:"Orçamento excluído."});
  }catch(e){responderErroOS(res,e);}
});

// ==========================================
// 5. PORTAL PÚBLICO DO CLIENTE (API + TELA)
// ==========================================

app.get("/publico/os/:token", portalLeituraLimiter, validarTokenPublico, async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  res.set("X-Robots-Tag", "noindex, nofollow");

  try {
    const resultado = await db.transacao(async (tx) => {
      const os = await tx.get(
        `SELECT os.id, os.empresa_id, os.item_descricao, os.identificador,
                os.defeito_relatado, os.status, os.arquivada,
                os.valor_mao_obra, os.valor_total, os.criado_em, os.atualizado_em,
                to_char(os.previsao_entrega, 'YYYY-MM-DD') AS previsao_entrega,
                c.nome AS cliente_nome, e.nome AS empresa_nome, e.telefone AS empresa_telefone,
                e.endereco AS empresa_endereco,e.horario_atendimento,e.instrucoes_retirada,
                (e.logo_data IS NOT NULL) AS tem_logo,os.versao_orcamento,os.garantia,
                CASE WHEN os.compartilhar_laudo THEN os.diagnostico ELSE NULL END AS diagnostico,
                CASE WHEN os.compartilhar_laudo THEN os.procedimentos ELSE NULL END AS procedimentos
         FROM ordens_servico os
         JOIN clientes c ON c.id = os.cliente_id AND c.empresa_id = os.empresa_id
         JOIN empresas e ON e.id = os.empresa_id
         WHERE os.token_publico = ?
         FOR SHARE OF os`,
        [req.params.token]
      );

      if (!os) erroOS(404, "Ordem de serviço não encontrada.");

      const pecas = await tx.all(
        `SELECT op.quantidade, op.preco_unitario, est.nome
         FROM os_pecas op
         JOIN estoque est ON est.id = op.estoque_id AND est.empresa_id = ?
         WHERE op.os_id = ?
         ORDER BY op.id`,
        [os.empresa_id, os.id]
      );

      const acesso=await acessoEmpresa(tx,os.empresa_id);
      const { empresa_id, arquivada, ...dados } = os;
      return {
        ...dados,
        pecas,
        permite_resposta: !arquivada && os.status === "ORCAMENTO" && acesso.acesso==="ATIVA",
        motivo_resposta: arquivada?"ARQUIVADA":acesso.acesso!=="ATIVA"?"INDISPONIVEL":null
      };
    });
    res.json(resultado);

  } catch (erro) {
    responderErroOS(res, erro);
  }
});
app.get("/publico/os/:token/logo",portalLeituraLimiter,validarTokenPublico,async(req,res)=>{
  try{
    const r=await db.get(`SELECT e.logo_data FROM ordens_servico os JOIN empresas e ON e.id=os.empresa_id WHERE os.token_publico=?`,[req.params.token]);
    const m=r?.logo_data?.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if(!m)return res.status(404).end();
    res.set("Cache-Control","no-store");
    res.set("X-Content-Type-Options","nosniff");
    res.type("image/"+m[1]).send(Buffer.from(m[2],"base64"));
  }catch{res.status(500).end();}
});

async function responderOrcamentoPublico(token, status) {
  return db.transacao(async (tx) => {
    const os = await tx.get(
      `SELECT * FROM ordens_servico
       WHERE token_publico = ?
       FOR UPDATE`,
      [token]
    );

    if (!os) {
      erroOS(404, "Orçamento não encontrado.");
    }

    if (os.arquivada) {
      erroOS(409, "Este orçamento está arquivado e não recebe mais respostas.");
    }
    const acesso=await acessoEmpresa(tx,os.empresa_id,true);
    if(acesso.acesso!=="ATIVA")erroOS(409,"A empresa não está recebendo respostas pelo portal neste momento.");

    if (os.status !== "ORCAMENTO") {
      erroOS(400, "Este orçamento já recebeu resposta ou foi finalizado.");
    }

    if (os.estoque_baixado !== 0) {
      erroOS(409, "Controle de estoque inconsistente.");
    }

    const pecas = await tx.all(
      "SELECT * FROM os_pecas WHERE os_id = ?",
      [os.id]
    );

    let estoqueBaixado = os.estoque_baixado;

    if (status === "APROVADO" && estoqueBaixado === 0) {
      await ajustarEstoqueOS(tx, os.empresa_id, pecas, true, os.id);
      estoqueBaixado = 1;
    }

    if (status === "NAO_APROVADO" && estoqueBaixado === 1) {
      erroOS(409,"A ordem já possui baixa registrada. Consulte a empresa.");
    }

    await tx.run(
      `UPDATE ordens_servico
       SET status = ?,
           estoque_baixado = ?,
           atualizado_em = CURRENT_TIMESTAMP
       WHERE id = ? AND empresa_id = ?`,
      [status, estoqueBaixado, os.id, os.empresa_id]
    );

    await auditarOS(tx,{empresaId:os.empresa_id,osId:os.id,origem:"CLIENTE",
      tipo:status==="APROVADO"?"APROVACAO":"RECUSA",descricao:status==="APROVADO"?"Orçamento aprovado pelo link do cliente.":"Orçamento não aprovado pelo link do cliente.",
      versao:os.versao_orcamento,detalhes:{status,valor_total:os.valor_total,pecas:pecas.map(({custo_unitario_centavos,...p})=>p)}});
    return os;
  });
}

app.post("/publico/os/:token/aprovar", portalRespostaLimiter, validarTokenPublico, async (req, res) => {
  try {
    const os = await responderOrcamentoPublico(
      req.params.token,
      "APROVADO"
    );

    notificarEmpresa(os.empresa_id, {
      tipo: "ORCAMENTO_APROVADO",
      osId: os.id,
      status: "APROVADO",
    });

    res.json({
      mensagem: "Orçamento aprovado! A empresa já foi notificada para iniciar o serviço.",
    });

  } catch (erro) {
    responderErroOS(res, erro);
  }
});

app.post("/publico/os/:token/rejeitar", portalRespostaLimiter, validarTokenPublico, async (req, res) => {
  try {
    const os = await responderOrcamentoPublico(
      req.params.token,
      "NAO_APROVADO"
    );

    notificarEmpresa(os.empresa_id, {
      tipo: "OS_ATUALIZADA",
      osId: os.id,
      status: "NAO_APROVADO",
    });

    res.json({
      mensagem: "Resposta registrada como Não Aprovado. A empresa foi notificada.",
    });

  } catch (erro) {
    responderErroOS(res, erro);
  }
});
app.get("/os-cliente/:token", portalLeituraLimiter, validarTokenPublico, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  res.set("X-Robots-Tag", "noindex, nofollow");
  res.sendFile(path.join(__dirname, "views", "os-cliente.html"));
});

conectarBanco().then((conexao) => {
  db = conexao;
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`API FluxoOS rodando em http://localhost:${PORT}`);
  });
});
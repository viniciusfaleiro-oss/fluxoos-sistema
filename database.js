const sqlite3 = require("sqlite3").verbose();
const { open } = require("sqlite");

async function conectarBanco() {
  const db = await open({
    filename: "./fluxoos.db",
    driver: sqlite3.Database,
  });

  await db.exec("PRAGMA foreign_keys = ON;");

  await db.exec(`
    CREATE TABLE IF NOT EXISTS empresas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      telefone TEXT,
      criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER NOT NULL,
      nome TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      senha_hash TEXT NOT NULL,
      FOREIGN KEY (empresa_id) REFERENCES empresas(id)
    );

    CREATE TABLE IF NOT EXISTS clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER NOT NULL,
      nome TEXT NOT NULL,
      telefone TEXT,
      documento TEXT,
      FOREIGN KEY (empresa_id) REFERENCES empresas(id)
    );

    CREATE TABLE IF NOT EXISTS estoque (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER NOT NULL,
      nome TEXT NOT NULL,
      codigo TEXT,
      preco_custo REAL DEFAULT 0,
      preco_venda REAL NOT NULL,
      quantidade INTEGER NOT NULL DEFAULT 0,
      estoque_minimo INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (empresa_id) REFERENCES empresas(id)
    );

    -- Status: 'ORCAMENTO', 'APROVADO', 'NAO_APROVADO', 'EM_ANDAMENTO', 'PRONTO', 'ENTREGUE', 'CANCELADO'
    CREATE TABLE IF NOT EXISTS ordens_servico (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER NOT NULL,
      cliente_id INTEGER NOT NULL,
      item_descricao TEXT NOT NULL,
      identificador TEXT,
      defeito_relatado TEXT,
      status TEXT NOT NULL DEFAULT 'ORCAMENTO',
      valor_mao_obra REAL NOT NULL DEFAULT 0,
      valor_total REAL NOT NULL DEFAULT 0,
      token_publico TEXT NOT NULL UNIQUE,
      estoque_baixado INTEGER NOT NULL DEFAULT 0,
      arquivada INTEGER NOT NULL DEFAULT 0,
      criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
      atualizado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (empresa_id) REFERENCES empresas(id),
      FOREIGN KEY (cliente_id) REFERENCES clientes(id)
    );

    CREATE TABLE IF NOT EXISTS os_pecas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      os_id INTEGER NOT NULL,
      estoque_id INTEGER NOT NULL,
      quantidade INTEGER NOT NULL,
      preco_unitario REAL NOT NULL,
      FOREIGN KEY (os_id) REFERENCES ordens_servico(id) ON DELETE CASCADE,
      FOREIGN KEY (estoque_id) REFERENCES estoque(id)
    );
  `);

  const colunas = await db.all("PRAGMA table_info(ordens_servico)");
  if (!colunas.some((c) => c.name === "arquivada")) {
    await db.exec("ALTER TABLE ordens_servico ADD COLUMN arquivada INTEGER NOT NULL DEFAULT 0;");
  }

  return db;
}

module.exports = { conectarBanco };
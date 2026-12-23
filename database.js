
const { Pool } = require("pg");
const fs = require("fs");
const path = require("path");

async function conectarBanco() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL não configurada.");
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
  rejectUnauthorized: true,
  ca: fs.readFileSync(
    path.join(__dirname, "supabase-ca.crt"),
    "utf8"
  ),
},
    max: 5,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
  });

  pool.on("error", (err) => {
    console.error("Erro de conexão PostgreSQL:", err.code);
  });

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    // Impede que dois processos executem a migração estrutural simultaneamente.
    await client.query("SELECT pg_advisory_xact_lock(68191711)");

    await client.query(`
      CREATE SCHEMA IF NOT EXISTS workflow;
      SET LOCAL search_path TO workflow, pg_catalog;

      CREATE TABLE IF NOT EXISTS empresas (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        telefone TEXT,
        criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS usuarios (
        id SERIAL PRIMARY KEY,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id),
        nome TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        senha_hash TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS clientes (
        id SERIAL PRIMARY KEY,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id),
        nome TEXT NOT NULL,
        telefone TEXT,
        documento TEXT
      );

      CREATE TABLE IF NOT EXISTS estoque (
        id SERIAL PRIMARY KEY,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id),
        nome TEXT NOT NULL,
        codigo TEXT,
        preco_custo DOUBLE PRECISION DEFAULT 0,
        preco_venda DOUBLE PRECISION NOT NULL,
        quantidade INTEGER NOT NULL DEFAULT 0,
        estoque_minimo INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS ordens_servico (
        id SERIAL PRIMARY KEY,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id),
        cliente_id INTEGER NOT NULL REFERENCES clientes(id),
        item_descricao TEXT NOT NULL,
        identificador TEXT,
        defeito_relatado TEXT,
        status TEXT NOT NULL DEFAULT 'ORCAMENTO',
        valor_mao_obra DOUBLE PRECISION NOT NULL DEFAULT 0,
        valor_total DOUBLE PRECISION NOT NULL DEFAULT 0,
        token_publico TEXT NOT NULL UNIQUE,
        estoque_baixado INTEGER NOT NULL DEFAULT 0,
        arquivada INTEGER NOT NULL DEFAULT 0,
        previsao_entrega DATE,
        criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS os_pecas (
        id SERIAL PRIMARY KEY,
        os_id INTEGER NOT NULL REFERENCES ordens_servico(id)
          ON DELETE CASCADE,
        estoque_id INTEGER NOT NULL REFERENCES estoque(id),
        quantidade INTEGER NOT NULL,
        preco_unitario DOUBLE PRECISION NOT NULL
      );

      ALTER TABLE ordens_servico
      ADD COLUMN IF NOT EXISTS arquivada INTEGER NOT NULL DEFAULT 0;
    `);

    await client.query(`
  SET LOCAL lock_timeout = '5s';

  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'wf_estoque_valores_validos'
      AND conrelid = 'workflow.estoque'::regclass
    ) THEN
      ALTER TABLE workflow.estoque
      ADD CONSTRAINT wf_estoque_valores_validos
      CHECK (
        preco_venda >= 0
        AND preco_venda < 'Infinity'::double precision
        AND (
          preco_custo IS NULL OR (
            preco_custo >= 0
            AND preco_custo < 'Infinity'::double precision
          )
        )
        AND quantidade >= 0
        AND estoque_minimo >= 0
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'wf_os_pecas_valores_validos'
      AND conrelid = 'workflow.os_pecas'::regclass
    ) THEN
      ALTER TABLE workflow.os_pecas
      ADD CONSTRAINT wf_os_pecas_valores_validos
      CHECK (
        quantidade > 0
        AND preco_unitario >= 0
        AND preco_unitario < 'Infinity'::double precision
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'wf_os_valores_validos'
      AND conrelid = 'workflow.ordens_servico'::regclass
    ) THEN
      ALTER TABLE workflow.ordens_servico
      ADD CONSTRAINT wf_os_valores_validos
      CHECK (
        valor_mao_obra >= 0
        AND valor_mao_obra < 'Infinity'::double precision
        AND valor_total >= 0
        AND valor_total < 'Infinity'::double precision
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'wf_os_status_validos'
      AND conrelid = 'workflow.ordens_servico'::regclass
    ) THEN
      ALTER TABLE workflow.ordens_servico
      ADD CONSTRAINT wf_os_status_validos
      CHECK (
        status IN (
          'ORCAMENTO',
          'APROVADO',
          'NAO_APROVADO',
          'EM_ANDAMENTO',
          'PRONTO',
          'ENTREGUE',
          'CANCELADO'
        )
        AND estoque_baixado IN (0, 1)
        AND arquivada IN (0, 1)
      );
    END IF;
  END
  $$;
`);

await client.query(`
  CREATE UNIQUE INDEX IF NOT EXISTS wf_clientes_empresa_id_uidx
  ON workflow.clientes (empresa_id, id);

  CREATE TABLE IF NOT EXISTS workflow.equipamentos (
    id SERIAL PRIMARY KEY,
    empresa_id INTEGER NOT NULL REFERENCES workflow.empresas(id),
    cliente_id INTEGER NOT NULL,
    tipo TEXT NOT NULL CHECK (length(trim(tipo)) BETWEEN 1 AND 100),
    marca TEXT,
    modelo TEXT,
    identificador TEXT,
    observacoes TEXT,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT wf_equipamento_cliente_fk
    FOREIGN KEY (empresa_id, cliente_id)
    REFERENCES workflow.clientes (empresa_id, id),

    CONSTRAINT wf_equipamento_empresa_cliente_id_unique
    UNIQUE (empresa_id, cliente_id, id)
  );

  ALTER TABLE workflow.ordens_servico
  ADD COLUMN IF NOT EXISTS equipamento_id INTEGER;

  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'wf_os_equipamento_fk'
      AND conrelid = 'workflow.ordens_servico'::regclass
    ) THEN
      ALTER TABLE workflow.ordens_servico
      ADD CONSTRAINT wf_os_equipamento_fk
      FOREIGN KEY (empresa_id, cliente_id, equipamento_id)
      REFERENCES workflow.equipamentos (empresa_id, cliente_id, id);
    END IF;
  END
  $$;
`);


    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS wf_estoque_empresa_id_uidx
      ON workflow.estoque (empresa_id, id);

      CREATE TABLE IF NOT EXISTS workflow.movimentacoes_estoque (
        id SERIAL PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        estoque_id INTEGER NOT NULL,
        os_id INTEGER,
        usuario_id INTEGER,
        origem TEXT NOT NULL,
        motivo TEXT,
        variacao INTEGER NOT NULL CHECK (variacao <> 0),
        saldo_anterior INTEGER NOT NULL CHECK (saldo_anterior >= 0),
        saldo_posterior INTEGER NOT NULL CHECK (saldo_posterior >= 0),
        criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT wf_mov_estoque_empresa_fk
          FOREIGN KEY (empresa_id, estoque_id)
          REFERENCES workflow.estoque (empresa_id, id),

        CONSTRAINT wf_mov_estoque_saldo_check
          CHECK (
            saldo_posterior - saldo_anterior = variacao
          )
      );

      CREATE INDEX IF NOT EXISTS wf_mov_estoque_historico_idx
      ON workflow.movimentacoes_estoque
        (empresa_id, estoque_id, id DESC);

      CREATE OR REPLACE FUNCTION workflow.registrar_movimentacao_estoque()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      SET search_path TO workflow, pg_catalog
      AS $mov$
      DECLARE
        saldo_ant INTEGER;
        tipo_origem TEXT;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          saldo_ant := 0;
          tipo_origem := 'SALDO_INICIAL';
        ELSE
          saldo_ant := OLD.quantidade;
          tipo_origem := COALESCE(
            NULLIF(current_setting('workflow.mov_origem', true), ''),
            'AJUSTE_SEM_ORIGEM'
          );
        END IF;

        IF NEW.quantidade <> saldo_ant THEN
          INSERT INTO workflow.movimentacoes_estoque (
            empresa_id,
            estoque_id,
            os_id,
            usuario_id,
            origem,
            motivo,
            variacao,
            saldo_anterior,
            saldo_posterior
          )
          VALUES (
            NEW.empresa_id,
            NEW.id,
            NULLIF(current_setting('workflow.mov_os_id', true), '')::INTEGER,
            NULLIF(current_setting('workflow.mov_usuario_id', true), '')::INTEGER,
            tipo_origem,
            NULLIF(current_setting('workflow.mov_motivo', true), ''),
            NEW.quantidade - saldo_ant,
            saldo_ant,
            NEW.quantidade
          );
        END IF;

        RETURN NEW;
      END;
      $mov$;

      DO $trg$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_trigger
          WHERE tgname = 'wf_registrar_movimentacao_estoque'
          AND tgrelid = 'workflow.estoque'::regclass
        ) THEN
          CREATE TRIGGER wf_registrar_movimentacao_estoque
          AFTER INSERT OR UPDATE OF quantidade
          ON workflow.estoque
          FOR EACH ROW
          EXECUTE FUNCTION workflow.registrar_movimentacao_estoque();
        END IF;
      END;
      $trg$;

      INSERT INTO workflow.movimentacoes_estoque (
        empresa_id,
        estoque_id,
        origem,
        motivo,
        variacao,
        saldo_anterior,
        saldo_posterior
      )
      SELECT
        e.empresa_id,
        e.id,
        'SALDO_MIGRACAO',
        'Saldo existente no início do controle de movimentações',
        e.quantidade,
        0,
        e.quantidade
      FROM workflow.estoque e
      WHERE e.quantidade > 0
      AND NOT EXISTS (
        SELECT 1
        FROM workflow.movimentacoes_estoque m
        WHERE m.empresa_id = e.empresa_id
        AND m.estoque_id = e.id
      );
    `);

    await client.query(`
      ALTER TABLE workflow.ordens_servico
      ADD COLUMN IF NOT EXISTS previsao_entrega DATE;
    `);

    await client.query(fs.readFileSync(path.join(__dirname, "migrations", "comercial.sql"), "utf8"));
    await client.query(fs.readFileSync(path.join(__dirname, "migrations", "operacao.sql"), "utf8"));

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  function converterSQL(sql) {
    let indice = 0;
    return sql.replace(/\?/g, () => `$${++indice}`);
  }

  async function consultar(sql, parametros = []) {
    const conexao = await pool.connect();

    try {
      await conexao.query(
        "SET search_path TO workflow, pg_catalog"
      );

      return await conexao.query(
        converterSQL(sql),
        parametros
      );
    } finally {
      conexao.release();
    }
  }


  function criarAdaptador(consultar) {
    return {
      async get(sql, parametros = []) {
        const resultado = await consultar(sql, parametros);
        return resultado.rows[0];
      },

      async all(sql, parametros = []) {
        const resultado = await consultar(sql, parametros);
        return resultado.rows;
      },

      async run(sql, parametros = []) {
        let consulta = sql.trim().replace(/;$/, "");

        if (
          /^INSERT\s+INTO/i.test(consulta) &&
          !/\bRETURNING\b/i.test(consulta)
        ) {
          consulta += " RETURNING id";
        }

        const resultado = await consultar(
          consulta,
          parametros
        );

        return {
          lastID: resultado.rows[0]?.id,
          changes: resultado.rowCount,
        };
      },

      async exec(sql) {
        return consultar(sql);
      },
    };
  }

  const db = criarAdaptador(consultar);

  db.transacao = async function (operacao) {
    const conexao = await pool.connect();
    let descartarConexao = false;

    try {
      await conexao.query("BEGIN");

      await conexao.query(
        "SET LOCAL search_path TO workflow, pg_catalog"
      );

      const tx = criarAdaptador(
        (sql, parametros = []) =>
          conexao.query(converterSQL(sql), parametros)
      );

      const resultado = await operacao(tx);

      await conexao.query("COMMIT");

      return resultado;

    } catch (err) {
      try {
        await conexao.query("ROLLBACK");
      } catch {
        descartarConexao = true;
      }

      throw err;

    } finally {
      conexao.release(descartarConexao);
    }
  };


  console.log("WorkFlow conectado ao PostgreSQL.");

  return db;
}

module.exports = { conectarBanco };

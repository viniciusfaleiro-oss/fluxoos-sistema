-- Migração aditiva. E-mails antigos não são marcados como verificados.
ALTER TABLE workflow.usuarios
  ADD COLUMN IF NOT EXISTS email_verificado_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_verificado_endereco TEXT;
ALTER TABLE workflow.recuperacoes_senha
  ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT 'MANUAL' CHECK (origem IN ('MANUAL','EMAIL')),
  ADD COLUMN IF NOT EXISTS email_destino TEXT;
CREATE INDEX IF NOT EXISTS wf_recuperacoes_email_idx
  ON workflow.recuperacoes_senha(usuario_id,criado_em DESC) WHERE origem='EMAIL';
CREATE TABLE IF NOT EXISTS workflow.verificacoes_email (
  id BIGSERIAL PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES workflow.usuarios(id),
  email_destino TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expira_em TIMESTAMPTZ NOT NULL,
  usado_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS wf_verificacoes_email_usuario_idx
  ON workflow.verificacoes_email(usuario_id,criado_em DESC);

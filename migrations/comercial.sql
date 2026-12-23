-- Alterações aditivas e repetíveis. Nenhum cadastro ou saldo existente é removido.
ALTER TABLE workflow.empresas
  ADD COLUMN IF NOT EXISTS endereco TEXT,
  ADD COLUMN IF NOT EXISTS email_contato TEXT,
  ADD COLUMN IF NOT EXISTS horario_atendimento TEXT,
  ADD COLUMN IF NOT EXISTS instrucoes_retirada TEXT,
  ADD COLUMN IF NOT EXISTS logo_data TEXT,
  ADD COLUMN IF NOT EXISTS garantia_padrao TEXT;

ALTER TABLE workflow.usuarios
  ADD COLUMN IF NOT EXISTS papel TEXT NOT NULL DEFAULT 'PROPRIETARIO'
    CHECK (papel IN ('PROPRIETARIO','FUNCIONARIO')),
  ADD COLUMN IF NOT EXISTS ativo BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS versao_sessao INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX IF NOT EXISTS wf_usuarios_empresa_id_uidx ON workflow.usuarios (empresa_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS wf_os_empresa_id_uidx ON workflow.ordens_servico (empresa_id,id);

CREATE TABLE IF NOT EXISTS workflow.assinaturas (
  empresa_id INTEGER PRIMARY KEY REFERENCES workflow.empresas(id),
  status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE','ATIVA','SUSPENSA')),
  plano TEXT NOT NULL DEFAULT 'TESTE' CHECK (plano IN ('TESTE','MENSAL','ANUAL')),
  acesso_ate DATE,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (status <> 'ATIVA' OR acesso_ate IS NOT NULL)
);

-- Contas anteriores ficam pendentes até a autorização explícita do Superadmin.
INSERT INTO workflow.assinaturas(empresa_id)
SELECT id FROM workflow.empresas ON CONFLICT (empresa_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS workflow.superadmins (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  ativo BOOLEAN NOT NULL DEFAULT true,
  versao_sessao INTEGER NOT NULL DEFAULT 1,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS workflow.plataforma_eventos (
  id BIGSERIAL PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES workflow.superadmins(id),
  empresa_id INTEGER REFERENCES workflow.empresas(id),
  tipo TEXT NOT NULL,
  detalhes JSONB NOT NULL DEFAULT '{}'::jsonb,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS workflow.recuperacoes_senha (
  id SERIAL PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES workflow.usuarios(id),
  token_hash TEXT NOT NULL UNIQUE,
  expira_em TIMESTAMPTZ NOT NULL,
  usado_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE workflow.ordens_servico
  ADD COLUMN IF NOT EXISTS versao_orcamento INTEGER NOT NULL DEFAULT 1 CHECK (versao_orcamento >= 1),
  ADD COLUMN IF NOT EXISTS tecnico_id INTEGER,
  ADD COLUMN IF NOT EXISTS estado_entrada TEXT,
  ADD COLUMN IF NOT EXISTS acessorios TEXT,
  ADD COLUMN IF NOT EXISTS diagnostico TEXT,
  ADD COLUMN IF NOT EXISTS procedimentos TEXT,
  ADD COLUMN IF NOT EXISTS observacoes_internas TEXT,
  ADD COLUMN IF NOT EXISTS garantia TEXT,
  ADD COLUMN IF NOT EXISTS compartilhar_laudo BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS custo_mao_obra_centavos BIGINT CHECK (custo_mao_obra_centavos BETWEEN 0 AND 999999999999),
  ADD COLUMN IF NOT EXISTS outros_custos_centavos BIGINT CHECK (outros_custos_centavos BETWEEN 0 AND 999999999999);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wf_os_tecnico_empresa_fk' AND conrelid='workflow.ordens_servico'::regclass) THEN
    ALTER TABLE workflow.ordens_servico ADD CONSTRAINT wf_os_tecnico_empresa_fk
    FOREIGN KEY (empresa_id,tecnico_id) REFERENCES workflow.usuarios(empresa_id,id);
  END IF;
END
$$;

ALTER TABLE workflow.os_pecas
  ADD COLUMN IF NOT EXISTS custo_unitario_centavos BIGINT
  CHECK (custo_unitario_centavos BETWEEN 0 AND 999999999999);

CREATE TABLE IF NOT EXISTS workflow.os_historico (
  id BIGSERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES workflow.empresas(id),
  os_id INTEGER NOT NULL,
  usuario_id INTEGER,
  origem TEXT NOT NULL CHECK (origem IN ('EMPRESA','CLIENTE','MIGRACAO')),
  tipo TEXT NOT NULL,
  descricao TEXT NOT NULL,
  versao INTEGER,
  detalhes JSONB NOT NULL DEFAULT '{}'::jsonb,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (empresa_id,usuario_id) REFERENCES workflow.usuarios(empresa_id,id)
);
CREATE INDEX IF NOT EXISTS wf_os_historico_ref_idx ON workflow.os_historico(empresa_id,os_id,id DESC);

-- Marca o início do registro sem inventar datas de aprovação ou eventos antigos.
INSERT INTO workflow.os_historico(empresa_id,os_id,origem,tipo,descricao,versao,detalhes)
SELECT os.empresa_id, os.id, 'MIGRACAO', 'REGISTRO_EXISTENTE',
  'Ordem existente no início do histórico detalhado.', os.versao_orcamento,
  jsonb_build_object('status',os.status)
FROM workflow.ordens_servico os
WHERE NOT EXISTS (SELECT 1 FROM workflow.os_historico h WHERE h.empresa_id=os.empresa_id AND h.os_id=os.id);

CREATE TABLE IF NOT EXISTS workflow.os_pagamentos (
  id SERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL,
  os_id INTEGER NOT NULL,
  usuario_id INTEGER NOT NULL,
  valor_centavos BIGINT NOT NULL CHECK (valor_centavos BETWEEN 1 AND 999999999999),
  forma TEXT NOT NULL CHECK (forma IN ('PIX','DINHEIRO','DEBITO','CREDITO','BOLETO','TRANSFERENCIA','OUTRO')),
  data_pagamento DATE NOT NULL,
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  estornado_em TIMESTAMPTZ,
  estornado_por INTEGER,
  motivo_estorno TEXT,
  FOREIGN KEY (empresa_id,os_id) REFERENCES workflow.ordens_servico(empresa_id,id),
  FOREIGN KEY (empresa_id,usuario_id) REFERENCES workflow.usuarios(empresa_id,id),
  FOREIGN KEY (empresa_id,estornado_por) REFERENCES workflow.usuarios(empresa_id,id)
);
CREATE INDEX IF NOT EXISTS wf_os_pagamentos_ref_idx ON workflow.os_pagamentos(empresa_id,os_id,id DESC);
CREATE INDEX IF NOT EXISTS wf_pagamentos_data_idx ON workflow.os_pagamentos(empresa_id,data_pagamento);


-- Permissões configuráveis por funcionário. Preserva o perfil operacional anterior.
ALTER TABLE workflow.usuarios ADD COLUMN IF NOT EXISTS permissoes TEXT[] NOT NULL
  DEFAULT ARRAY['CLIENTES_CONSULTAR','CLIENTES_EDITAR','EQUIPAMENTOS_CONSULTAR','EQUIPAMENTOS_EDITAR','OS_CONSULTAR','OS_EDITAR','ESTOQUE_CONSULTAR']::text[]
  CHECK (permissoes <@ ARRAY['CLIENTES_CONSULTAR','CLIENTES_EDITAR','EQUIPAMENTOS_CONSULTAR','EQUIPAMENTOS_EDITAR',
    'OS_CONSULTAR','OS_EDITAR','OS_GERENCIAR','ESTOQUE_CONSULTAR','ESTOQUE_CADASTRAR','ESTOQUE_MOVIMENTAR',
    'FINANCEIRO_CONSULTAR','FINANCEIRO_RECEBER','FINANCEIRO_AJUSTAR','EMPRESA_CONFIGURAR']::text[]
    AND array_position(permissoes,NULL) IS NULL);
CREATE TABLE IF NOT EXISTS workflow.permissoes_historico (
  id BIGSERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES workflow.empresas(id),
  usuario_id INTEGER NOT NULL,
  autor_id INTEGER NOT NULL,
  anteriores TEXT[] NOT NULL,
  novas TEXT[] NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (empresa_id,usuario_id) REFERENCES workflow.usuarios(empresa_id,id),
  FOREIGN KEY (empresa_id,autor_id) REFERENCES workflow.usuarios(empresa_id,id)
);
CREATE INDEX IF NOT EXISTS wf_permissoes_historico_idx ON workflow.permissoes_historico(empresa_id,usuario_id,id DESC);

-- Registro versionado do aceite dos termos e da ciência da política.
-- Não insere aceites retroativos nem coleta IP adicional.
CREATE TABLE IF NOT EXISTS workflow.aceites_legais (
  id BIGSERIAL PRIMARY KEY,
  empresa_id INTEGER NOT NULL,
  usuario_id INTEGER NOT NULL,
  papel TEXT NOT NULL CHECK (papel IN ('PROPRIETARIO','FUNCIONARIO')),
  versao TEXT NOT NULL,
  documentos JSONB NOT NULL,
  aceito_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (usuario_id,versao),
  FOREIGN KEY (empresa_id,usuario_id) REFERENCES workflow.usuarios(empresa_id,id)
);
CREATE INDEX IF NOT EXISTS wf_aceites_empresa_versao_idx ON workflow.aceites_legais(empresa_id,versao);

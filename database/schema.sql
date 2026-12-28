-- ============================================================================
-- OpenChat — Schema PostgreSQL + PostgREST + Row Level Security (RLS)
-- ============================================================================
-- Compatível com PostgreSQL 15+ (Northflank, Supabase, Neon, RDS, etc.)
-- Expõe o schema "public" via PostgREST mantendo credenciais isoladas em
-- "auth_private" para que hashes de senha nunca fiquem acessíveis pela API.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Roles e Schemas para PostgREST
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_anon') THEN
    CREATE ROLE web_anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS auth_private;

-- ----------------------------------------------------------------------------
-- 2. Função auxiliar de autenticação (lê claim 'sub' do JWT validado pelo PostgREST)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  claims_raw TEXT;
  sub_text TEXT;
BEGIN
  claims_raw := current_setting('request.jwt.claims', true);
  IF claims_raw IS NULL OR claims_raw = '' THEN
    RETURN NULL;
  END IF;

  sub_text := COALESCE(
    claims_raw::jsonb ->> 'sub',
    claims_raw::jsonb ->> 'user_id'
  );

  IF sub_text IS NULL OR sub_text = '' THEN
    RETURN NULL;
  END IF;

  RETURN sub_text::uuid;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

-- Trigger helper para atualizar updated_at automaticamente
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Tabelas principais
-- ----------------------------------------------------------------------------

-- Usuários (dados públicos/perfil do próprio usuário; sem hashes de senha)
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Credenciais isoladas fora do schema exposto pelo PostgREST
CREATE TABLE IF NOT EXISTS auth_private.user_credentials (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Conversas
CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT public.current_app_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Nova conversa',
  model TEXT,
  system_prompt TEXT,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Mensagens
CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL DEFAULT public.current_app_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT,
  tool_calls JSONB,
  tool_call_id TEXT,
  tool_name TEXT,
  model_used TEXT,
  routed_via TEXT,
  fallback_attempts INTEGER,
  fallback_trail JSONB,
  usage JSONB,
  error JSONB,
  latency_ms INTEGER,
  generated_images JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Compatibilidade idempotente caso public.messages já exista em bancos anteriores
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS tool_calls JSONB;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS tool_call_id TEXT;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS tool_name TEXT;
DO $$
BEGIN
  ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_role_check;
  ALTER TABLE public.messages ADD CONSTRAINT messages_role_check CHECK (role IN ('system', 'user', 'assistant', 'tool'));
EXCEPTION WHEN OTHERS THEN NULL;
END
$$;

-- Anexos e referências de armazenamento de objetos (imagens / áudios / arquivos)
CREATE TABLE IF NOT EXISTS public.attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL DEFAULT public.current_app_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('input_image', 'generated_image', 'audio', 'file')),
  storage_provider TEXT NOT NULL DEFAULT 'object_url' CHECK (storage_provider IN ('s3_presigned', 'object_url', 'inline_data_url')),
  object_key TEXT,
  object_url TEXT NOT NULL,
  mime_type TEXT,
  file_name TEXT,
  size_bytes BIGINT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Memória global persistente compartilhada entre conversas
CREATE TABLE IF NOT EXISTS public.memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT public.current_app_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'knowledge' CHECK (category IN ('preference', 'project', 'knowledge', 'context')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  keywords TEXT[] NOT NULL DEFAULT '{}'::text[],
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source_conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Resumos automáticos de conversas extensas
CREATE TABLE IF NOT EXISTS public.summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL DEFAULT public.current_app_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  summary_text TEXT NOT NULL,
  summarized_up_to_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  summarized_message_count INTEGER NOT NULL DEFAULT 0,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  model_used TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ambientes Sandbox associados às conversas (apenas metadados administrativos; nunca armazenar chaves de provedores)
CREATE TABLE IF NOT EXISTS public.sandboxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT public.current_app_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('daytona', 'e2b', 'modal')),
  external_sandbox_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('creating', 'running', 'stopped', 'paused', 'error', 'deleted')),
  workdir TEXT NOT NULL DEFAULT '/workspace',
  preview_url TEXT,
  preview_port INTEGER,
  resource_limits JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Histórico de execuções do agente e do terminal dentro dos sandboxes
CREATE TABLE IF NOT EXISTS public.sandbox_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sandbox_record_id UUID NOT NULL REFERENCES public.sandboxes(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  user_id UUID NOT NULL DEFAULT public.current_app_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  input_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('pending_approval', 'running', 'success', 'error', 'aborted', 'rejected')),
  exit_code INTEGER,
  stdout TEXT,
  stderr TEXT,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 4. Índices para consultas frequentes
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_conversations_user_archived_updated
  ON public.conversations (user_id, is_archived, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
  ON public.messages (conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_messages_user_created
  ON public.messages (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_attachments_message
  ON public.attachments (message_id);

CREATE INDEX IF NOT EXISTS idx_attachments_conversation
  ON public.attachments (conversation_id);

CREATE INDEX IF NOT EXISTS idx_memories_user_active_updated
  ON public.memories (user_id, is_active, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_memories_keywords_gin
  ON public.memories USING GIN (keywords);

CREATE INDEX IF NOT EXISTS idx_summaries_conversation_created
  ON public.summaries (conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sandboxes_user_conv_updated
  ON public.sandboxes (user_id, conversation_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_sandbox_executions_sandbox_created
  ON public.sandbox_executions (sandbox_record_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sandbox_executions_conversation_created
  ON public.sandbox_executions (conversation_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Triggers de updated_at
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_conversations_updated_at ON public.conversations;
CREATE TRIGGER trg_conversations_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_memories_updated_at ON public.memories;
CREATE TRIGGER trg_memories_updated_at
  BEFORE UPDATE ON public.memories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_sandboxes_updated_at ON public.sandboxes;
CREATE TRIGGER trg_sandboxes_updated_at
  BEFORE UPDATE ON public.sandboxes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Row Level Security (RLS) obrigatório em todas as tabelas
-- ----------------------------------------------------------------------------
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages FORCE ROW LEVEL SECURITY;

ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memories FORCE ROW LEVEL SECURITY;

ALTER TABLE public.summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.summaries FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sandboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sandboxes FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sandbox_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sandbox_executions FORCE ROW LEVEL SECURITY;

-- Policies: users
DROP POLICY IF EXISTS users_self_select ON public.users;
CREATE POLICY users_self_select ON public.users
  FOR SELECT TO app_user
  USING (id = public.current_app_user_id());

DROP POLICY IF EXISTS users_self_update ON public.users;
CREATE POLICY users_self_update ON public.users
  FOR UPDATE TO app_user
  USING (id = public.current_app_user_id())
  WITH CHECK (id = public.current_app_user_id());

-- Policies: conversations
DROP POLICY IF EXISTS conversations_owner_all ON public.conversations;
CREATE POLICY conversations_owner_all ON public.conversations
  FOR ALL TO app_user
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- Policies: messages (valida posse do usuário E pertencimento da conversa ao usuário)
DROP POLICY IF EXISTS messages_owner_all ON public.messages;
CREATE POLICY messages_owner_all ON public.messages
  FOR ALL TO app_user
  USING (user_id = public.current_app_user_id())
  WITH CHECK (
    user_id = public.current_app_user_id()
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_id AND c.user_id = public.current_app_user_id()
    )
  );

-- Policies: attachments
DROP POLICY IF EXISTS attachments_owner_all ON public.attachments;
CREATE POLICY attachments_owner_all ON public.attachments
  FOR ALL TO app_user
  USING (user_id = public.current_app_user_id())
  WITH CHECK (
    user_id = public.current_app_user_id()
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_id AND c.user_id = public.current_app_user_id()
    )
  );

-- Policies: memories
DROP POLICY IF EXISTS memories_owner_all ON public.memories;
CREATE POLICY memories_owner_all ON public.memories
  FOR ALL TO app_user
  USING (user_id = public.current_app_user_id())
  WITH CHECK (user_id = public.current_app_user_id());

-- Policies: summaries
DROP POLICY IF EXISTS summaries_owner_all ON public.summaries;
CREATE POLICY summaries_owner_all ON public.summaries
  FOR ALL TO app_user
  USING (user_id = public.current_app_user_id())
  WITH CHECK (
    user_id = public.current_app_user_id()
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_id AND c.user_id = public.current_app_user_id()
    )
  );

-- Policies: sandboxes
DROP POLICY IF EXISTS sandboxes_owner_all ON public.sandboxes;
CREATE POLICY sandboxes_owner_all ON public.sandboxes
  FOR ALL TO app_user
  USING (user_id = public.current_app_user_id())
  WITH CHECK (
    user_id = public.current_app_user_id()
    AND (
      conversation_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.conversations c
        WHERE c.id = conversation_id AND c.user_id = public.current_app_user_id()
      )
    )
  );

-- Policies: sandbox_executions
DROP POLICY IF EXISTS sandbox_executions_owner_all ON public.sandbox_executions;
CREATE POLICY sandbox_executions_owner_all ON public.sandbox_executions
  FOR ALL TO app_user
  USING (user_id = public.current_app_user_id())
  WITH CHECK (
    user_id = public.current_app_user_id()
    AND EXISTS (
      SELECT 1 FROM public.sandboxes s
      WHERE s.id = sandbox_record_id AND s.user_id = public.current_app_user_id()
    )
  );

-- ----------------------------------------------------------------------------
-- 7. Permissões mínimas (Least Privilege)
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO web_anon, app_user;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, web_anon;
REVOKE ALL ON SCHEMA auth_private FROM PUBLIC, web_anon, app_user;

GRANT SELECT, UPDATE (display_name) ON public.users TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversations TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.attachments TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.memories TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.summaries TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sandboxes TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sandbox_executions TO app_user;

-- ----------------------------------------------------------------------------
-- 8. Autenticação RPC nativa no PostgreSQL para PostgREST (/rpc/register e /rpc/login)
-- Requer a extensão pgjwt ou assinatura HMAC-SHA256 configurada via
-- `ALTER DATABASE seu_banco SET "app.jwt_secret" TO '<SEGREDO_32_CHARS>';`
-- Se você já usa um emissor JWT externo (Auth0, Clerk, Supabase GoTrue, etc.),
-- basta configurar o JWKS/secret no PostgREST e garantir a claim `sub` + `role: app_user`.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION auth_private.sign_hs256_jwt(payload JSONB, secret TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  header_b64 TEXT;
  payload_b64 TEXT;
  signing_input TEXT;
  sig_b64 TEXT;
BEGIN
  header_b64 := replace(replace(rtrim(encode(convert_to('{"alg":"HS256","typ":"JWT"}', 'UTF8'), 'base64'), '='), '+', '-'), '/', '_');
  payload_b64 := replace(replace(rtrim(encode(convert_to(payload::text, 'UTF8'), 'base64'), '='), '+', '-'), '/', '_');
  signing_input := header_b64 || '.' || payload_b64;
  sig_b64 := replace(replace(rtrim(encode(hmac(convert_to(signing_input, 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'base64'), '='), '+', '-'), '/', '_');
  RETURN signing_input || '.' || sig_b64;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_user(
  p_email TEXT,
  p_password TEXT,
  p_display_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth_private, pg_catalog
AS $$
DECLARE
  clean_email TEXT;
  new_user_id UUID;
  jwt_secret TEXT;
  token TEXT;
BEGIN
  clean_email := lower(trim(p_email));
  IF clean_email = '' OR position('@' IN clean_email) = 0 THEN
    RAISE EXCEPTION 'E-mail inválido.' USING ERRCODE = '22023';
  END IF;
  IF length(COALESCE(p_password, '')) < 8 THEN
    RAISE EXCEPTION 'A senha deve possuir no mínimo 8 caracteres.' USING ERRCODE = '22023';
  END IF;

  jwt_secret := current_setting('app.jwt_secret', true);
  IF jwt_secret IS NULL OR length(jwt_secret) < 16 THEN
    RAISE EXCEPTION 'app.jwt_secret não configurado no PostgreSQL.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.users (email, display_name)
  VALUES (clean_email, NULLIF(trim(COALESCE(p_display_name, '')), ''))
  RETURNING id INTO new_user_id;

  INSERT INTO auth_private.user_credentials (user_id, password_hash)
  VALUES (new_user_id, crypt(p_password, gen_salt('bf', 10)));

  token := auth_private.sign_hs256_jwt(
    jsonb_build_object(
      'role', 'app_user',
      'sub', new_user_id::text,
      'email', clean_email,
      'exp', extract(epoch FROM NOW() + INTERVAL '7 days')::bigint
    ),
    jwt_secret
  );

  RETURN jsonb_build_object(
    'token', token,
    'user', jsonb_build_object(
      'id', new_user_id,
      'email', clean_email,
      'display_name', NULLIF(trim(COALESCE(p_display_name, '')), '')
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.login_user(
  p_email TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth_private, pg_catalog
AS $$
DECLARE
  clean_email TEXT;
  rec RECORD;
  jwt_secret TEXT;
  token TEXT;
BEGIN
  clean_email := lower(trim(p_email));
  jwt_secret := current_setting('app.jwt_secret', true);
  IF jwt_secret IS NULL OR length(jwt_secret) < 16 THEN
    RAISE EXCEPTION 'app.jwt_secret não configurado no PostgreSQL.' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.email, u.display_name, c.password_hash
  INTO rec
  FROM public.users u
  JOIN auth_private.user_credentials c ON c.user_id = u.id
  WHERE u.email = clean_email;

  IF NOT FOUND OR rec.password_hash <> crypt(p_password, rec.password_hash) THEN
    RAISE EXCEPTION 'Credenciais inválidas.' USING ERRCODE = '28P01';
  END IF;

  token := auth_private.sign_hs256_jwt(
    jsonb_build_object(
      'role', 'app_user',
      'sub', rec.id::text,
      'email', rec.email,
      'exp', extract(epoch FROM NOW() + INTERVAL '7 days')::bigint
    ),
    jwt_secret
  );

  RETURN jsonb_build_object(
    'token', token,
    'user', jsonb_build_object(
      'id', rec.id,
      'email', rec.email,
      'display_name', rec.display_name
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.register_user(TEXT, TEXT, TEXT) TO web_anon;
GRANT EXECUTE ON FUNCTION public.login_user(TEXT, TEXT) TO web_anon;
GRANT EXECUTE ON FUNCTION public.current_app_user_id() TO web_anon, app_user;

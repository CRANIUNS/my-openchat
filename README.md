# OpenChat

Interface web estilo ChatGPT (SPA + PWA) compatível com APIs no padrão OpenAI, equipada com **controle de acesso por senha única com criptografia pós-quântica (PQC)**, **pesquisa web dedicada (`/v1/search`) com citações**, **visão e geração de imagens**, **voz (STT/TTS)**, **memória global e resumo automático de contexto**, **sincronização PostgreSQL via PostgREST**, **suporte offline com IndexedDB** e **modo Agente / Sandbox isolado** (Daytona, E2B e Modal).

---

## Sumário

- [1. Visão Geral da Arquitetura](#1-visão-geral-da-arquitetura)
- [2. Estrutura do Projeto](#2-estrutura-do-projeto)
- [3. Variáveis de Ambiente](#3-variáveis-de-ambiente)
  - [3.1. Aplicação Principal (`/.env`)](#31-aplicação-principal-env)
  - [3.2. Sandbox Gateway (`/sandbox-gateway/.env`)](#32-sandbox-gateway-sandbox-gatewayenv)
  - [3.3. PostgREST (`/database/postgrest.conf.example`)](#33-postgrest-databasepostgrestconfexample)
- [4. Funcionamento Interno](#4-funcionamento-interno)
  - [4.1. Bloqueio de Acesso e Handshake Pós-Quântico (PQC)](#41-bloqueio-de-acesso-e-handshake-pós-quântico-pqc)
  - [4.2. Comunicação com APIs LLM, Streaming SSE e Pesquisa Web](#42-comunicação-com-apis-llm-streaming-sse-e-pesquisa-web)
  - [4.3. Contexto Inteligente, Resumos e Memória Global](#43-contexto-inteligente-resumos-e-memória-global)
  - [4.4. Ciclo do Agente (Tool Calling) e Sandbox Gateway](#44-ciclo-do-agente-tool-calling-e-sandbox-gateway)
  - [4.5. Persistência Local (IndexedDB), Offline, PWA e Sync PostgreSQL](#45-persistência-local-indexeddb-offline-pwa-e-sync-postgresql)
  - [4.6. Controles de Segurança](#46-controles-de-segurança)
- [5. Configuração do Banco de Dados PostgreSQL + PostgREST](#5-configuração-do-banco-de-dados-postgresql--postgrest)
- [6. Execução Local, Testes e Produção](#6-execução-local-testes-e-produção)
- [7. Estado Atual e Limitações](#7-estado-atual-e-limitações)
- [8. Licença](#8-licença)

---

## 1. Visão Geral da Arquitetura

```text
+-----------------------------------------------------------------------+
| Navegador (React 19 + TypeScript + Tailwind v4 + PWA / IndexedDB)    |
|                                                                       |
|  1. AccessGate (ML-KEM-768 + AES-256-GCM + ML-DSA-87 em memória)      |
|  2. Workspace Chat / Pesquisa / Voz / Imagens                         |
|  3. SandboxWorkspace (Arquivos, Código, Terminal, Logs, Preview)      |
+-----------+-------------------------+---------------------+-----------+
            | /api/auth/*             | HTTPS direto        | HTTPS + Bearer
            v                         v                     v
+-----------------------+   +-------------------+   +-------------------+
| server.ts (Node/Ex-   |   | Provedor LLM      |   | Sandbox Gateway   |
| press, porta 3000)    |   | OpenAI / OpenRou- |   | (/sandbox-gateway |
| - PQC Handshake       |   | ter / LiteLLM /   |   |  porta 4000)      |
| - scrypt + Rate Limit |   | Ollama / vLLM  |   | - Daytona SDK     |
| - Serve Vite ou dist/ |   +-------------------+   | - E2B SDK         |
+-----------------------+                           | - Modal SDK       |
                                                    +---------+---------+
            +-------------------------+                       |
            | PostgREST (HTTPS + JWT  |                       v
            | HS256 + RLS)            |             Sandboxes Isolados
            v                         |             (Containers/VMs)
+-------------------------------------+
| PostgreSQL 15+ (/database/schema.sql)
+-------------------------------------+
```

A aplicação separa claramente as responsabilidades:

1. **`server.ts` (Express + Node 22)**: entrega o frontend (via middleware do Vite em desenvolvimento ou `dist/` em produção) e expõe exclusivamente as rotas `/api/auth/*` para proteger a instância com senha única e criptografia pós-quântica.
2. **Frontend SPA/PWA (`src/`)**: comunica-se diretamente do navegador com o endpoint compatível com OpenAI configurado pelo usuário (BYOK — *Bring Your Own Key*), com o PostgREST, com Object Storage opcional e com o Sandbox Gateway.
3. **Sandbox Gateway (`/sandbox-gateway`)**: microserviço independente (implantável via Docker no Northflank) que concentra exclusivamente as chaves privadas de Daytona, E2B e Modal, evitando que credenciais de infraestrutura cheguem ao navegador ou ao contexto do modelo de IA.

---

## 2. Estrutura do Projeto

```text
.
├── server.ts                        # Servidor Express (rotas PQC /api/auth/* + Vite dev / dist prod)
├── index.html                       # Entrada HTML, metadados OpenGraph/PWA e script anti-flash de tema
├── vite.config.ts                   # Vite + Tailwind v4 + VitePWA (Workbox)
├── vercel.json                      # Configuração de build estático para Vercel (preservando /api/*)
├── Dockerfile                       # Imagem Docker multi-stage (Node.js 22 Alpine)
├── LICENSE                          # Licença MIT
├── .env.example                     # Variáveis públicas (VITE_*) e senha de acesso do servidor
├── database/
│   ├── schema.sql                   # Schema PostgreSQL completo (tabelas, auth_private, RLS e RPCs JWT)
│   └── postgrest.conf.example       # Exemplo de variáveis PGRST_* para o serviço PostgREST
├── sandbox-gateway/
│   ├── Dockerfile                   # Imagem Node.js 22 slim para deploy no Northflank
│   ├── .env.example                 # Variáveis de ambiente do gateway e chaves Daytona/E2B/Modal
│   └── src/
│       ├── server.ts                # Rotas HTTP do Sandbox Gateway, auto-stop ocioso e abort controller
│       ├── security.ts              # Validação JWT/Bearer, confinamento de path, anti-SSRF e redação de erros
│       └── providers/
│           ├── types.ts             # Interface comum SandboxProviderAdapter
│           ├── registry.ts          # Registro modular de provedores
│           ├── daytonaAdapter.ts    # Adaptador oficial @daytona/sdk
│           ├── e2bAdapter.ts        # Adaptador oficial @e2b/code-interpreter
│           └── modalAdapter.ts      # Adaptador oficial modal
└── src/
    ├── App.tsx                      # Orquestração geral: bloqueio PQC, chat, agente tool-calling, TTS e sync
    ├── components/
    │   ├── AccessGate.tsx           # Tela de bloqueio/setup inicial com senha única e Caps Lock detection
    │   ├── Sidebar.tsx              # Histórico, busca local, abas ativas/arquivadas e status de sync
    │   ├── ModelSelector.tsx        # Seletor de modelos, estratégias de roteamento e filtro disponíveis
    │   ├── Composer.tsx             # Entrada multimodal, gaveta de anexos/áudio e seletor Conversa/Imagem/Pesquisa
    │   ├── MessageItem.tsx          # Renderização de respostas, raciocínio, citações web, tool calls e áudio
    │   ├── MarkdownRenderer.tsx     # Markdown + GFM + Highlight.js com sanitização de href/img
    │   ├── SandboxWorkspace.tsx     # IDE/Workspace do sandbox (árvore de arquivos, editor, terminal, git, preview)
    │   ├── SettingsModal.tsx        # Configurações (API, PostgreSQL, Sandbox, Parâmetros, Voz, Backup/Tema)
    │   ├── MemoryModal.tsx          # Gerenciador de memórias globais e aprovação de sugestões
    │   ├── SystemPromptModal.tsx    # Editor de system prompt global ou por conversa
    │   ├── TtsPlayerBar.tsx         # Barra persistente de reprodução de voz (pausa, retomar, volume)
    │   ├── ImageLightbox.tsx        # Visualizador ampliado seguro de imagens
    │   ├── PWAInstallButton.tsx     # Prompt de instalação PWA (Chrome/Edge/Android + instruções iOS)
    │   └── OfflineIndicator.tsx     # Banner contextual de modo offline
    ├── hooks/
    │   ├── useOnlineStatus.ts       # Observa navigator.onLine
    │   └── usePWAInstall.ts         # Gerencia beforeinstallprompt e detecção standalone/iOS
    ├── services/
    │   ├── pqcAuthClient.ts         # Cliente PQC do navegador (encapsulação ML-KEM-768 e verificação ML-DSA-87)
    │   ├── llmClient.ts         # Cliente OpenAI-compatible (/models, /chat/completions, /search, /images, /audio)
    │   ├── sandboxClient.ts         # Cliente HTTP para o Sandbox Gateway
    │   ├── postgrestClient.ts       # Cliente PostgREST (RPC login/register + CRUD tabelas com Bearer JWT)
    │   ├── indexedDbStore.ts        # Armazenamento IndexedDB (conversas, memórias, sandboxes, execuções e outbox)
    │   ├── syncEngine.ts            # Fila offline sync_outbox e reconciliação bidirecional com PostgreSQL
    │   ├── objectStorageClient.ts   # Upload/leitura opcional de anexos em Object Storage S3-compatível
    │   └── voiceService.ts          # Fallback nativo de voz (Web Speech Recognition & SpeechSynthesis)
    ├── types/
    │   └── openchat.ts               # Tipagens centrais e enums da aplicação
    └── utils/
        ├── pqcAuth.ts               # Núcleo isomórfico ML-KEM-768 + HKDF-SHA-256 + AES-256-GCM + ML-DSA-87
        ├── sse.ts                   # Parser incremental de chunks SSE e acumulador de tool_calls/citations
        ├── search.ts                # Parser de /v1/search, extração de citações e validadores anti-XSS de URL
        ├── contextManager.ts        # Montagem de janela de contexto dentro do orçamento de tokens
        ├── memoryMatcher.ts         # Ranqueamento por relevância de memórias globais e parser de sugestões
        ├── models.ts                # Classificação de modelos, estratégias e suporte a tool calling
        ├── sandboxTools.ts          # Definição das 12 tools OpenAI e matriz de classificação de risco
        ├── messages.ts              # Construção de payloads multimodais e pareamento tool_calls/tool_results
        ├── routing.ts               # Leitura de metadados de roteamento (X-Routed-Via, fallback trail)
        ├── errors.ts                # Tratamento padronizado de erros HTTP e Retry-After
        ├── storage.ts               # Persistência de preferências e limpeza seletiva de chaves
        ├── backup.ts                # Exportação/importação validada de backups JSON
        ├── url.ts                   # Normalização de Base URL e validação isSecureEndpointUrl
        └── *.test.ts                # Suíte de testes unitários (node:test)
```

---

## 3. Variáveis de Ambiente

> **Regra crítica de segurança**: variáveis prefixadas com `VITE_` são embutidas no código JavaScript público entregue ao navegador. **Nunca** coloque chaves privadas de API, segredos JWT, credenciais do PostgreSQL ou senhas de provedores em variáveis `VITE_*`.

### 3.1. Aplicação Principal (`/.env`)

Baseado em `/.env.example`:

| Variável | Escopo | Obrigatória | Padrão | Descrição |
|---|---|---|---|---|
| `OPENCHAT_ACCESS_PASSWORD` | Servidor (`server.ts`) | Opcional | `""` | Senha mestra do proprietário para desbloquear a interface. Se estiver vazia, a primeira senha definida pela tela inicial (`POST /api/auth/setup`) é gravada com hash `scrypt` + salt aleatório em `.openchat-auth.json` (ou no caminho de `OPENCHAT_AUTH_FILE`). Quando definida no ambiente, **sempre sobrescreve** o arquivo local. |
| `OPENCHAT_AUTH_FILE` | Servidor (`server.ts`) | Opcional | `./.openchat-auth.json` | Caminho alternativo para persistir o hash `scrypt` quando a senha é definida na tela inicial (ex.: `/app/data/.openchat-auth.json` em volumes Docker). |
| `PORT` | Servidor (`server.ts`) | Opcional | `3000` | Porta HTTP/WebSocket do servidor Express. |
| `NODE_ENV` | Servidor (`server.ts`) | Opcional | `development` | Quando `production`, serve os arquivos estáticos pré-compilados de `dist/` em vez do middleware Vite. |
| `DISABLE_HMR` | Vite (`vite.config.ts`) | Opcional | `false` | Quando `"true"`, desabilita HMR e file watching no modo dev. |
| `VITE_LLM_API_BASE_URL` | Frontend (público) | Opcional | `""` | Base URL padrão pré-preenchida para a API compatível com OpenAI (ex.: `https://sua-api.com`). Pode ser alterada na interface em Configurações. |
| `VITE_POSTGREST_URL` | Frontend (público) | Opcional | `""` | URL HTTPS pública da instância PostgREST para login de conta/sincronização PostgreSQL. |
| `VITE_OBJECT_STORAGE_PUBLIC_URL` | Frontend (público) | Opcional | `""` | URL pública base para leitura de anexos de imagem salvos em Object Storage. |
| `VITE_SANDBOX_GATEWAY_URL` | Frontend (público) | Opcional | `""` | URL HTTPS pública do serviço `/sandbox-gateway` hospedado separadamente (ex.: Northflank). |

---

### 3.2. Sandbox Gateway (`/sandbox-gateway/.env`)

Baseado em `/sandbox-gateway/.env.example` (todas executam **exclusivamente no servidor** do gateway):

| Variável | Obrigatória | Padrão | Descrição |
|---|---|---|---|
| `PORT` | Opcional | `4000` | Porta HTTP do Sandbox Gateway. |
| `SANDBOX_GATEWAY_ALLOWED_ORIGINS` | Sim | `http://localhost:3000` | Lista separada por vírgulas das origens permitidas pelo CORS (ex.: domínio do frontend em produção). Evite `*` em produção. |
| `SANDBOX_JWT_SECRET` | Condicional | `""` | Segredo HS256 compartilhado com o PostgREST para autenticar usuários pelo `Authorization: Bearer <JWT>`. O gateway exige `SANDBOX_JWT_SECRET` ou `SANDBOX_GATEWAY_ACCESS_TOKEN`. |
| `SANDBOX_GATEWAY_ACCESS_TOKEN` | Condicional | `""` | Token estático alternativo para autenticação direta no gateway quando não houver PostgREST/JWT. |
| `DAYTONA_API_KEY` | Opcional* | `""` | Chave oficial da API Daytona (provedor prioritário). |
| `DAYTONA_API_URL` | Opcional | `https://app.daytona.io/api` | Endpoint da API Daytona. |
| `DAYTONA_TARGET` | Opcional | `us` | Região/alvo padrão dos workspaces Daytona. |
| `E2B_API_KEY` | Opcional* | `""` | Chave oficial da API E2B (provedor alternativo). |
| `MODAL_TOKEN_ID` | Opcional* | `""` | Identificador de token do Modal SDK (provedor alternativo). |
| `MODAL_TOKEN_SECRET` | Opcional* | `""` | Segredo do token do Modal SDK. |
| `SANDBOX_MAX_TIMEOUT_MS` | Opcional | `120000` | Tempo máximo de execução por comando/código em milissegundos. |
| `SANDBOX_DEFAULT_IDLE_TIMEOUT_MS` | Opcional | `900000` | Tempo máximo de ociosidade (15 min) antes do encerramento automático do sandbox. |
| `SANDBOX_CPU_LIMIT` | Opcional | `2` | Limite de vCPUs alocado ao sandbox. |
| `SANDBOX_MEMORY_LIMIT_MB` | Opcional | `2048` | Limite de memória RAM em MB. |
| `SANDBOX_STORAGE_LIMIT_GB` | Opcional | `10` | Limite de armazenamento em GB. |

*\*Configure ao menos um provedor (`DAYTONA_API_KEY`, `E2B_API_KEY` ou `MODAL_TOKEN_ID` + `MODAL_TOKEN_SECRET`).*

---

### 3.3. PostgREST (`/database/postgrest.conf.example`)

| Variável | Descrição |
|---|---|
| `PGRST_DB_URI` | String de conexão PostgreSQL do papel `authenticator` (nunca expor ao frontend). |
| `PGRST_DB_SCHEMAS` | Schema exposto pela API REST (`public`). |
| `PGRST_DB_ANON_ROLE` | Papel anônimo inicial usado antes da autenticação JWT (`web_anon`). |
| `PGRST_JWT_SECRET` | Mesmo segredo de `app.jwt_secret` configurado no PostgreSQL (mínimo 32 caracteres aleatórios). |
| `PGRST_SERVER_PORT` | Porta de escuta do PostgREST (ex.: `3000`). |

---

## 4. Funcionamento Interno

### 4.1. Bloqueio de Acesso e Handshake Pós-Quântico (PQC)

Para impedir que visitantes externos acessem a interface publicada na internet, o OpenChat bloqueia toda a aplicação atrás de `<AccessGate />` enquanto não houver uma sessão válida em memória:

1. **Inicialização do Servidor (`server.ts`)**:
   - Gera em memória um par de chaves **ML-KEM-768** (FIPS 203, encapsulamento de chaves) e um par de chaves **ML-DSA-87** (FIPS 204, assinaturas digitais pós-quânticas de nível 5 / 256 bits) usando `@noble/post-quantum`.
   - Mantém em memória um mapa de desafios de uso único (`pendingChallenges`, TTL de 120s), um mapa de tokens revogados (`revokedSessionIds`) e controle de tentativas por IP (`rateLimitByIp`: bloqueio de 5 min com HTTP `429` + `Retry-After` após 5 falhas consecutivas).

2. **Estado Inicial e Primeiro Uso (`GET /api/auth/status`)**:
   - Retorna `{ configured, source, algorithm, kemPublicKeyB64, dsaPublicKeyB64, challengeId, challengeB64 }`.
   - Se `OPENCHAT_ACCESS_PASSWORD` estiver vazia e `.openchat-auth.json` não existir, `configured` vem como `false`, exibindo o formulário único de configuração inicial (**Definir senha de acesso**, mínimo 8 e máximo 512 caracteres).
   - Se já houver senha configurada, exibe diretamente a tela de senha única (**Entrar no OpenChat**).

3. **Envelope Cifrado no Navegador (`src/utils/pqcAuth.ts` + `src/services/pqcAuthClient.ts`)**:
   - A senha **nunca** é enviada em texto claro no corpo HTTP.
   - O navegador executa `ml_kem768.encapsulate(kemPublicKey)` gerando um segredo compartilhado efêmero de 32 bytes + `kemCipherTextB64`.
   - Deriva uma chave simétrica de 256 bits via **HKDF-SHA-256** vinculada ao `challengeB64` e ao contexto `openchat-pqc-login-v1`.
   - Cifra `{ password, challengeB64, ts }` com **AES-256-GCM** usando IV aleatório de 12 bytes e `challengeB64` como AAD (*Additional Authenticated Data*).
   - Envia `{ challengeId, kemCipherTextB64, ivB64, encryptedPayloadB64 }` para `POST /api/auth/setup` ou `POST /api/auth/login`.

4. **Validação no Servidor e Emissão de Sessão**:
   - O servidor consome e remove imediatamente o `challengeId` (proteção contra replay), valida o tamanho dos campos, decapsula o segredo com `ml_kem768.decapsulate`, deriva a mesma chave HKDF-SHA-256 e decifra o AES-256-GCM verificando se o `challengeB64` interno bate.
   - Em `/api/auth/setup` (protegido por trava de corrida `isClaimingSetup`), grava atomicamente em `.openchat-auth.json` (`0o600`) o hash `scrypt` (`N=16384, r=8, p=1`) com salt aleatório de 16 bytes.
   - Em `/api/auth/login`, compara via `crypto.timingSafeEqual` contra o `SHA-512` de `OPENCHAT_ACCESS_PASSWORD` (se definida) ou contra o hash `scrypt` armazenado.
   - Emite um token `PQC-JWT` com TTL de 12 horas assinado com **ML-DSA-87**, que também é verificado no navegador antes de liberar o acesso.

5. **Ciclo de Vida da Sessão (`src/App.tsx`)**:
   - O token fica **exclusivamente em estado React (memória JavaScript)** — nunca em `localStorage` ou `sessionStorage` — e a hidratação do `IndexedDB` / carregamento de modelos só ocorre após o desbloqueio.
   - O botão **Bloquear** no cabeçalho invoca `POST /api/auth/logout` (revogando o `jti` no servidor), limpa conversas/memórias/modelos da memória e retorna ao bloqueio.
   - Um temporizador de expiração e uma rechecagem automática (`GET /api/auth/verify`) ao focar a aba trancam a sessão automaticamente caso o token expire ou o servidor reinicie.

---

### 4.2. Comunicação com APIs LLM, Streaming SSE e Pesquisa Web

Implementado em `src/services/llmClient.ts`, `src/utils/sse.ts`, `src/utils/search.ts` e `src/utils/models.ts`:

- **Modelos e Roteamento**: consulta em paralelo `/v1/models` e `/v1/models?available=true`, mesclando disponibilidade, capacidades (`vision`, `tool_calling`, `reasoning`) e estratégias de roteamento. Extrai cabeçalhos de diagnóstico (`X-Routed-Via`, `X-Fallback-Attempts`, `X-Fallback-Trail`, `X-Latency-Ms`).
- **Chat Streaming**: consome `POST /v1/chat/completions` com `stream: true` via parser SSE incremental (`createSseBufferProcessor`), reconstruindo deltas de texto, raciocínio (`reasoning` / `reasoning_content`), chamadas de ferramentas fragmentadas (`createToolCallAccumulator`) e uso de tokens.
- **Modo Pesquisa (`ComposerMode.SEARCH`)**:
  - Envia requisições estruturadas para `POST /v1/search` (`query`, `model`, `max_results`), com seleção independente de modelo de pesquisa e quantidade de resultados (3 a 15 fontes).
  - Quando modelos de chat padrão com pesquisa web retornam `citations`, `search_results` ou anotações `url_citation`, `extractCitationsFromChatPayload` e `mergeCitations` consolidam e exibem cartões de fontes clicáveis abaixo da resposta.
- **Mídia e Voz**: suporta geração de imagens (`/v1/images/generations`), transcrição de áudio (`/v1/audio/transcriptions`), síntese de fala (`/v1/audio/speech` com player persistente) e fallback para Web Speech API quando o navegador suportar.

---

### 4.3. Contexto Inteligente, Resumos e Memória Global

Implementado em `src/utils/contextManager.ts` e `src/utils/memoryMatcher.ts`:

- **Janela de Contexto sob Orçamento**: `buildSmartContext` calcula os tokens estimados de System Prompt, memórias ativas, resumo acumulado (`conversation.summary`) e mensagens recentes (`recentMessagesToKeep`), respeitando `maxContextTokens` sem quebrar pares `assistant.tool_calls` ↔ `role: "tool"`.
- **Resumo Automático**: quando mensagens antigas ficam fora da janela ativa e `autoSummarize` está ligado, a aplicação condensa o histórico antigo usando o modelo configurado e preserva o resumo na conversa.
- **Memória Global Seletiva**: em vez de injetar todas as memórias em todo prompt, `retrieveRelevantMemories` pontua categoria, palavras-chave e sobreposição lexical com a pergunta atual, inserindo apenas as memórias realmente relevantes. O usuário também pode aprovar ou rejeitar sugestões extraídas automaticamente.

---

### 4.4. Ciclo do Agente (Tool Calling) e Sandbox Gateway

Implementado em `src/App.tsx`, `src/utils/sandboxTools.ts`, `src/services/sandboxClient.ts` e `/sandbox-gateway`:

1. **Verificação de Compatibilidade**: antes de enviar `tools`, `checkModelToolSupport` verifica nos metadados do modelo (ou heurísticas de família) se ele suporta *function calling*, exibindo um aviso não bloqueante caso o modelo escolhido possa ignorar ferramentas.
2. **12 Ferramentas Estruturadas**: `create_sandbox`, `execute_command`, `execute_code` (Python, JS, TS), `read_file`, `write_file`, `list_files`, `delete_file`, `install_package`, `git_operation`, `start_preview`, `get_execution_logs` e `stop_sandbox`.
3. **Loop Autônomo (até 8 rodadas)**:
   - O modelo retorna `tool_calls`.
   - `classifyToolRisk` classifica se a operação envolve exclusão, escrita Git ou acesso de rede no terminal; quando `sandboxRequireApproval` está ativo, a UI solicita autorização explícita (`Autorizar` / `Recusar`) antes de executar.
   - O `SandboxWorkspace` ou o loop de chat envia a operação ao `/sandbox-gateway`, registra o `SandboxExecutionRecord` no estado/IndexedDB/PostgreSQL e devolve a saída (`role: "tool"`) ao modelo para que ele decida o próximo passo.
4. **Adaptadores Independentes**: no `/sandbox-gateway`, `DaytonaSandboxAdapter`, `E2BSandboxAdapter` e `ModalSandboxAdapter` implementam a mesma interface `SandboxProviderAdapter` usando seus SDKs oficiais, com suporte a abort imediato (`AbortController`) e timer automático de encerramento por ociosidade (`SANDBOX_DEFAULT_IDLE_TIMEOUT_MS`).

---

### 4.5. Persistência Local (IndexedDB), Offline, PWA e Sync PostgreSQL

- **IndexedDB (`src/services/indexedDbStore.ts`)**: armazena conversas, memórias globais, metadados de sandboxes, histórico de execuções e a fila `sync_outbox`.
- **Reconciliação Bidirecional (`src/services/syncEngine.ts`)**: envia mutações enfileiradas para o PostgREST quando há JWT autenticado e rede disponível, reconciliando mensagens sem duplicar e respeitando exclusões pendentes no outbox; reenvia automaticamente ao disparar o evento `online` do navegador.
- **PWA (`vite.config.ts`)**: gera `manifest.webmanifest`, ícones (`any` e `maskable`) e Service Worker Workbox com cache offline de assets estáticos e fontes, mantendo `navigateFallbackDenylist: [/^\/api\//]` para que rotas `/api/auth/*` nunca sejam interceptadas pelo cache de navegação.
- **Backup JSON (`src/utils/backup.ts`)**: permite exportar e importar conversas, memórias, sandboxes e execuções com validação estrutural e limite de segurança por coleção.

---

### 4.6. Controles de Segurança

- **Anti-XSS em Conteúdo Gerado por IA**: `MarkdownRenderer`, `MessageItem`, `ImageLightbox` e `SandboxWorkspace` validam links e mídias via `isSafeMarkdownHref`, `isSafeMediaSrc` e `isSafeCitationUrl`, bloqueando `javascript:`, `vbscript:`, `data:text/html` e `data:image/svg+xml` em `<a>`, `<img>` e `<iframe>` (além de `referrerPolicy="no-referrer"`).
- **Hardening HTTP (`server.ts`)**: `app.disable('x-powered-by')`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: geolocation=(), camera=()` e `Cache-Control: no-store` nas rotas de autenticação, além de limites explícitos nos campos base64url do pacote PQC e tamanho máximo de senha.
- **Proteção de Credenciais**: chaves do OpenAI/API ficam opcionalmente fora do `localStorage` quando `persistApiKey` é desmarcado; chaves do PostgREST/PostgreSQL e tokens de Daytona/E2B/Modal nunca ficam no código do frontend nem são salvos no banco em texto aberto.
- **Segurança no Sandbox Gateway (`sandbox-gateway/src/security.ts`)**: validação canônica POSIX contra *path traversal*, validação de nomes de pacotes (`validatePackageNames`), bloqueio de URLs Git não-HTTPS ou de redes locais/privadas/metadata (`127.0.0.1`, `169.254.*`, RFC1918 — anti-SSRF) e redação automática de segredos em mensagens de erro.

---

## 5. Configuração do Banco de Dados PostgreSQL + PostgREST

1. Crie uma instância **PostgreSQL 15+** (Northflank, Supabase, Neon ou compatível).
2. Execute `/database/schema.sql` no banco. O script é idempotente e configura:
   - Schema isolado `auth_private` (inacessível pela API pública) para hashes de usuários da sincronização.
   - Tabelas `users`, `conversations`, `messages`, `attachments`, `memories`, `summaries`, `sandboxes` e `sandbox_executions` com índices e chaves estrangeiras.
   - Políticas **RLS** (*Row Level Security*) por usuário autenticado em todas as tabelas.
   - Funções RPC `/rpc/register_user` e `/rpc/login_user` gerando JWT HS256 compatível com PostgREST.
3. Defina o segredo JWT no banco:
   ```sql
   ALTER DATABASE openchat SET "app.jwt_secret" TO 'SEU_SEGREDO_ALEATORIO_COM_32_OU_MAIS_CARACTERES';
   ```
4. Suba o serviço **PostgREST** com as variáveis de `/database/postgrest.conf.example` e restrinja os cabeçalhos CORS ao domínio da sua aplicação.

---

## 6. Execução Local, Testes e Produção

### Desenvolvimento e Testes (Raiz do Projeto)

```bash
# Clonar repositório
git clone https://github.com/CRANIUNS/my-openchat.git
cd my-openchat

# Configurar variáveis de ambiente (todas opcionais para execução básica)
cp .env.example .env

# Instalar dependências
npm install

# Executar servidor integrado (Express /api/auth/* + Vite em modo middleware na porta 3000)
npm run dev

# Verificação de tipos TypeScript
npm run lint

# Suíte de testes unitários (PQC ML-KEM/ML-DSA, SSE, busca/XSS, contexto, ferramentas sandbox e backup)
npx tsx --test src/utils/*.test.ts

# Gerar build de produção (dist/)
npm run build

# Executar em produção via Node 22 (serve dist/ + rotas /api/auth/* com bloqueio por senha)
NODE_ENV=production npm start
```

> **Nota sobre deploy com bloqueio por senha**: para que o bloqueio de acesso PQC (`/api/auth/*`) e a verificação de `OPENCHAT_ACCESS_PASSWORD` funcionem em produção, execute o app por meio do servidor Node (`npm start` -> `node server.ts`, ex.: via Docker, Northflank ou VPS Node 22+). O deploy puramente estático via `vercel.json` publica apenas `dist/` sem rotas de backend `/api/auth/*`.

### Docker (Container Único para Produção)

A raiz do projeto inclui `/Dockerfile` (multi-stage `node:22-alpine`) e `/.dockerignore`. A imagem compila o frontend (`dist/`) e executa o servidor Node 22 (`node server.ts`) como usuário não-root `node`, expondo a porta `3000` com `HEALTHCHECK` em `/api/health`.

```bash
# 1. Gerar a imagem (variáveis VITE_* são opcionais no build)
docker build -t openchat:latest .

# Exemplo passando URLs públicas opcionais no build:
# docker build \
#   --build-arg VITE_LLM_API_BASE_URL=https://sua-api.com \
#   --build-arg VITE_SANDBOX_GATEWAY_URL=https://seu-sandbox.com \
#   -t openchat:latest .

# 2. Subir o container definindo a senha mestra via variável de ambiente
docker run -d \
  --name openchat \
  -p 3000:3000 \
  -e OPENCHAT_ACCESS_PASSWORD="sua-senha-forte-aqui" \
  --restart unless-stopped \
  openchat:latest

# Alternativa: definir a senha na primeira abertura pela interface e persistir em volume
docker run -d \
  --name openchat \
  -p 3000:3000 \
  -e OPENCHAT_AUTH_FILE="/app/data/.openchat-auth.json" \
  -v openchat_data:/app/data \
  --restart unless-stopped \
  openchat:latest
```

> Nunca passe `OPENCHAT_ACCESS_PASSWORD` via `--build-arg` nem grave senhas no `Dockerfile`: injete segredos apenas em tempo de execução (`-e` ou painel de segredos do provedor).

### Serviço Sandbox Gateway (`/sandbox-gateway`)

```bash
cd sandbox-gateway
npm install
npm run lint
npm run build
npm start
```

Em ambientes gerenciados como o Northflank, utilize `/sandbox-gateway/Dockerfile` configurando as variáveis de `/sandbox-gateway/.env.example` e apontando o endereço HTTPS resultante em **Configurações → Sandbox / Agente** no OpenChat.

---

## 7. Estado Atual e Limitações

- **Bloqueio de acesso PQC exige backend Node:** as rotas `/api/auth/*` funcionam apenas quando a aplicação é servida via `server.ts` (`npm start` / Docker). Deploy puramente estático (ex.: `vercel.json`) publica somente `dist/` sem proteção por senha server-side.
- **Sandbox Gateway opcional:** o modo Agente / Sandbox requer o microserviço `/sandbox-gateway` em execução com pelo menos um provedor configurado (`DAYTONA_API_KEY`, `E2B_API_KEY` ou `MODAL_TOKEN_ID` + `MODAL_TOKEN_SECRET`).
- **Sincronização PostgreSQL + PostgREST opcional:** sem banco configurado, a aplicação opera localmente no navegador via `IndexedDB` e backup/restauração JSON.
- **Testes automatizados:** as suítes unitárias atuais cobrem os utilitários em `src/utils/*.test.ts`; não há suíte E2E nem pipeline de CI incluído nesta cópia.

---

## 8. Licença

Este projeto é distribuído sob a **MIT License** — consulte [`LICENSE`](LICENSE) para o texto integral (`Copyright (c) 2026 CRANIUNS`).

Ela permite uso pessoal e comercial, modificação, distribuição e sublicenciamento, desde que o aviso de copyright e o texto da licença sejam preservados nas cópias ou partes substanciais do software.


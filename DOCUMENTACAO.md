# Crypto Portfolio Tracker — Documentação Técnica

**Versão do documento:** 1.0
**Versão da aplicação:** 1.0.0
**Última atualização:** 17 de agosto de 2026

---

## Índice

1. [Visão geral](#1-visão-geral)
2. [Arquitetura](#2-arquitetura)
3. [Stack tecnológica](#3-stack-tecnológica)
4. [Modelo de dados](#4-modelo-de-dados)
5. [Referência da API](#5-referência-da-api)
6. [Capacidades da aplicação e suas justificativas](#6-capacidades-da-aplicação-e-suas-justificativas)
7. [Estudo de caso: por que o preço não atualiza a cada segundo](#7-estudo-de-caso-por-que-o-preço-não-atualiza-a-cada-segundo)
8. [Segurança](#8-segurança)
9. [Tratamento de erros](#9-tratamento-de-erros)
10. [Configuração e variáveis de ambiente](#10-configuração-e-variáveis-de-ambiente)
11. [Execução](#11-execução)
12. [Estrutura de diretórios](#12-estrutura-de-diretórios)
13. [Limitações conhecidas](#13-limitações-conhecidas)
14. [Glossário](#14-glossário)

---

## 1. Visão geral

### 1.1 O que a aplicação é

O **Crypto Portfolio Tracker** é uma aplicação web de acompanhamento de posições em criptomoedas. O usuário registra quanto possui de cada ativo e a aplicação calcula, em cima de cotações de mercado, o valor atual da carteira e o resultado (lucro ou prejuízo) de cada posição.

O produto responde a três perguntas:

| Pergunta | Onde é respondida |
|---|---|
| Quanto eu tenho de cada moeda? | Tabela de ativos (`AssetTable`) |
| Quanto isso vale agora? | Card de resumo (`PortfolioCard`) e coluna "Valor atual" |
| Estou ganhando ou perdendo? | Colunas "Lucro/Prejuízo" e "Variação %" |

### 1.2 O que a aplicação **não** é

> **A aplicação não realiza compra, venda, depósito, saque, transferência ou qualquer movimentação real de criptomoedas.** Não há integração com exchange, custódia de chaves privadas, endereços de carteira ou processamento de pagamento.

Essa delimitação é deliberada e tem consequências diretas de arquitetura, documentadas ao longo deste texto:

- Não existe integração com corretora, nem chave de API de exchange armazenada.
- O relacionamento com o mercado é **somente leitura** (`GET` na CoinGecko).
- Um erro no cálculo tem impacto informativo, não financeiro — o que justifica a tolerância a preços temporariamente indisponíveis descrita na [seção 6.9](#69-degradação-graciosa-quando-a-cotação-falha).

### 1.3 Público-alvo deste documento

Desenvolvedores que vão manter, estender ou avaliar o projeto. O documento assume familiaridade com HTTP, SQL e JavaScript/Python, mas explica **todas** as decisões de projeto — a intenção é que nenhuma escolha pareça arbitrária.

---

## 2. Arquitetura

### 2.1 Visão em camadas

```mermaid
flowchart TB
    subgraph Browser["Navegador"]
        R["React 18 + TypeScript<br/>SPA servida como estáticos"]
    end

    subgraph Server["Servidor de aplicação"]
        F["FastAPI<br/>routers → services → models"]
    end

    subgraph Data["Persistência"]
        P[("PostgreSQL 16<br/>users · portfolio_assets")]
    end

    subgraph External["Terceiros"]
        C["CoinGecko API v3<br/>/search · /simple/price"]
    end

    R -->|"HTTPS · JSON · Authorization: Bearer"| F
    F -->|"SQLAlchemy 2.0 (síncrono)"| P
    F -->|"httpx (assíncrono) + cache TTL 30s"| C
    C -.->|"nunca acessada diretamente"| R

    style C fill:#1f2937,stroke:#4f8cff,color:#f2f5f9
    style R fill:#1f2937,stroke:#4f8cff,color:#f2f5f9
    style F fill:#1f2937,stroke:#4f8cff,color:#f2f5f9
    style P fill:#1f2937,stroke:#4f8cff,color:#f2f5f9
```

A linha tracejada é a regra mais importante da arquitetura: **o frontend nunca fala com a CoinGecko**. A justificativa completa está na [seção 6.4](#64-proxy-de-mercado-o-navegador-nunca-fala-com-a-coingecko).

### 2.2 Organização em três camadas no backend

O backend segue uma separação estrita de responsabilidades. Cada camada só conhece a camada imediatamente abaixo:

| Camada | Diretório | Responsabilidade | Proibido |
|---|---|---|---|
| **Roteamento** | `app/routers/` | Traduzir HTTP ↔ domínio: extrair parâmetros, escolher status code, montar `HTTPException` | Conter regra de negócio ou SQL |
| **Serviço** | `app/services/` | Regra de negócio, cálculo financeiro, integração externa | Conhecer `Request`, `Response` ou status HTTP |
| **Modelo** | `app/models/` | Mapeamento objeto-relacional e integridade | Conhecer HTTP ou a CoinGecko |
| **Contrato** | `app/schemas/` | Validação de entrada e forma da saída (Pydantic) | Conter lógica de negócio |

**Por que essa rigidez:** os serviços levantam exceções de domínio (`AuthError`, `PortfolioError`, `CoinGeckoServiceError`) que não sabem nada de HTTP. Quem traduz cada exceção em um status code é o router. Isso permite reusar `portfolio_service` a partir de um comando CLI, de um worker ou de um teste sem arrastar o FastAPI junto — e mantém a decisão "isso é 400 ou 503?" em um único lugar por rota.

Exemplo concreto dessa tradução, em [`app/routers/portfolio.py:33`](backend/app/routers/portfolio.py:33):

```python
try:
    asset = await add_asset(db, current_user, payload)
except PortfolioError as exc:                    # erro do usuário  → 400
    raise HTTPException(status_code=400, detail=str(exc)) from exc
except CoinGeckoServiceError as exc:             # erro de terceiro → 503
    raise HTTPException(status_code=503, detail=str(exc)) from exc
```

### 2.3 Fluxo completo de uma requisição

Percurso de `GET /api/portfolio`, a rota mais representativa do sistema:

```mermaid
sequenceDiagram
    participant U as Navegador
    participant H as usePortfolio (hook)
    participant A as Axios (api.ts)
    participant R as routers/portfolio.py
    participant D as dependencies/auth.py
    participant S as portfolio_service.py
    participant G as coingecko_service.py
    participant K as TTLCache
    participant DB as PostgreSQL
    participant CG as CoinGecko

    H->>A: fetchPortfolio()
    A->>A: interceptor injeta Bearer <token>
    A->>R: GET /api/portfolio
    R->>D: Depends(get_current_user)
    D->>D: decode_access_token(jwt)
    D->>DB: SELECT * FROM users WHERE id = sub
    DB-->>D: User
    D-->>R: User autenticado
    R->>S: build_portfolio_summary(db, user)
    S->>DB: SELECT * FROM portfolio_assets WHERE user_id = ?
    DB-->>S: [PortfolioAsset]
    S->>G: get_prices([coin_ids])
    G->>K: get("prices:bitcoin,ethereum")
    alt Cache válido (< 30s)
        K-->>G: {CoinPrice}
    else Cache expirado ou vazio
        G->>CG: GET /simple/price?ids=...&vs_currencies=usd,brl
        CG-->>G: JSON
        G->>K: set(chave, valor, ttl=30s)
    end
    G-->>S: {coin_id: CoinPrice}
    S->>S: calcula investido, atual, P/L, %
    S-->>R: PortfolioSummary
    R-->>A: 200 JSON
    A-->>H: PortfolioSummary
    H-->>U: re-render
```

O ponto a observar é o bloco `alt`: **duas de cada três requisições do dashboard nunca chegam à CoinGecko**. Esse é o mecanismo detalhado na [seção 7](#7-estudo-de-caso-por-que-o-preço-não-atualiza-a-cada-segundo).

### 2.4 Princípio: cálculo financeiro só existe no backend

Todo número monetário exibido na tela é calculado em [`portfolio_service.py`](backend/app/services/portfolio_service.py) e chega pronto ao frontend. O React **não faz uma única multiplicação** — apenas formata.

Evidência no código: em [`AssetTable.tsx:67`](frontend/src/components/AssetTable/AssetTable.tsx:67) a célula "Valor investido" é `{formatCurrency(asset.invested_value)}`, não `{formatCurrency(asset.quantity * asset.average_buy_price)}`.

**Justificativa:**

1. **Fonte única de verdade.** Se a fórmula de lucro mudar (ex.: passar a descontar taxas), muda em um arquivo, não em quatro componentes.
2. **Consistência entre clientes.** Um app mobile futuro consumindo a mesma API mostra exatamente os mesmos números, sem reimplementar a regra.
3. **Precisão.** O JavaScript só tem `double` (IEEE-754); a aritmética de dinheiro é mais controlável em Python, onde há caminho de migração para `Decimal` (ver [seção 13](#13-limitações-conhecidas)).
4. **Auditabilidade.** Um cálculo errado tem um único suspeito.

---

## 3. Stack tecnológica

Cada item abaixo responde a três perguntas: **o que é**, **onde foi usado neste projeto** e **por que foi escolhido**.

### 3.1 Frontend

#### React 18.3 + TypeScript 5.5

- **Onde:** toda a interface, em `frontend/src/`. Componentes funcionais, sem classes; estado por hooks.
- **Por quê:** o dashboard é uma tela cujo conteúdo muda sozinho a cada 10 segundos. O modelo declarativo do React resolve isso naturalmente — o hook atualiza o estado e o React reconcilia só o que mudou. Fazer o mesmo com manipulação manual do DOM exigiria rastrear cada célula da tabela.
- **TypeScript:** os tipos em `src/types/` são o espelho exato dos schemas Pydantic do backend. `PortfolioAssetWithMarketData` declara `current_price: number | null` — e o `null` obriga o compilador a exigir tratamento do caso "cotação indisponível" em todos os pontos de exibição. É a [degradação graciosa](#69-degradação-graciosa-quando-a-cotação-falha) imposta pelo tipo, não pela disciplina do desenvolvedor.

#### Vite 5.4

- **Onde:** build e servidor de desenvolvimento. Configuração em [`vite.config.ts`](frontend/vite.config.ts).
- **Por quê:** dev server com HMR quase instantâneo (usa ESM nativo em desenvolvimento) e build de produção via Rollup. Substitui a combinação Webpack + Babel com configuração praticamente zero.
- **Detalhe relevante:** o Vite injeta variáveis `VITE_*` **em tempo de build**, não em runtime. Por isso o [`Dockerfile`](frontend/Dockerfile) do frontend recebe `VITE_API_BASE_URL` como `ARG` e não como variável de ambiente do contêiner final — trocar a URL da API exige rebuild da imagem. É uma consequência da ferramenta que precisa estar documentada para quem for fazer deploy.

#### React Router 6.26

- **Onde:** [`App.tsx`](frontend/src/App.tsx) define quatro rotas; `BrowserRouter` monta em [`main.tsx`](frontend/src/main.tsx).
- **Por quê:** navegação client-side sem recarregar a página, preservando o estado do `AuthContext` entre telas.
- **Como foi usado:** as rotas `/` e `*` fazem `<Navigate to="/dashboard" replace />`. O `replace` evita empilhar entradas no histórico — sem ele, o botão "voltar" ficaria preso em um laço de redirecionamentos.

#### Axios 1.7

- **Onde:** [`services/api.ts`](frontend/src/services/api.ts) cria uma instância única; os três serviços (`authService`, `cryptoService`, `portfolioService`) a consomem.
- **Por quê:** o recurso decisivo são os **interceptors**. Com `fetch` nativo, cada chamada precisaria anexar manualmente o header `Authorization` e tratar o 401. Com Axios isso é declarado uma vez:

```ts
// Toda requisição sai autenticada, sem que nenhum serviço precise saber disso
api.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token && config.headers) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Toda resposta 401 limpa a sessão local, em um único lugar
api.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    if (error.response?.status === 401) clearStoredToken();
    return Promise.reject(error);
  }
);
```

  O resultado é que `portfolioService.ts` tem 17 linhas e nenhuma menção a token.

#### CSS puro com design tokens

- **Onde:** [`index.css`](frontend/src/index.css) define as variáveis; cada componente tem seu `.css` ao lado do `.tsx`.
- **Por quê:** a paleta inteira (fundo, superfícies, verde de lucro, vermelho de prejuízo, raios de borda, sombra) vive em `:root` como *custom properties*. Trocar o tema é editar um bloco. Não há framework CSS — para uma aplicação de cinco telas, o custo de aprendizado e o peso de bundle de um Tailwind ou Material UI não se pagam.
- **Convenção:** nomes em BEM (`portfolio-card__value`, `add-asset-modal__mode-option.is-active`), o que dá escopo por convenção sem precisar de CSS Modules.

#### Recharts 2.12

- **Status:** declarado em [`package.json`](frontend/package.json), **ainda não importado por nenhum componente**.
- **Motivo:** a dependência foi provisionada para os gráficos de evolução do portfólio previstos no roadmap. Está documentado aqui explicitamente para que ninguém o confunda com código morto acidental — mas, enquanto não houver uso, ele adiciona peso ao `node_modules` sem entrar no bundle final (o Vite faz *tree shaking* do que não é importado).

### 3.2 Backend

#### Python 3.12 + FastAPI 0.115

- **Onde:** todo o backend, em `backend/app/`.
- **Por que FastAPI:**
  1. **Assincronismo real.** A rota `GET /api/portfolio` passa a maior parte do tempo esperando I/O de rede (CoinGecko). Com `async def`, o processo atende outras requisições durante essa espera. Em um framework síncrono, cada requisição bloquearia um worker por até 8 segundos (o timeout configurado).
  2. **Validação integrada ao tipo.** A anotação `query: str = Query(min_length=1, max_length=100)` em [`routers/crypto.py:13`](backend/app/routers/crypto.py:13) já é validação, documentação e conversão. Uma query vazia é rejeitada com 422 antes de qualquer código do projeto rodar.
  3. **Documentação automática.** `/docs` (Swagger UI) e `/redoc` são gerados a partir dos schemas, sempre em sincronia com o código.
- **Uso híbrido sync/async — decisão consciente:** rotas que só tocam o banco são `def` (síncronas, ex.: `delete_asset`); rotas que fazem I/O de rede são `async def` (ex.: `get_portfolio`, `create_asset`). O FastAPI executa funções `def` em um *threadpool*, então nada bloqueia o event loop. Como o SQLAlchemy aqui é síncrono, declarar as rotas de banco como `async` seria pior: bloquearia o loop de verdade.

#### Pydantic 2.9 + Pydantic Settings 2.5

- **Onde:** `app/schemas/` (contratos da API) e [`core/config.py`](backend/app/core/config.py) (configuração).
- **Por quê — validação:** as regras de negócio de entrada são declarativas e ficam junto do dado. O caso mais expressivo está em [`schemas/portfolio.py:34`](backend/app/schemas/portfolio.py:34):

```python
@model_validator(mode="after")
def exactly_one_input_provided(self) -> "PortfolioAssetCreate":
    provided = [v for v in (self.quantity, self.invested_amount) if v is not None]
    if len(provided) != 1:
        raise ValueError("Informe a quantidade comprada OU o valor investido, não os dois.")
    return self
```

  A regra "quantidade **ou** valor investido, nunca ambos" é garantida no contrato. `portfolio_service.add_asset` pode então escrever `payload.quantity if payload.quantity is not None else payload.invested_amount / current_price` sem checar o caso impossível — a validação já o eliminou.

- **Por quê — configuração:** `BaseSettings` lê variáveis de ambiente e `.env` com tipagem. `access_token_expire_minutes: int = 60` chega como `int`, não como a string `"60"`. Erros de configuração aparecem no *startup*, não em produção às três da manhã.
- **Detalhe:** `get_settings()` é decorado com `@lru_cache`, então o `.env` é lido uma vez por processo.

#### SQLAlchemy 2.0

- **Onde:** [`core/database.py`](backend/app/core/database.py) (engine/sessão) e `app/models/`.
- **Por quê:** ORM maduro, com a sintaxe tipada moderna (`Mapped[str]`, `mapped_column`) que dá autocomplete e checagem estática nos modelos.
- **`pool_pre_ping=True`:** antes de reutilizar uma conexão do pool, o SQLAlchemy emite um `SELECT 1`. Sem isso, uma conexão derrubada pelo Postgres ou por um firewall ocioso volta do pool "morta" e falha a primeira query. Em ambiente Docker, onde o `db` pode reiniciar independentemente do `backend`, isso é a diferença entre um *hiccup* invisível e um 500.
- **Sessão por requisição:** `get_db()` é um gerador com `try/finally` — o FastAPI o injeta como dependência, e a sessão é fechada ao fim da requisição mesmo em caso de exceção.

#### python-jose 3.3 (JWT) + passlib/bcrypt

- **Onde:** [`core/security.py`](backend/app/core/security.py) — quatro funções, nada além.
- **JWT (HS256):** o token carrega `sub` (id do usuário) e `exp`. É **stateless**: não há tabela de sessões, e validar um token é uma verificação de assinatura local, sem ida ao banco. Consequência documentada: não existe *logout* server-side — invalidar um token antes do vencimento exigiria uma blacklist.
- **bcrypt:** a senha nunca é armazenada; grava-se apenas `password_hash`. O bcrypt é deliberadamente lento e usa *salt* por hash, o que torna ataques de dicionário e *rainbow tables* impraticáveis.
- **Por que `passlib` com `deprecated="auto"`:** a configuração `CryptContext(schemes=["bcrypt"], deprecated="auto")` prepara a migração de algoritmo. Se um dia o esquema mudar, hashes antigos continuam validando e podem ser reescritos no próximo login bem-sucedido.

#### httpx 0.27

- **Onde:** [`services/coingecko_service.py`](backend/app/services/coingecko_service.py), único ponto de saída HTTP da aplicação.
- **Por quê:** é o cliente HTTP assíncrono equivalente ao `requests`, necessário para que as rotas `async` realmente liberem o event loop durante a chamada externa. O `requests` é síncrono e anularia o benefício.
- **Timeout explícito de 8 s** (`_REQUEST_TIMEOUT_SECONDS`): sem timeout, uma CoinGecko lenta prenderia requisições indefinidamente até esgotar o pool de conexões — uma indisponibilidade de terceiro viraria uma queda do nosso serviço. Oito segundos é folgado o bastante para uma chamada normal (tipicamente < 500 ms) e curto o bastante para o usuário receber um erro em vez de uma tela travada.

#### Uvicorn 0.30

- **Onde:** `CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]`.
- **Por quê:** servidor ASGI necessário para executar FastAPI. `--host 0.0.0.0` é obrigatório dentro de contêiner: ligado a `127.0.0.1`, o processo não seria alcançável de fora do contêiner.

### 3.3 Banco de dados — PostgreSQL 16

- **Por que relacional:** os dados são fortemente estruturados e relacionados (um usuário, N ativos), e a integridade referencial importa — remover um usuário não pode deixar ativos órfãos. Isso é uma linha de `ForeignKey(..., ondelete="CASCADE")`, não código de aplicação.
- **Por que PostgreSQL e não SQLite:** `NUMERIC` de precisão arbitrária nativo (essencial para quantidades de cripto), concorrência de escrita real e paridade com produção.
- **Imagem `postgres:16-alpine`:** base Alpine, imagem pequena.
- **Healthcheck:** o [`docker-compose.yml`](docker-compose.yml) roda `pg_isready` a cada 5 s, e o serviço `backend` declara `depends_on: db: condition: service_healthy`. Sem isso, o backend subiria antes do Postgres aceitar conexões e falharia no `create_all` do *startup*.

### 3.4 Infraestrutura — Docker e Docker Compose

Três serviços, um comando (`docker compose up --build`):

| Serviço | Imagem base | Porta | Papel |
|---|---|---|---|
| `db` | `postgres:16-alpine` | 5432 | Persistência (volume nomeado `postgres_data`) |
| `backend` | `python:3.12-slim` | 8000 | API FastAPI/Uvicorn |
| `frontend` | `node:20-alpine` | 5173 | Estáticos do build Vite, servidos por `serve` |

**Build multi-estágio do frontend** ([`frontend/Dockerfile`](frontend/Dockerfile)): o primeiro estágio instala o `node_modules` inteiro e roda `npm run build`; o segundo copia **apenas** o diretório `dist/`. A imagem final não contém código-fonte, dependências de desenvolvimento nem o compilador TypeScript — só HTML, CSS e JS estáticos, servidos com `serve -s` (modo SPA, que redireciona qualquer rota para `index.html` para que o React Router funcione ao recarregar a página em `/dashboard`).

**`restart: unless-stopped`** nos três serviços: reinício automático em caso de falha, sem ressuscitar contêineres que o operador parou de propósito.

**Volume nomeado `postgres_data`:** os dados sobrevivem a `docker compose down`. Só são apagados com `down -v`.

---

## 4. Modelo de dados

```mermaid
erDiagram
    users ||--o{ portfolio_assets : possui

    users {
        int id PK
        varchar(120) name
        varchar(255) email UK "índice único"
        varchar(255) password_hash "bcrypt"
        timestamptz created_at "server_default now()"
    }

    portfolio_assets {
        int id PK
        int user_id FK "ON DELETE CASCADE, indexado"
        varchar(100) coin_id "id CoinGecko, indexado"
        varchar(20) symbol "ticker exibido"
        varchar(120) name "nome exibido"
        numeric_24_8 quantity
        numeric_24_8 average_buy_price "em BRL"
        timestamptz created_at
        timestamptz updated_at "onupdate now()"
    }
```

### 4.1 Decisões de modelagem

**`coin_id` é o identificador canônico, nunca o `symbol`.**
O comentário em [`models/portfolio.py:15`](backend/app/models/portfolio.py:15) registra a regra: `# CoinGecko coin id (e.g. "bitcoin"), the canonical identifier - never the ticker symbol.`
**Justificativa:** tickers colidem. Existem dezenas de tokens listados como `BTC`, `ETH` ou `UNI` em redes diferentes. O `coin_id` da CoinGecko (`bitcoin`, `wrapped-bitcoin`) é único e estável. Buscar cotação por ticker traria o preço do token errado — uma falha silenciosa e de correção difícil. `symbol` e `name` existem exclusivamente para exibição.

**`NUMERIC(24, 8)` para `quantity` e `average_buy_price`.**
- **8 casas decimais:** é a precisão do satoshi (0,00000001 BTC), o menor incremento da maior criptomoeda. Menos casas truncariam posições pequenas.
- **24 dígitos totais:** cabem 16 dígitos inteiros, suficiente para tokens de baixíssimo valor unitário mantidos em quantidades enormes (memecoins na casa dos trilhões de unidades).
- **`NUMERIC` e não `FLOAT`:** ponto flutuante binário não representa decimais exatamente; `0.1 + 0.2 ≠ 0.3`. Em uma coluna de dinheiro isso vira divergência acumulada. O `NUMERIC` é decimal exato no armazenamento.

**Desnormalização deliberada de `symbol` e `name`.**
Ambos poderiam ser buscados na CoinGecko a cada exibição. São gravados junto do ativo porque: (a) a tabela renderiza mesmo com a CoinGecko fora do ar; (b) evita N chamadas externas só para escrever "Bitcoin" na tela; (c) o nome exibido fica congelado no que o usuário viu ao cadastrar.

**`ondelete="CASCADE"` + `cascade="all, delete-orphan"`.**
A regra é declarada nas duas pontas: no banco (`ForeignKey`, garantia física) e no ORM (`relationship`, garantia em memória). Remover um usuário remove seus ativos, sem código de limpeza manual e sem chance de registro órfão.

**`updated_at` com `onupdate=func.now()`.**
Gerado pelo banco, não pela aplicação — imune a relógio dessincronizado entre réplicas do backend.

**Sem tabela de transações.**
A v1 armazena o **estado atual** da posição, não seu histórico. A consequência funcional está descrita na [seção 6.6](#66-preço-médio-derivado-da-cotação-no-momento-do-cadastro).

---

## 5. Referência da API

Base: `http://localhost:8000`. Todo corpo é JSON. Erros seguem sempre o formato `{"detail": "mensagem em português"}`.

### 5.1 Autenticação

#### `POST /api/auth/register` — 🔓 pública

```json
{ "name": "Ana", "email": "ana@example.com", "password": "senha1234" }
```

| Campo | Regra |
|---|---|
| `name` | 1–120 caracteres |
| `email` | formato validado por `EmailStr` (email-validator) |
| `password` | 8–128 caracteres |

**201** → `{ "access_token": "...", "token_type": "bearer", "user": { "id": 1, "name": "Ana", "email": "...", "created_at": "..." } }`
**400** → e-mail já cadastrado · **422** → falha de validação

> O registro já devolve um token válido: o usuário entra direto no dashboard sem passar pela tela de login. Ver [seção 6.1](#61-cadastro-e-autenticação).

#### `POST /api/auth/login` — 🔓 pública

```json
{ "email": "ana@example.com", "password": "senha1234" }
```

**200** → mesmo corpo do registro · **401** → `"E-mail ou senha inválidos."`

> A mensagem é idêntica para e-mail inexistente e senha errada — decisão de segurança explicada na [seção 8.4](#84-mensagens-de-erro-que-não-vazam-informação).

#### `GET /api/auth/me` — 🔒 requer token

**200** → objeto `User` · **401** → token ausente, inválido ou expirado

> Usada no *boot* do frontend para reidratar a sessão. Ver [seção 6.2](#62-sessão-persistente-entre-recarregamentos).

### 5.2 Portfólio — 🔒 todas requerem token

#### `GET /api/portfolio`

Endpoint central da aplicação. Retorna a carteira com cotações e cálculos prontos.

```json
{
  "total_current_value": 3820.50,
  "total_invested": 3500.00,
  "total_profit_loss": 320.50,
  "total_profit_loss_percent": 9.16,
  "prices_expire_in_seconds": 21.4,
  "assets": [
    {
      "id": 1,
      "coin_id": "bitcoin",
      "symbol": "BTC",
      "name": "Bitcoin",
      "quantity": 0.015,
      "average_buy_price": 233333.33,
      "current_price": 254700.00,
      "invested_value": 3500.00,
      "current_value": 3820.50,
      "profit_loss": 320.50,
      "profit_loss_percent": 9.16,
      "price_unavailable": false
    }
  ]
}
```

Quando a cotação de um ativo não pôde ser obtida, o objeto vem com `price_unavailable: true` e `current_price`, `current_value`, `profit_loss` e `profit_loss_percent` em `null` — **a requisição continua sendo 200**. Ver [seção 6.9](#69-degradação-graciosa-quando-a-cotação-falha).

#### `POST /api/portfolio/assets`

```json
{ "coin_id": "bitcoin", "symbol": "btc", "name": "Bitcoin", "quantity": 0.015 }
```

ou, alternativamente:

```json
{ "coin_id": "bitcoin", "symbol": "btc", "name": "Bitcoin", "invested_amount": 3500 }
```

**Regra de contrato:** exatamente **um** entre `quantity` e `invested_amount`. Enviar os dois, ou nenhum, resulta em 422.

**201** → ativo criado · **400** → cotação não encontrada para o `coin_id` · **503** → CoinGecko indisponível · **422** → violação da regra acima

> Por que a criação depende da CoinGecko e por que isso justifica um 503: [seção 6.5](#65-cadastro-por-quantidade-ou-por-valor-investido).

#### `DELETE /api/portfolio/assets/{asset_id}`

**204** → removido · **404** → `"Ativo não encontrado no seu portfólio."`

> O filtro da query é `id == asset_id AND user_id == current_user.id`. Um ativo de outro usuário retorna 404, não 403 — ver [seção 8.3](#83-isolamento-entre-usuários).

### 5.3 Criptomoedas — 🔒 todas requerem token

#### `GET /api/crypto/search?query=bit`

Proxy da busca da CoinGecko, normalizado e limitado a **20 resultados**.

**200** → `[{ "id": "bitcoin", "name": "Bitcoin", "symbol": "btc", "image": "https://..." }]`
**503** → CoinGecko indisponível · **422** → `query` vazia ou > 100 caracteres

#### `GET /api/crypto/prices?ids=bitcoin,ethereum`

**200** → `{ "bitcoin": { "usd": 65000.0, "brl": 354000.0 }, ... }`
**400** → lista de ids vazia após o *split* · **503** → CoinGecko indisponível

> **Nota de manutenção:** este endpoint existe e funciona, e há um cliente correspondente em [`cryptoService.ts:11`](frontend/src/services/cryptoService.ts:11), mas **nenhum componente da interface atual o chama** — o dashboard obtém preços já embutidos em `GET /api/portfolio`, que é uma requisição em vez de duas. O endpoint permanece como parte pública da API para consumidores externos e para os gráficos previstos no roadmap.

### 5.4 Operacional

#### `GET /health` — 🔓 pública

**200** → `{"status": "ok"}`

Endpoint sem autenticação e sem acesso a banco, destinado a *liveness probe* de orquestrador (Kubernetes, ECS, Docker healthcheck). Ver [seção 6.14](#614-endpoint-de-health-check).

---

## 6. Capacidades da aplicação e suas justificativas

Esta é a seção central do documento. Cada capacidade é descrita em quatro partes: **o que faz**, **como foi implementada**, **por que foi feita assim** e **qual o limite conhecido**.

### 6.1 Cadastro e autenticação

**O que faz.** Permite criar conta com nome, e-mail e senha, e entrar com e-mail e senha. Após qualquer das duas ações, o usuário é levado direto ao dashboard.

**Como foi implementado.** [`services/auth_service.py`](backend/app/services/auth_service.py) concentra três funções: `register_user`, `authenticate_user` e `issue_token_for_user`. A senha passa por `hash_password` (bcrypt) e só o hash é gravado. O token JWT contém `{"sub": str(user.id), "exp": agora + 60min}`.

**Por que assim.**
- **JWT em vez de sessão em servidor:** validar um token é verificar uma assinatura HMAC localmente — não há tabela de sessões, não há consulta a Redis, e a API é horizontalmente escalável sem *sticky sessions*. Para uma aplicação sem operações destrutivas de alto valor, a simplicidade compensa a ausência de revogação imediata.
- **Registro devolve token:** exigir que o usuário recém-cadastrado faça login em seguida é atrito puro. Ele acabou de provar quem é ao definir a senha.
- **Expiração de 60 minutos:** compromisso entre segurança (janela curta caso o token vaze) e conveniência (não expulsar o usuário no meio do uso). Sem *refresh token*, ao fim de 60 minutos o próximo request retorna 401, o interceptor do Axios limpa o `localStorage` e o `ProtectedRoute` redireciona para `/login`.

**Limite.** Não existe logout no servidor: um token roubado permanece válido até `exp`. Não há recuperação de senha, verificação de e-mail nem rate limiting no login.

### 6.2 Sessão persistente entre recarregamentos

**O que faz.** Fechar a aba e voltar depois mantém o usuário logado, sem digitar a senha de novo.

**Como foi implementado.** O token vive no `localStorage` sob a chave `crypto_portfolio_token`. No *mount* do `AuthProvider` ([`AuthContext.tsx:22`](frontend/src/contexts/AuthContext.tsx:22)):

```ts
const token = getStoredToken();
if (!token) { setIsLoading(false); return; }

fetchCurrentUser()                       // GET /api/auth/me
  .then(setUser)
  .catch(() => { clearStoredToken(); setUser(null); })
  .finally(() => setIsLoading(false));
```

**Por que assim.** O passo crítico é **não confiar no token armazenado**. A aplicação não decodifica o JWT no cliente para extrair o usuário; ela pergunta ao servidor com `GET /api/auth/me`. Um token expirado, adulterado ou pertencente a um usuário já removido devolve 401, e o `catch` limpa a sessão. Isso elimina a classe inteira de bugs em que a interface exibe "Olá, Ana" a partir de um token que o backend recusaria.

O estado `isLoading` existe para cobrir a janela em que esse `GET` está em voo: sem ele, o `ProtectedRoute` veria `isAuthenticated === false` no primeiro render e mandaria para `/login` um usuário que está autenticado — um flash de redirecionamento indevido a cada F5.

**Limite.** `localStorage` é acessível a JavaScript e, portanto, exposto a XSS. Ver a análise em [seção 8.2](#82-armazenamento-do-token).

### 6.3 Rotas protegidas

**O que faz.** `/dashboard` só renderiza para quem está autenticado.

**Como foi implementado.** O componente [`ProtectedRoute`](frontend/src/components/ProtectedRoute/ProtectedRoute.tsx) envolve a rota e faz três verificações em ordem: carregando → mostra "Carregando..."; não autenticado → `<Navigate to="/login" replace />`; autenticado → renderiza os filhos.

**Por que assim.** Padrão de *guard* declarativo: a proteção é visível na definição da rota em `App.tsx`, não escondida dentro do componente da página. Adicionar uma nova tela protegida é envolvê-la no mesmo componente.

**Ponto essencial:** esta é uma proteção de **experiência**, não de segurança. Qualquer pessoa pode alterar o JavaScript no navegador e forçar a renderização do dashboard — e verá uma tela vazia, porque a API responderá 401 a toda chamada. **A segurança real está exclusivamente no `Depends(get_current_user)` do backend.** O `ProtectedRoute` existe para evitar que um usuário deslogado veja uma tela quebrada.

### 6.4 Proxy de mercado: o navegador nunca fala com a CoinGecko

**O que faz.** Toda busca e toda cotação passam pelo backend. O código do frontend não contém a URL da CoinGecko.

**Como foi implementado.** [`coingecko_service.py`](backend/app/services/coingecko_service.py) é o único módulo que faz requisições externas. Os routers chamam o serviço; nunca a API.

**Por que assim — cinco razões independentes:**

1. **Limite de requisições por IP.** A CoinGecko limita requisições por endereço de origem. Se cada navegador chamasse direto, o limite seria consumido de forma imprevisível e um usuário ativo poderia derrubar a experiência de outro. Centralizando, o consumo é **controlado, medido e cacheável** — é o que torna possível a economia de 66% descrita na [seção 7](#7-estudo-de-caso-por-que-o-preço-não-atualiza-a-cada-segundo).
2. **Segredos.** Hoje a API pública é usada sem chave. No momento em que uma chave de plano pago for adicionada, ela entra em `settings` no servidor. Se o navegador chamasse direto, a chave estaria no bundle JavaScript — ou seja, pública.
3. **Contrato estável.** A resposta da CoinGecko é normalizada nos nossos schemas (`CoinSearchResult`, `CoinPrice`). Se a CoinGecko renomear um campo ou for substituída por outro provedor, muda-se um arquivo do backend e **nenhuma linha do frontend**.
4. **Tratamento de erro uniforme.** Timeout, 429, 5xx e JSON inválido são convertidos em uma única `CoinGeckoServiceError` com mensagem em português. O frontend trata um formato de erro, não quatro.
5. **CORS.** Depender da política de CORS de um terceiro é depender de algo que ele pode mudar sem aviso.

**Reforço:** os dois endpoints de cripto exigem autenticação (`Depends(get_current_user)` em [`routers/crypto.py:14`](backend/app/routers/crypto.py:14)), inclusive a busca — que não lê dado nenhum do usuário. **Justificativa:** sem isso, a API seria um proxy aberto da CoinGecko. Qualquer pessoa poderia apontar um script para `/api/crypto/search` e consumir nosso limite de requisições, degradando o serviço para os usuários reais. O `_current_user` com *underscore* sinaliza que o valor não é usado — a dependência existe pelo efeito colateral de barrar anônimos.

### 6.5 Cadastro por quantidade ou por valor investido

**O que faz.** Ao adicionar um ativo, o usuário escolhe entre dois modos:
- **"Quantidade comprada"** — informa `0,015` BTC, e o sistema calcula quanto isso vale.
- **"Valor investido (R$)"** — informa `R$ 1.000`, e o sistema calcula quantas unidades isso compra.

**Como foi implementado.** Alternador de modo no [`AddAssetModal`](frontend/src/components/AddAssetModal/AddAssetModal.tsx) monta o payload com um dos dois campos. O `model_validator` do Pydantic garante a exclusividade. O serviço deriva o campo ausente ([`portfolio_service.py:31`](backend/app/services/portfolio_service.py:31)):

```python
current_price = price.brl
quantity = payload.quantity if payload.quantity is not None else payload.invested_amount / current_price
```

**Por que assim.** As duas formas correspondem a como as pessoas de fato pensam sobre cripto. Quem transferiu de uma exchange sabe a quantidade exata ("tenho 0,0152 BTC"); quem fez um aporte sabe o valor ("botei mil reais"). Obrigar a conversão manual empurraria o usuário para uma calculadora e para erros de arredondamento — e a conversão precisa é justamente o que o sistema já tem em mãos.

A escolha de modelar como **XOR no contrato** (em vez de aceitar ambos e conferir a coerência) elimina uma classe de ambiguidade: nunca existe um par (quantidade, valor) inconsistente para reconciliar.

**Por que a operação exige a CoinGecko.** Sem cotação não é possível derivar nem o valor investido nem a quantidade, e gravar um ativo com preço médio zero corromperia todos os cálculos futuros do usuário. Por isso, ao contrário da leitura do portfólio, **a criação falha explicitamente com 503** quando a CoinGecko está fora. Falhar visivelmente é melhor que gravar um dado que o usuário não tem como corrigir depois — a interface não oferece edição de ativo.

### 6.6 Preço médio derivado da cotação no momento do cadastro

**O que faz.** O `average_buy_price` gravado é sempre a cotação em BRL no instante em que o ativo é adicionado.

**Como foi implementado.** [`portfolio_service.add_asset`](backend/app/services/portfolio_service.py:18) busca `get_prices([coin_id])` e usa `price.brl` como preço médio, independentemente do modo de entrada escolhido.

**Por que assim.** É a consequência direta de não haver histórico de transações. O modelo de dados guarda a posição atual, não a linha do tempo de compras. Registrar "como se comprado agora" é o único comportamento internamente consistente sem essa tabela — e é a semântica correta para o caso de uso principal: acompanhar a partir de hoje.

**Limite — precisa ser comunicado ao usuário.** Quem comprou Bitcoin há dois anos e cadastra hoje **não** verá o lucro histórico real: verá a variação desde o cadastro. O `docstring` do `add_asset` registra a decisão, e os textos de ajuda do modal ("Buscamos a cotação atual e calculamos...") deixam o comportamento visível na interface. Preço médio informado manualmente e histórico de transações estão no roadmap.

### 6.7 Busca de criptomoedas com debounce

**O que faz.** Digitar no campo de busca lista moedas com ícone, nome e ticker.

**Como foi implementado.** [`CryptoSearch`](frontend/src/components/CryptoSearch/CryptoSearch.tsx) usa o hook [`useDebouncedValue`](frontend/src/hooks/useDebouncedValue.ts) com `SEARCH_DEBOUNCE_MS = 400`. O `useEffect` reage apenas ao valor **debounced**.

**Por que 400 ms.** Sem debounce, cada tecla dispara uma requisição. Digitar "bitcoin" (7 caracteres) geraria 7 chamadas, das quais 6 seriam descartadas pelo próprio usuário ao continuar digitando. Com 400 ms, digitação contínua produz **uma** requisição, disparada quando a pessoa faz uma pausa.

O valor é o ponto de equilíbrio conhecido para entrada de texto: abaixo de ~250 ms o efeito quase desaparece para quem digita rápido; acima de ~600 ms a busca começa a parecer travada. Combinado com o cache de 30 s por termo (`search:{query}`), digitar "bit", apagar e digitar de novo em menos de 30 segundos custa **zero** chamadas externas.

**Por que o cancelamento com flag.** O `useEffect` retorna uma função de limpeza que marca `cancelled = true`:

```ts
let cancelled = false;
searchCoins(trimmed).then((data) => { if (!cancelled) setResults(data); });
return () => { cancelled = true; };
```

Isso resolve a **condição de corrida de respostas fora de ordem**: se a busca por "bit" demorar mais que a busca por "bitcoin" disparada depois, sem essa guarda a resposta antiga sobrescreveria a nova, e o usuário veria resultados que não correspondem ao que está no campo.

**Limite.** O resultado é truncado em 20 itens (`data.get("coins", [])[:20]`), sem paginação. Deliberado: uma lista de seleção com mais de 20 opções não é utilizável — o caminho certo é refinar o termo.

### 6.8 Atualização automática de preços

**O que faz.** Com o dashboard aberto, os valores se atualizam sozinhos, sem que o usuário recarregue a página.

**Como foi implementado.** O ritmo é **ditado pelo servidor**, não por um intervalo fixo no cliente. Cada resposta de `GET /api/portfolio` traz `prices_expire_in_seconds` — quanto falta para a cotação em cache vencer no backend. O hook [`usePortfolio`](frontend/src/hooks/usePortfolio.ts) usa esse valor para agendar a próxima leitura com `setTimeout`, e reagenda a cada resposta:

```ts
const data = await fetchPortfolio();
nextDelayMs = nextRefreshDelayMs(data.prices_expire_in_seconds);
// ...
timeoutRef.current = setTimeout(() => void loadRef.current?.(), nextDelayMs);
```

Antes de o cache vencer, uma nova requisição devolveria exatamente o mesmo preço — então ela simplesmente não é feita. O detalhamento está na [seção 7](#7-estudo-de-caso-por-que-o-preço-não-atualiza-a-cada-segundo).

**Por que polling e não WebSocket.** Um WebSocket entrega latência menor, mas exige conexão persistente, gestão de reconexão, e — o ponto decisivo — **não elimina a fonte do dado**. A CoinGecko não oferece *push*; o servidor teria que fazer polling nela de qualquer forma e apenas repassar. Trocaríamos complexidade real por um ganho que o próprio provedor limita. WebSocket está no roadmap para quando houver uma fonte com *streaming*.

**Distinção entre `isLoading` e `isRefreshing`.** O `useRef(isFirstLoad)` faz a primeira carga acionar `isLoading` (que exibe "Carregando portfólio...") e todas as seguintes acionarem `isRefreshing`. **Justificativa:** se a atualização automática acionasse `isLoading`, a tabela inteira seria substituída pelo texto de carregamento a cada ciclo. O conteúdo piscaria continuamente. Com a distinção, a atualização é silenciosa — os números simplesmente mudam.

**Por que o `refetch` após mutações.** `addAsset` e `removeAsset` chamam `await load()` depois de completar. Em vez de atualizar o estado local otimisticamente, a aplicação repuxa a verdade do servidor. Justificativa: adicionar um ativo altera **todos** os totais e depende de uma cotação que só o servidor conhece; replicar essa lógica no cliente reintroduziria exatamente o cálculo financeiro que a [seção 2.4](#24-princípio-cálculo-financeiro-só-existe-no-backend) mantém fora do frontend.

**Por que o agendamento é reconstruído a cada resposta** (`setTimeout` que se reagenda, e não `setInterval`). Um `setInterval` fixo não tem como acompanhar um TTL que varia — e ele varia: o cache pode ter sido populado por outro usuário com a mesma composição de carteira segundos antes, ou pelo próprio `POST /assets`. Reagendar a cada resposta mantém o cliente sempre alinhado à expiração **real** vigente, e não a uma média presumida. Como efeito colateral, as requisições nunca se acumulam: a próxima só é marcada quando a anterior termina.

**As guardas do agendamento** ([`config/constants.ts`](frontend/src/config/constants.ts)):

| Constante | Valor | Papel |
|---|---|---|
| `PRICE_REFRESH_GRACE_MS` | 1 s | Somado à expiração, para a requisição cair **depois** do vencimento — chegar no mesmo instante devolveria o valor velho e queimaria o ciclo |
| `PRICE_REFRESH_MIN_MS` | 5 s | Piso: impede que uma expiração próxima de zero vire um laço apertado de requisições |
| `PRICE_REFRESH_FALLBACK_MS` | 30 s | Usado se a requisição falhar ou a resposta não trouxer o campo — sem ele, um erro pararia a atualização automática para sempre |

**Limite.** O `setTimeout` continua ativo com a aba em segundo plano (o navegador apenas o desacelera). Uma otimização conhecida é pausar via `document.visibilityState`.

### 6.9 Degradação graciosa quando a cotação falha

**O que faz.** Se a CoinGecko estiver indisponível, o dashboard **continua funcionando**: quantidades, valores investidos e a estrutura da carteira aparecem normalmente; só as colunas dependentes de cotação mostram "indisponível".

**Como foi implementado.** Em [`build_portfolio_summary`](backend/app/services/portfolio_service.py:104):

```python
try:
    prices = await coingecko_service.get_prices([asset.coin_id for asset in assets])
except CoinGeckoServiceError:
    # Preços indisponíveis não devem quebrar o dashboard - os ativos
    # aparecem com price_unavailable=True e o frontend trata isso.
    prices = {}
```

`_calculate_asset_financials` recebe `price=None` e devolve o ativo com `price_unavailable=True` e os campos de mercado em `null`. O `AssetTable` verifica a flag e renderiza "indisponível" ou "—".

**Por que assim.** Uma falha de terceiro não deve derrubar a funcionalidade própria. O usuário ainda quer ver quais moedas tem e quanto investiu — informação que está no **nosso** banco e não depende de ninguém. Retornar 503 na tela inteira transformaria uma degradação parcial em indisponibilidade total.

O contraste com o `add_asset` é intencional e vale registrar como princípio de projeto:

| Operação | CoinGecko fora | Justificativa |
|---|---|---|
| `GET /api/portfolio` | **200** com `price_unavailable` | Leitura: dado parcial ainda é útil |
| `POST /api/portfolio/assets` | **503** | Escrita: dado incorreto seria persistido e não há como editar |

**Como a decisão foi propagada ao frontend sem depender de disciplina:** os tipos TypeScript declaram `current_price: number | null`. O compilador **recusa** o código que formata esse valor sem tratar o `null`. A degradação graciosa é garantida pelo sistema de tipos.

**Limite conhecido.** Quando parte dos preços falha, `total_current_value` soma apenas os ativos com cotação, enquanto `total_invested` soma todos. O lucro total resultante fica distorcido para baixo. Ver [seção 13](#13-limitações-conhecidas).

### 6.10 Cálculo de lucro e prejuízo

**O que faz.** Para cada ativo e para a carteira inteira, calcula valor investido, valor atual, resultado absoluto em reais e resultado percentual.

**Como foi implementado.** Quatro fórmulas em [`_calculate_asset_financials`](backend/app/services/portfolio_service.py:60):

```
valor_investido = quantidade × preço_médio
valor_atual     = quantidade × preço_atual
lucro_prejuízo  = valor_atual − valor_investido
variação_%      = (lucro_prejuízo ÷ valor_investido) × 100
```

Os totais agregam por soma, e o percentual total é recalculado sobre os agregados — **não** é a média dos percentuais individuais.

**Por que recalcular em vez de mediar.** A média simples de percentuais ignora o peso de cada posição. Uma carteira com R$ 10.000 em Bitcoin (+1%) e R$ 100 em uma altcoin (+100%) tem retorno real de ~2%, não de 50,5%. O cálculo sobre os agregados é o único correto.

**Guardas contra divisão por zero.** `profit_loss_percent` e `total_profit_loss_percent` verificam `if invested_value > 0` antes de dividir, retornando `0.0` caso contrário. Sem isso, uma carteira vazia ou um ativo com preço médio zero geraria `ZeroDivisionError` — um 500 em uma situação perfeitamente normal.

**Conversão explícita `float(asset.quantity)`.** O SQLAlchemy devolve colunas `NUMERIC` como `Decimal`. Misturar `Decimal` e `float` em Python levanta `TypeError`. A conversão é feita uma vez, no topo da função, em vez de espalhada pelas fórmulas.

### 6.11 Remoção de ativos

**O que faz.** Cada linha da tabela tem um botão "Remover" que apaga a posição.

**Como foi implementado.** `DELETE /api/portfolio/assets/{id}` → [`remove_asset`](backend/app/services/portfolio_service.py:47), que filtra por id **e** `user_id`. O `AssetTable` mantém `removingId` em estado e desabilita o botão da linha em processamento, trocando o rótulo para "Removendo...".

**Por que o feedback é por linha e não global.** `removingId` é o id específico, não um booleano. Com um booleano, clicar em "Remover" desabilitaria os botões de todas as linhas — dando a impressão de que a tabela inteira travou.

**Por que não há confirmação.** A ação não é destrutiva de valor real: nenhuma cripto é vendida ou movida; apaga-se um registro de acompanhamento que pode ser recadastrado em segundos. Um diálogo de confirmação aqui seria atrito sem contrapartida de segurança.

**Limite.** Sem *undo* e sem *soft delete*. A remoção é definitiva no banco.

### 6.12 Formatação monetária localizada

**O que faz.** Valores aparecem como `R$ 3.820,50` — ponto de milhar, vírgula decimal, símbolo à esquerda.

**Como foi implementado.** [`utils/format.ts`](frontend/src/utils/format.ts) usa a `Intl.NumberFormat` nativa com `LOCALE = "pt-BR"` e `CURRENCY = "BRL"`, ambos em [`config/constants.ts`](frontend/src/config/constants.ts).

**Por que `Intl` e não formatação manual.** A API está no runtime de todo navegador moderno: zero bytes de dependência, e correta para qualquer locale. Uma implementação artesanal de separador de milhar é uma fonte clássica de bugs de arredondamento e de borda.

**`formatQuantity` com `maximumFractionDigits: 8`.** Quantidades de cripto precisam das 8 casas do satoshi; o padrão da `Intl` é 3, que truncaria `0.00015000 BTC` para `0,000`.

**`formatPercent` com sinal explícito.** Prefixa `+` em valores positivos — o `-` já vem do número. Sem isso, `9.16%` e `-9.16%` teriam larguras visuais diferentes e a leitura de ganho versus perda ficaria menos imediata.

**Por que os valores são exibidos em BRL.** A CoinGecko retorna `usd` **e** `brl` na mesma resposta (`vs_currencies=usd,brl`), a um custo de zero requisições extras. A interface usa BRL por ser o público-alvo; o USD já trafega no payload, pronto para um seletor de moeda futuro.

### 6.13 Tratamento de erro voltado ao usuário final

**O que faz.** Qualquer falha vira uma frase em português que descreve o problema e, quando aplicável, oferece uma saída.

**Como foi implementado.** Em três camadas:

1. **Serviços do backend** levantam exceções de domínio com mensagem pronta para exibição: `"E-mail ou senha inválidos."`, `"Ativo não encontrado no seu portfólio."`, `"Limite de requisições da CoinGecko atingido. Tente novamente em instantes."`
2. **Um handler global** em [`main.py:35`](backend/app/main.py:35) captura qualquer exceção não prevista, **loga o stack trace no servidor** (`logger.exception`) e devolve ao cliente apenas `{"detail": "Ocorreu um erro interno. Tente novamente em instantes."}`.
3. **`extractErrorMessage`** no frontend ([`api.ts:46`](frontend/src/services/api.ts:46)) hierarquiza: sem `error.response` → problema de rede ("Verifique sua conexão"); com `detail` no corpo → usa a mensagem do servidor; caso contrário → mensagem genérica.

**Por que o handler global nunca expõe o stack trace.** Um traceback vazado revela caminhos de arquivo, versões de biblioteca, estrutura de tabelas e trechos de query — material de reconhecimento para um atacante. Além disso, é ininteligível para o usuário. A informação completa fica no log do servidor, onde é útil.

**Por que o erro de rede é distinguido.** `error.response === undefined` significa que a requisição não chegou a receber resposta. Dizer "verifique sua conexão" aponta o usuário para a ação certa; uma mensagem genérica o faria tentar de novo indefinidamente contra um backend fora do ar.

**Por que a tela de erro do dashboard tem botão "Tentar novamente".** Falhas de rede e 503 são frequentemente transitórias. O botão chama `refetch()` diretamente, sem forçar recarregamento da página — que descartaria o estado da aplicação inteira.

### 6.14 Endpoint de health check

**O que faz.** `GET /health` devolve `{"status": "ok"}`.

**Por quê.** Orquestradores e balanceadores precisam de um alvo barato para *liveness probe*. Precisa ser: público (o probe não tem token), sem banco (para não gerar carga a cada poucos segundos) e trivialmente rápido. Sem esse endpoint, um orquestrador tenderia a sondar `/api/portfolio` — que exige autenticação e faria I/O externo a cada verificação.

### 6.15 Configuração centralizada e sem números mágicos

**O que faz.** Todo parâmetro ajustável do sistema vive em um de dois arquivos.

| Parâmetro | Onde | Valor |
|---|---|---|
| TTL do cache de mercado | `backend/app/core/config.py` | `30` s |
| Timeout HTTP para a CoinGecko | `backend/app/services/coingecko_service.py` | `8.0` s |
| Expiração do token | `backend/app/core/config.py` | `60` min |
| Origens de CORS | `backend/app/core/config.py` | lista |
| Cadência de atualização do dashboard | *derivada do TTL, via resposta da API* | — |
| Margem sobre a expiração informada | `frontend/src/config/constants.ts` | `1_000` ms |
| Piso do agendamento | `frontend/src/config/constants.ts` | `5_000` ms |
| Agendamento de emergência (erro) | `frontend/src/config/constants.ts` | `30_000` ms |
| Debounce da busca | `frontend/src/config/constants.ts` | `400` ms |
| Locale e moeda | `frontend/src/config/constants.ts` | `pt-BR` / `BRL` |

**Por quê.** Repare que a cadência de atualização **não é um parâmetro do frontend**: ela é derivada do TTL do backend e chega em cada resposta. As três constantes do cliente são apenas guardas em torno desse valor, não a política em si. Foi uma escolha deliberada — um número duplicado nos dois lados do sistema inevitavelmente diverge, e a próxima pessoa a "otimizar" um deles quebraria a economia de requisições sem perceber. Com a política em um lugar só, isso não é possível. A análise completa está na [seção 7.6](#76-por-que-o-cliente-é-agendado-pelo-servidor).

---

## 7. Estudo de caso: por que o preço não atualiza a cada segundo

Esta seção detalha a capacidade citada como exemplo no pedido de documentação: **a granularidade real de atualização do valor dos ativos é de 30 segundos**, e isso é uma decisão de projeto derivada de uma restrição concreta da fonte de dados.

### 7.1 Um único temporizador, propagado ao cliente

Existe **um** parâmetro de temporização com autoridade sobre a frescura do dado, e o cliente é subordinado a ele:

| Parâmetro | Valor | Arquivo | Governa |
|---|---|---|---|
| `coingecko_cache_ttl_seconds` | **30 s** | `backend/app/core/config.py:20` | Por quanto tempo o backend reaproveita uma resposta da CoinGecko |
| `prices_expire_in_seconds` | *derivado* | `backend/app/schemas/portfolio.py` | Quanto **ainda falta** desse TTL, informado em cada resposta do portfólio |

O segundo não é uma configuração — é o primeiro, observado em tempo real e devolvido ao cliente. O dashboard não escolhe quando perguntar: ele pergunta quando o backend diz que haverá algo novo.

**Consequência:** só existe um lugar para mudar a cadência do sistema. Alterar `COINGECKO_CACHE_TTL_SECONDS` no `.env` reajusta o backend **e** o frontend, sem rebuild do bundle e sem risco de os dois lados divergirem.

### 7.2 Linha do tempo observada

```mermaid
sequenceDiagram
    autonumber
    participant D as Dashboard
    participant B as Backend
    participant K as TTLCache
    participant C as CoinGecko

    Note over D,C: t = 0 s — dashboard abre
    D->>B: GET /api/portfolio
    B->>K: get_with_ttl("prices:bitcoin")
    K-->>B: MISS
    B->>C: GET /simple/price
    C-->>B: R$ 254.700
    B->>K: set(valor, ttl=30s)
    B-->>D: R$ 254.700 · expira_em = 30,0 s
    Note over D: agenda próxima leitura para t = 31 s<br/>(30 s + 1 s de margem)

    rect rgb(24, 33, 49)
        Note over D,C: t = 1..30 s — nenhuma requisição.<br/>Não haveria preço novo para buscar.
    end

    Note over D,C: t = 31 s
    D->>B: GET /api/portfolio
    B->>K: get_with_ttl(...)
    K-->>B: MISS (expirado em t=30)
    B->>C: GET /simple/price
    C-->>B: R$ 255.120
    B->>K: set(valor, ttl=30s)
    B-->>D: R$ 255.120 ← valor novo · expira_em = 30,0 s
    Note over D: agenda próxima para t = 62 s
```

Cerca de **duas** requisições por minuto saem do navegador, e as mesmas duas chegam à CoinGecko. O desperdício foi eliminado nas duas pontas: o cliente não pede o que ainda não mudou, e o backend não consulta o que já tem.

**Comportamento verificado** contra o backend em execução (`db` + `backend` via Docker Compose), lendo `GET /api/portfolio` de 4 em 4 segundos:

```
18:52:57  expira_em= 11,88s  preco=  334.762,00
18:53:01  expira_em=  7,85s  preco=  334.762,00
18:53:05  expira_em=  3,83s  preco=  334.762,00
18:53:09  expira_em= 30,00s  preco=  334.762,00   ← cache venceu e foi repopulado
```

O TTL informado decresce em tempo real e volta a 30 s no instante em que o backend refaz a chamada externa. Com o portfólio vazio (sem cotação a buscar), o campo vem com o TTL cheio: `30.0`.

### 7.3 A restrição que origina o número

A CoinGecko oferece a API pública **sem chave de autenticação**, e a contrapartida é um limite baixo de requisições por minuto por endereço IP. Excedido o limite, a resposta é **HTTP 429 (Too Many Requests)** — e o serviço fica indisponível para todos os usuários daquele backend até a janela reabrir.

O código trata explicitamente esse status, em [`coingecko_service.py:89`](backend/app/services/coingecko_service.py:89):

```python
if response.status_code == 429:
    raise CoinGeckoServiceError("Limite de requisições da CoinGecko atingido. Tente novamente em instantes.")
```

> **Nota.** O limite exato do plano público não é contratual e a CoinGecko o ajusta sem aviso prévio (historicamente na ordem de algumas dezenas de chamadas por minuto). O projeto trata o valor como **desconhecido e baixo**, e dimensiona o cache para ficar em uma ordem de grandeza segura abaixo de qualquer limite plausível — em vez de calibrar para um número específico que pode mudar amanhã.

### 7.4 A aritmética que justifica o TTL

Sem cache, o consumo cresce linearmente com o número de abas abertas. Tomando como referência um cliente que perguntasse de 10 em 10 segundos (6 requisições/min):

| Usuários simultâneos | Chamadas/min à CoinGecko **sem** cache | **Com** TTL de 30 s (portfólios idênticos) |
|---|---|---|
| 1 | 6 | 2 |
| 5 | 30 | 2 |
| 10 | 60 | 2 |
| 50 | 300 | 2 |

Sem cache, **dez usuários bastam para tornar o 429 provável**. Com o TTL, o consumo por chave de cache é constante: 60 s ÷ 30 s = **2 chamadas por minuto**, independentemente de quantas pessoas estejam olhando o dashboard.

Essa é a inversão que o cache produz: o custo externo deixa de depender do número de usuários e passa a depender apenas do tempo.

### 7.5 Por que 30 segundos, e não 5 ou 300

| TTL | Chamadas/min por chave | Avaliação |
|---|---|---|
| 5 s | 12 | Consumo alto demais; 5 usuários com carteiras distintas já se aproximam do limite. Ganho de frescura irrelevante para acompanhamento de carteira. |
| **30 s** | **2** | **Escolhido.** Margem confortável sob qualquer limite plausível, e defasagem imperceptível para o caso de uso. |
| 300 s | 0,2 | Economia marginal (já estamos em 2/min), ao custo de exibir preço de até 5 minutos atrás — aí sim visível e incômodo. |

O raciocínio decisivo é sobre o **caso de uso**: esta aplicação acompanha posições de investimento, não executa operações. Ninguém toma decisão de compra ou venda por aqui — a aplicação [não movimenta valores](#12-o-que-a-aplicação-não-é). Uma defasagem de 30 segundos em uma carteira que se pretende manter por meses é irrelevante. Para um terminal de *trading*, o mesmo TTL seria inaceitável — e a solução correta seria outra fonte de dados, não um TTL menor sobre a mesma fonte.

### 7.6 Por que o cliente é agendado pelo servidor

Esta é a decisão que amarra o cliente ao TTL, e vale explicar contra as alternativas que foram descartadas.

**O problema do intervalo fixo.** Um cliente com `setInterval` fixo desconhece o cache do servidor. Os dois relógios correm independentes: o TTL passa a contar no primeiro *miss*, o intervalo do navegador passa a contar quando o dashboard monta. Chamando `p` = intervalo do cliente e `T` = TTL, a idade máxima do dado exibido é `≈ T + p`, e o número de requisições inúteis é `T/p − 1` por ciclo:

| Estratégia | Requisições/min | Idade máxima do dado |
|---|---|---|
| `p` = 10 s fixo | 6 | ≈ 40 s |
| `p` = 30 s fixo (igual ao TTL) | 2 | ≈ 60 s |
| `p` = 5 s fixo | 12 | ≈ 35 s |
| **Agendado pela expiração** (**atual**) | **≈ 2** | **≈ 31 s** |

Com intervalo fixo é preciso **escolher** entre economizar requisições e manter o dado fresco: `p` menor melhora a frescura e piora o volume; `p = T` corrige o volume mas dobra a defasagem no pior alinhamento de fase. Nenhum valor de `p` vence nas duas colunas.

**Por que o agendamento por expiração vence nas duas.** Ele elimina a dessincronia em vez de compensá-la: não há fase a alinhar, porque o cliente sabe o instante exato do vencimento. A idade máxima cai para `T` mais a margem de 1 s, e o número de requisições cai ao mínimo teórico — uma por ciclo de cache. É o melhor resultado possível dos dois lados, e é possível justamente porque a informação que faltava (quando o cache vence) já existia no servidor e só precisava ser dita.

**Por que a margem de 1 segundo.** Agendar para o instante exato da expiração é uma corrida: latência de rede e resolução de *timer* do navegador podem fazer a requisição chegar frações de segundo **antes** do vencimento, encontrar o cache ainda válido, receber o preço antigo — e só voltar a perguntar 30 segundos depois, com o dado já vencido o tempo todo. `PRICE_REFRESH_GRACE_MS` compra a garantia de chegar do lado certo da fronteira, ao custo de 1 segundo de frescura.

**O que isso resolve de quebra.** Quando dois usuários compartilham a mesma composição de carteira, ambos passam a se alinhar à **mesma** expiração — e o cache já os atendia com uma única chamada externa. Um cliente que chegue no meio do ciclo recebe o TTL parcial (por exemplo, `11,88 s` na verificação da [seção 7.2](#72-linha-do-tempo-observada)) e entra em fase no ciclo seguinte, sem disparar nenhuma chamada extra à CoinGecko.

**Limite honesto.** O agendamento é ótimo para *uma* composição de carteira, que é o que cada cliente observa. Ele não corrige a fragmentação de chaves descrita em [7.7](#77-como-o-cache-é-implementado): carteiras diferentes continuam com ciclos independentes, cada um com suas 2 chamadas/min.

### 7.7 Como o cache é implementado

[`services/cache.py`](backend/app/services/cache.py) é deliberadamente mínimo:

```python
class TTLCache:
    def __init__(self) -> None:
        self._store: dict[str, tuple[float, Any]] = {}

    def get(self, key: str) -> Any | None:
        entry = self.get_with_ttl(key)
        return None if entry is None else entry[0]

    def get_with_ttl(self, key: str) -> tuple[Any, float] | None:
        """Same as get(), but also reports how many seconds the value still has."""
        entry = self._store.get(key)
        if entry is None:
            return None
        expires_at, value = entry
        remaining = expires_at - time.monotonic()
        if remaining <= 0:
            self._store.pop(key, None)
            return None
        return value, remaining

    def set(self, key: str, value: Any, ttl_seconds: float) -> None:
        self._store[key] = (time.monotonic() + ttl_seconds, value)
```

**`get_with_ttl` é a primitiva; `get` é o invólucro.** O tempo restante já precisava ser calculado para decidir se a entrada expirou — devolvê-lo custa nada e é exatamente o dado que o cliente precisa para se agendar. O `get` simples continua existindo para quem só quer o valor (a busca de moedas), e a leitura é única: não há um `get` seguido de uma consulta separada de TTL, que poderiam discordar entre si.

**`time.monotonic()` e não `time.time()`.** O relógio monotônico nunca retrocede. Com `time.time()`, um ajuste de NTP ou uma mudança de horário de verão poderia empurrar o relógio para trás e manter entradas válidas por muito mais tempo que o TTL — ou expirá-las todas de uma vez. Para medir intervalos, monotônico é o correto.

**Expiração preguiçosa (*lazy*).** Não há thread de limpeza; a entrada só é removida quando alguém tenta lê-la depois de vencida. Para um espaço de chaves pequeno e limitado, uma varredura em segundo plano seria complexidade sem benefício.

**A interface é apenas `get`/`set` com TTL** — exatamente a superfície de uma API de Redis, cujo `TTL key` devolve o mesmo tempo restante que o `get_with_ttl` calcula. O comentário no topo do módulo registra a intenção: substituir esta classe por uma implementação Redis é reescrever três funções, **sem tocar em `coingecko_service.py`**.

**A chave de cache é a composição do portfólio.** Em `get_prices_with_ttl`, a chave é montada a partir dos ids **ordenados**:

```python
unique_ids = sorted({coin_id.strip() for coin_id in coin_ids if coin_id.strip()})
cache_key = f"prices:{','.join(unique_ids)}"
```

A ordenação garante que `["ethereum", "bitcoin"]` e `["bitcoin", "ethereum"]` produzam a mesma chave — sem ela, a mesma carteira em ordem diferente geraria dois *misses*. O `set()` elimina duplicatas.

**Limitação honesta desse desenho:** a chave é a **combinação** de moedas, não cada moeda. Um usuário com `bitcoin,ethereum` e outro com `bitcoin,solana` ocupam chaves distintas e fazem duas chamadas externas, mesmo compartilhando o Bitcoin. O consumo real é, portanto, `2 × (número de composições distintas de carteira) por minuto`, e não 2 no total. Um cache indexado por moeda individual, com montagem da resposta a partir das partes, colapsaria muito melhor — está registrado na [seção 13](#13-limitações-conhecidas) como evolução prevista.

### 7.8 Resumo da capacidade

> A aplicação exibe cotações com granularidade de **30 segundos** porque essa é a duração do cache TTL que o backend aplica sobre as respostas da CoinGecko. O cache existe porque a API pública da CoinGecko é limitada por requisições/minuto por IP e responde **429** quando excedida — sem ele, cerca de dez usuários simultâneos seriam suficientes para derrubar as cotações de todo mundo. O TTL converte um consumo que cresce com o número de usuários em um consumo constante de 2 chamadas por minuto por composição de carteira.
>
> O dashboard **não** tem um intervalo próprio: cada resposta de `GET /api/portfolio` informa quantos segundos faltam para o cache vencer (`prices_expire_in_seconds`), e o cliente agenda sua próxima leitura para 1 segundo depois disso. Entre um vencimento e o seguinte nenhuma requisição é feita, porque não haveria preço novo para buscar. O resultado é o mínimo de requisições possível (uma por ciclo de cache) com a menor defasagem possível (~31 s) — um intervalo fixo teria de escolher entre os dois. Como o número vem do servidor, ajustar `COINGECKO_CACHE_TTL_SECONDS` reajusta os dois lados de uma vez, sem rebuild do frontend.
>
> Para acompanhamento de investimento, 30 segundos de defasagem é imperceptível; para *trading*, seria inadequado, mas esta aplicação explicitamente não executa operações.

---

## 8. Segurança

### 8.1 Senhas

Armazenadas exclusivamente como hash bcrypt, com *salt* individual gerado pela `passlib`. A senha em claro existe apenas na memória do processo durante a validação e nunca é logada. O mínimo de 8 caracteres é validado no Pydantic (backend) e no formulário (frontend) — a validação do cliente é conveniência; a do servidor é a que vale.

### 8.2 Armazenamento do token

O JWT vive no `localStorage`.

**Trade-off assumido, com os dois lados explícitos:**

| Abordagem | Vantagem | Desvantagem |
|---|---|---|
| `localStorage` (**adotada**) | Imune a CSRF (nada é enviado automaticamente pelo navegador); funciona com API em domínio distinto sem configuração de cookie | Acessível a JavaScript → vulnerável a XSS |
| Cookie `httpOnly` + `Secure` | Inacessível a JavaScript → resistente a XSS | Exige proteção anti-CSRF e configuração de `SameSite`/domínio |

A escolha é adequada ao contexto: React escapa conteúdo por padrão, a aplicação não usa `dangerouslySetInnerHTML` e não renderiza HTML fornecido por usuários, o que reduz muito a superfície de XSS. **Para uma aplicação que manipulasse valores reais, cookie `httpOnly` seria o requisito.** A decisão está documentada aqui justamente para ser reavaliada se o escopo mudar.

### 8.3 Isolamento entre usuários

Toda query de portfólio filtra por `user_id` obtido do token — **nunca** de um parâmetro da requisição. Em `remove_asset`:

```python
db.query(PortfolioAsset).filter(
    PortfolioAsset.id == asset_id,
    PortfolioAsset.user_id == user.id,     # ← a segunda condição é a defesa
).first()
```

Sem a segunda condição, qualquer usuário autenticado poderia apagar ativos alheios apenas iterando ids — a vulnerabilidade **IDOR** (*Insecure Direct Object Reference*).

**Por que 404 e não 403.** Um ativo de outro usuário e um ativo inexistente produzem a mesma resposta. Devolver 403 confirmaria a existência do recurso, permitindo enumerar quantos ativos há no sistema.

### 8.4 Mensagens de erro que não vazam informação

`authenticate_user` devolve `"E-mail ou senha inválidos."` tanto para e-mail inexistente quanto para senha errada. Mensagens distintas transformariam a tela de login em um **verificador de cadastro**: um atacante descobriria quais e-mails têm conta, informação valiosa para *phishing* dirigido e para *credential stuffing*.

### 8.5 CORS restrito por configuração

`CORS_ORIGINS` é uma lista explícita, convertida por `cors_origins_list`. O padrão cobre apenas `localhost:5173` e `localhost:3000`. **Não se usa `allow_origins=["*"]`** — com curinga, qualquer site poderia disparar requisições autenticadas a partir do navegador de um usuário logado.

### 8.6 Superfície de saída reduzida a um módulo

A aplicação faz requisições de saída para **um único host**, a partir de **um único arquivo** (`coingecko_service.py`), com a URL base vinda de configuração. Isso torna trivial auditar para onde os dados podem ir e aplicar uma política de egresso na infraestrutura.

### 8.7 Pendências de segurança conhecidas

Registradas como pendências reais, não como itens opcionais:

- **`JWT_SECRET` padrão inseguro.** O valor `change-this-secret` é aceito silenciosamente. Em produção, deve ser um segredo longo e aleatório — e o *startup* deveria **recusar** subir com o padrão.
- **Sem rate limiting próprio.** `/api/auth/login` aceita tentativas ilimitadas: não há proteção contra força bruta.
- **Sem HTTPS na configuração de exemplo.** Em produção, TLS terminado por proxy reverso é obrigatório — o token trafega no header `Authorization`.
- **Sem verificação de e-mail nem recuperação de senha.**
- **Credenciais de banco em texto claro no `docker-compose.yml`** (`postgres/postgres`), adequadas apenas a desenvolvimento local.

---

## 9. Tratamento de erros

### 9.1 Matriz de respostas

| Situação | Status | Mensagem ao usuário | Origem |
|---|---|---|---|
| E-mail já cadastrado | 400 | "Já existe uma conta cadastrada com este e-mail." | `auth_service.register_user` |
| Credenciais inválidas | 401 | "E-mail ou senha inválidos." | `auth_service.authenticate_user` |
| Token ausente/inválido/expirado | 401 | "Sessão inválida ou expirada. Faça login novamente." | `dependencies/auth.py` |
| Ativo inexistente ou de outro usuário | 404 | "Ativo não encontrado no seu portfólio." | `portfolio_service.remove_asset` |
| Cotação não encontrada ao cadastrar | 400 | "Não foi possível obter a cotação atual desta moeda." | `portfolio_service.add_asset` |
| `quantity` e `invested_amount` juntos | 422 | "Informe a quantidade comprada OU o valor investido, não os dois." | `schemas/portfolio.py` |
| CoinGecko com timeout | 503 | "A CoinGecko demorou demais para responder." | `coingecko_service._get` |
| CoinGecko inalcançável | 503 | "Não foi possível conectar à CoinGecko." | `coingecko_service._get` |
| CoinGecko retornou 429 | 503 | "Limite de requisições da CoinGecko atingido..." | `coingecko_service._get` |
| CoinGecko com JSON inválido | 503 | "Resposta inválida recebida da CoinGecko." | `coingecko_service._get` |
| Falha não prevista | 500 | "Ocorreu um erro interno. Tente novamente em instantes." | handler global |
| Backend inalcançável | — | "Não foi possível conectar ao servidor. Verifique sua conexão." | `extractErrorMessage` |

### 9.2 Princípios aplicados

1. **Toda mensagem exibível é escrita em português, no ponto onde o erro é detectado.** O frontend não traduz códigos de erro em texto — ele exibe o que recebe. Isso mantém a mensagem próxima do contexto que a torna precisa.
2. **Status codes têm semântica consistente.** `4xx` = o cliente pode corrigir; `503` = terceiro indisponível, tente de novo; `500` = defeito nosso.
3. **Erro de terceiro é sempre 503, nunca 500.** Confundir os dois faria o monitoramento acusar defeito da aplicação durante uma instabilidade da CoinGecko.
4. **Detalhe técnico fica no log, resumo fica na resposta.** `logger.exception` grava o stack trace completo; o cliente recebe uma frase.

---

## 10. Configuração e variáveis de ambiente

### 10.1 Backend — `backend/.env`

| Variável | Padrão | Descrição |
|---|---|---|
| `DATABASE_URL` | `postgresql://postgres:postgres@db:5432/crypto_wallet` | String de conexão do SQLAlchemy. Em Docker o host é `db` (nome do serviço); localmente, `localhost`. |
| `JWT_SECRET` | `change-this-secret` | **Trocar obrigatoriamente em produção.** Assina os tokens; quem o conhece emite tokens válidos. |
| `JWT_ALGORITHM` | `HS256` | HMAC-SHA256. Simétrico, adequado a emissor e validador sendo o mesmo serviço. |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `60` | Validade do token. |
| `COINGECKO_API_URL` | `https://api.coingecko.com/api/v3` | Configurável para apontar a um *mock* em testes. |
| `COINGECKO_CACHE_TTL_SECONDS` | `30` | **Determina a frescura da cotação.** Ver [seção 7](#7-estudo-de-caso-por-que-o-preço-não-atualiza-a-cada-segundo). |
| `CORS_ORIGINS` | `http://localhost:5173,http://localhost:3000` | Lista separada por vírgula das origens autorizadas. |

> `COINGECKO_CACHE_TTL_SECONDS` existe em `Settings` e é lida do ambiente, mas **não está listada no `backend/.env.example`**. Vale acrescentá-la lá para dar visibilidade ao parâmetro mais consequente do sistema.

### 10.2 Frontend — `frontend/.env`

| Variável | Padrão | Descrição |
|---|---|---|
| `VITE_API_BASE_URL` | `http://localhost:8000` | URL base da API. **Aplicada em tempo de build** — alterar exige rebuild. |

Apenas variáveis com prefixo `VITE_` são expostas ao código do navegador. É uma proteção do Vite contra vazamento acidental de segredos do ambiente de build para o bundle público. Consequência prática: **nunca coloque segredo em variável `VITE_*`** — ela vai para dentro do JavaScript entregue ao usuário.

### 10.3 Higiene de segredos

`.env` está no `.gitignore`; apenas os `.env.example` são versionados, com valores fictícios. Rotacionar `JWT_SECRET` invalida todos os tokens em circulação — é o mecanismo disponível para forçar logout global.

---

## 11. Execução

### 11.1 Com Docker (recomendado)

```bash
cp backend/.env.example backend/.env
```

```bash
cp frontend/.env.example frontend/.env
```

```bash
docker compose up --build
```

Sobe `db` (5432), `backend` (8000) e `frontend` (5173). A aplicação fica em `http://localhost:5173` e a documentação interativa da API em `http://localhost:8000/docs`.

A ordem de inicialização é garantida pelo healthcheck: o `backend` só inicia depois que o `pg_isready` do `db` passa.

### 11.2 Localmente, sem Docker

**Backend** (requer PostgreSQL acessível e `DATABASE_URL` apontando para ele):

```bash
cd backend && python -m venv .venv && .venv\Scripts\activate && pip install -r requirements.txt && uvicorn app.main:app --reload --port 8000
```

**Frontend:**

```bash
cd frontend && npm install && npm run dev
```

### 11.3 Verificação rápida via API

```bash
curl -X POST http://localhost:8000/api/auth/register -H "Content-Type: application/json" -d "{\"name\":\"Ana\",\"email\":\"ana@example.com\",\"password\":\"senha1234\"}"
```

```bash
curl -X POST http://localhost:8000/api/portfolio/assets -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" -d "{\"coin_id\":\"bitcoin\",\"symbol\":\"btc\",\"name\":\"Bitcoin\",\"invested_amount\":1000}"
```

```bash
curl http://localhost:8000/api/portfolio -H "Authorization: Bearer <TOKEN>"
```

Para observar o cache em ação, repita a última chamada em intervalos curtos: dentro da mesma janela de 30 segundos, `current_price` permanece idêntico.

### 11.4 Criação do schema

Não há migrações. O `startup` executa `Base.metadata.create_all(bind=engine)` ([`main.py:32`](backend/app/main.py:32)), que cria as tabelas ausentes. O comentário no código registra que a v1 abre mão de migrações por simplicidade e que Alembic é o passo previsto.

**Consequência a conhecer:** `create_all` **não altera** tabelas existentes. Adicionar uma coluna a um modelo não a cria em um banco já provisionado — em desenvolvimento, `docker compose down -v` recria tudo do zero. Em produção, isso não é uma opção, e é exatamente por isso que Alembic é necessário antes de qualquer deploy real.

---

## 12. Estrutura de diretórios

```
wallet/
├── docker-compose.yml              # Orquestra db + backend + frontend
├── README.md                       # Guia rápido de uso
├── DOCUMENTACAO.md                 # Este documento
│
├── backend/
│   ├── Dockerfile                  # python:3.12-slim + uvicorn
│   ├── requirements.txt            # Dependências com versão fixada
│   ├── .env.example                # Modelo de configuração
│   └── app/
│       ├── main.py                 # App, CORS, routers, handler global, /health
│       ├── core/
│       │   ├── config.py           # Settings (Pydantic) — TTL, JWT, CORS
│       │   ├── database.py         # Engine, SessionLocal, Base, get_db
│       │   └── security.py         # hash/verify de senha, emissão/decode de JWT
│       ├── models/                 # SQLAlchemy: User, PortfolioAsset
│       ├── schemas/                # Pydantic: contratos de auth, crypto, portfolio
│       ├── routers/                # HTTP: /api/auth, /api/crypto, /api/portfolio
│       ├── services/
│       │   ├── auth_service.py     # Registro, autenticação, emissão de token
│       │   ├── cache.py            # TTLCache (chave do controle de rate limit)
│       │   ├── coingecko_service.py# Único ponto de saída HTTP da aplicação
│       │   └── portfolio_service.py# Todos os cálculos financeiros
│       └── dependencies/
│           └── auth.py             # get_current_user — a barreira de segurança real
│
└── frontend/
    ├── Dockerfile                  # Build multi-estágio → estáticos via serve
    ├── vite.config.ts
    ├── package.json
    ├── .env.example
    └── src/
        ├── main.tsx                # BrowserRouter → AuthProvider → App
        ├── App.tsx                 # Definição das rotas
        ├── index.css               # Design tokens em :root
        ├── config/constants.ts     # Polling, debounce, locale, moeda
        ├── contexts/AuthContext.tsx# Estado global de sessão
        ├── hooks/
        │   ├── usePortfolio.ts     # Polling de 10 s + mutações + refetch
        │   └── useDebouncedValue.ts# Debounce genérico da busca
        ├── services/
        │   ├── api.ts              # Instância Axios + interceptors + erros
        │   ├── authService.ts
        │   ├── cryptoService.ts
        │   └── portfolioService.ts
        ├── components/             # Header, PortfolioCard, AssetTable,
        │                           # AddAssetModal, CryptoSearch, ProtectedRoute
        ├── pages/                  # Login, Register, Dashboard
        ├── types/                  # Espelho TypeScript dos schemas Pydantic
        └── utils/format.ts         # Intl.NumberFormat (BRL, pt-BR)
```

**Convenção do frontend:** cada componente vive em uma pasta própria com o `.tsx` e o `.css` de mesmo nome. Mover, renomear ou remover um componente é uma operação de pasta, sem caçar estilos órfãos em um arquivo global.

---

## 13. Limitações conhecidas

Registradas de forma explícita para que ninguém as descubra em produção.

### 13.1 Funcionais

| Limitação | Impacto | Encaminhamento |
|---|---|---|
| Sem histórico de transações | O preço médio é sempre a cotação do momento do cadastro; lucro histórico real não é representável ([6.6](#66-preço-médio-derivado-da-cotação-no-momento-do-cadastro)) | Tabela `transactions` com compras e vendas datadas |
| Sem edição de ativo | Corrigir uma quantidade exige remover e recadastrar — o que também redefine o preço médio | Endpoint `PATCH /api/portfolio/assets/{id}` |
| Sem agregação de posições | Cadastrar Bitcoin duas vezes cria duas linhas em vez de consolidar em um preço médio ponderado | Consolidação no `add_asset` ou índice único `(user_id, coin_id)` |
| Exibição apenas em BRL | O USD já vem no payload, mas não há seletor | Seletor de moeda no `constants.ts` |
| Recharts sem uso | Dependência declarada e não importada ([3.1](#31-frontend)) | Implementar os gráficos ou remover a dependência |
| `GET /api/crypto/prices` sem consumidor na UI | Endpoint público mantido, hoje sem chamador no frontend ([5.3](#53-criptomoedas--🔒-todas-requerem-token)) | Manter para consumidores externos e para os gráficos |

### 13.2 Técnicas

| Limitação | Impacto | Encaminhamento |
|---|---|---|
| **Cache em memória do processo** | Com múltiplos workers Uvicorn ou réplicas do contêiner, **cada processo tem seu próprio cache** — N processos multiplicam por N as chamadas à CoinGecko, anulando parte da proteção da [seção 7](#7-estudo-de-caso-por-que-o-preço-não-atualiza-a-cada-segundo) | Redis como *backend* do `TTLCache` (a interface já está preparada) |
| **Chave de cache por composição de carteira** | Carteiras distintas não compartilham a cotação de moedas em comum ([7.7](#77-como-o-cache-é-implementado)) | Cachear por moeda individual e montar a resposta a partir das partes |
| **Sem proteção contra estampida** | Duas requisições simultâneas sobre uma chave fria disparam duas chamadas externas | *Lock* por chave ou *single-flight* |
| **`AsyncClient` criado por requisição** | Novo pool de conexões a cada chamada; sem reuso de conexão *keep-alive* | Cliente de vida longa no serviço |
| **Totais inconsistentes com preço parcialmente indisponível** | `total_current_value` soma só os ativos com cotação, mas `total_invested` soma todos → lucro total exibido fica distorcido para baixo ([6.9](#69-degradação-graciosa-quando-a-cotação-falha)) | Excluir do total investido os ativos sem cotação, ou sinalizar o total como parcial |
| **Cálculos em `float`** | Colunas `NUMERIC` são convertidas para `float` em Python; erro de arredondamento acumula em carteiras grandes | Manter `Decimal` em toda a cadeia de cálculo |
| **Sem migrações** | `create_all` não altera tabelas existentes ([11.4](#114-criação-do-schema)) | Alembic |
| **Sem testes automatizados** | Nenhuma rede de proteção para refatoração | pytest no backend, Vitest + Testing Library no frontend |
| **`@app.on_event("startup")` obsoleto** | API depreciada nas versões recentes do FastAPI | Migrar para o *lifespan handler* |
| **Polling não pausa em aba oculta** | Requisições continuam com a aba em segundo plano ([6.8](#68-atualização-automática-de-preços)) | Pausar via `document.visibilityState` |
| **Sem paginação de ativos** | Todos os ativos vêm em uma resposta; carteiras muito grandes ficam pesadas | Paginação em `GET /api/portfolio` |

### 13.3 Roadmap consolidado

Por ordem de retorno sobre esforço:

1. **Testes automatizados** — pré-requisito para tudo o mais.
2. **Alembic** — pré-requisito para qualquer deploy real.
3. **Redis para o cache** — o gargalo de escala mais concreto; a interface já está pronta.
4. **Histórico de transações** — desbloqueia preço médio real, vendas e evolução patrimonial.
5. **Gráficos com Recharts** — a dependência já está no projeto.
6. **Endurecimento de segurança** — rate limiting no login, recusa do `JWT_SECRET` padrão, avaliação de cookie `httpOnly`.
7. **Alertas de preço e multimoeda.**
8. **CI/CD.**

---

## 14. Glossário

| Termo | Significado neste projeto |
|---|---|
| **Ativo** | Uma posição no portfólio: par moeda + quantidade + preço médio |
| **`coin_id`** | Identificador canônico da CoinGecko (`bitcoin`), nunca o ticker |
| **TTL** | *Time To Live* — validade de uma entrada de cache; aqui, 30 segundos |
| **Polling** | Consulta periódica do cliente ao servidor; aqui, agendada pela expiração do cache reportada em cada resposta, e não por um intervalo fixo |
| **Debounce** | Adiar a execução até uma pausa na entrada; aqui, 400 ms na busca |
| **JWT** | *JSON Web Token* — token assinado que carrega o id do usuário e a expiração |
| **Bearer** | Esquema HTTP de envio do token: `Authorization: Bearer <token>` |
| **Rate limit** | Teto de requisições por janela de tempo imposto pela CoinGecko; excedê-lo gera 429 |
| **429** | *Too Many Requests* — o status que todo o desenho de cache existe para evitar |
| **Degradação graciosa** | Continuar funcionando com capacidade reduzida em vez de falhar por completo |
| **IDOR** | *Insecure Direct Object Reference* — acessar recurso alheio manipulando o id; barrado pelo filtro por `user_id` |
| **P/L** | *Profit/Loss* — lucro ou prejuízo, absoluto e percentual |
| **Estampida de cache** | Várias requisições simultâneas sobre uma chave expirada disparando chamadas redundantes |

---

*Documento gerado a partir da leitura integral do código-fonte da versão 1.0.0. Os números de linha referenciados correspondem a essa versão.*

# Crypto Portfolio Tracker

Aplicação web para acompanhar posições em criptomoedas: quanto você possui de cada ativo, o preço médio pago e o valor atual com base em cotações da CoinGecko.

**Esta aplicação não realiza compra, venda, depósito, saque ou qualquer movimentação real de criptomoedas.** É exclusivamente uma ferramenta de acompanhamento (read-only sobre o mercado).

## Tecnologias utilizadas

**Frontend**
- React + TypeScript + Vite
- React Router
- Axios
- Recharts
- CSS moderno (design tokens via CSS variables)

**Backend**
- Python + FastAPI
- Pydantic / Pydantic Settings
- SQLAlchemy
- JWT (python-jose) + bcrypt (passlib)

**Banco de dados**
- PostgreSQL

**API externa**
- CoinGecko API (consumida exclusivamente pelo backend)

**Infraestrutura**
- Docker + Docker Compose

## Arquitetura

```
React (frontend)
      │  HTTP (Axios, JWT no header Authorization)
      ▼
FastAPI (backend)
      │  SQLAlchemy
      ▼
PostgreSQL

FastAPI (backend)
      │  httpx (camada services/coingecko_service.py)
      ▼
CoinGecko API
```

O frontend nunca fala diretamente com a CoinGecko. Toda cotação e busca de moedas passa pelo backend, que:
- consulta a CoinGecko;
- normaliza a resposta em schemas Pydantic próprios;
- trata erros (timeout, indisponibilidade, rate limit);
- aplica um cache TTL em memória (`app/services/cache.py`) para evitar chamadas repetidas em curto intervalo;
- nunca expõe configuração sensível ao cliente.

Os cálculos financeiros (valor investido, valor atual, lucro/prejuízo, percentual) são centralizados no backend, em `app/services/portfolio_service.py` — o frontend apenas exibe os números já calculados.

## Requisitos

- Docker e Docker Compose (recomendado)
- Ou, para rodar localmente sem Docker: Python 3.12+, Node.js 20+, PostgreSQL 16+

## Configuração das variáveis de ambiente

Copie os arquivos de exemplo e ajuste se necessário:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

`backend/.env`:

```env
DATABASE_URL=postgresql://postgres:postgres@db:5432/crypto_wallet
JWT_SECRET=change-this-secret
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=60
COINGECKO_API_URL=https://api.coingecko.com/api/v3
CORS_ORIGINS=http://localhost:5173,http://localhost:3000
```

`frontend/.env`:

```env
VITE_API_BASE_URL=http://localhost:8000
```

Nunca faça commit de arquivos `.env` reais com segredos — eles já estão no `.gitignore`.

## Como executar com Docker

```bash
docker compose up --build
```

Isso sobe três serviços:
- `db` — PostgreSQL 16
- `backend` — API FastAPI em `http://localhost:8000`
- `frontend` — aplicação React (servida via `serve`) em `http://localhost:5173`

Acesse `http://localhost:5173` no navegador.

## Como executar localmente (sem Docker)

**Backend**

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate   # Windows
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Certifique-se de ter um PostgreSQL local acessível e `DATABASE_URL` apontando para ele.

**Frontend**

```bash
cd frontend
npm install
npm run dev
```

## Endpoints principais

**Autenticação**

| Método | Rota                | Descrição                          |
|--------|----------------------|-------------------------------------|
| POST   | `/api/auth/register` | Cria uma conta e retorna um token   |
| POST   | `/api/auth/login`    | Autentica e retorna um token        |
| GET    | `/api/auth/me`       | Retorna o usuário autenticado       |

**Portfólio** (todas exigem `Authorization: Bearer <token>`)

| Método | Rota                          | Descrição                                   |
|--------|-------------------------------|-----------------------------------------------|
| GET    | `/api/portfolio`              | Lista ativos com preços atuais e totais       |
| POST   | `/api/portfolio/assets`       | Adiciona um ativo ao portfólio                |
| DELETE | `/api/portfolio/assets/{id}`  | Remove um ativo do portfólio                  |

**Criptomoedas** (exigem autenticação; proxy para a CoinGecko)

| Método | Rota                    | Descrição                                  |
|--------|--------------------------|----------------------------------------------|
| GET    | `/api/crypto/search`     | Busca moedas por nome/símbolo (`?query=`)     |
| GET    | `/api/crypto/prices`     | Preços atuais em USD/BRL (`?ids=bitcoin,...`) |

## Exemplo de uso

```bash
# Criar conta
curl -X POST http://localhost:8000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Ana","email":"ana@example.com","password":"senha1234"}'

# Adicionar Bitcoin ao portfólio (usar o access_token retornado acima)
curl -X POST http://localhost:8000/api/portfolio/assets \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"coin_id":"bitcoin","symbol":"btc","name":"Bitcoin","quantity":0.015,"average_buy_price":260000}'

# Consultar o portfólio (já com preços atuais e lucro/prejuízo calculados)
curl http://localhost:8000/api/portfolio -H "Authorization: Bearer <TOKEN>"
```

## Estrutura do projeto

```
wallet/
├── backend/
│   └── app/
│       ├── main.py
│       ├── core/            # config, database, security (JWT/hash)
│       ├── models/          # SQLAlchemy: User, PortfolioAsset
│       ├── schemas/         # Pydantic: auth, crypto, portfolio
│       ├── routers/         # endpoints HTTP
│       ├── services/        # regras de negócio + integração CoinGecko
│       └── dependencies/    # get_current_user (JWT)
│
├── frontend/
│   └── src/
│       ├── components/      # Header, PortfolioCard, AssetTable, AddAssetModal, CryptoSearch
│       ├── pages/            # Login, Register, Dashboard
│       ├── services/        # api.ts, authService, cryptoService, portfolioService
│       ├── hooks/            # usePortfolio (polling), useDebouncedValue
│       ├── contexts/         # AuthContext
│       ├── config/           # constantes centralizadas (ex: intervalo de refresh)
│       └── types/            # tipos TypeScript compartilhados
│
├── docker-compose.yml
└── README.md
```

## Atualização de preços

O backend mantém um cache TTL curto sobre as cotações da CoinGecko (`COINGECKO_CACHE_TTL_SECONDS`, padrão 30s), que absorve picos de requisições de múltiplos usuários e evita o rate limit da API pública.

O dashboard não usa intervalo fixo: cada resposta de `GET /api/portfolio` traz `prices_expire_in_seconds` — quanto falta para esse cache vencer — e o frontend agenda a próxima leitura para logo depois. Antes disso não existe preço novo para buscar, então nenhuma requisição é feita. Ajustar `COINGECKO_CACHE_TTL_SECONDS` reajusta os dois lados de uma vez, sem rebuild do frontend. Detalhes em [DOCUMENTACAO.md](DOCUMENTACAO.md), seção 7.

## Tratamento de erros

O backend nunca expõe stack traces ao cliente: exceções não tratadas retornam uma mensagem genérica (500) e são logadas no servidor. Casos previstos (CoinGecko indisponível, token expirado, ativo/usuário inexistente, dados inválidos, etc.) retornam mensagens amigáveis com o status HTTP apropriado (401, 404, 400, 503).

## Roadmap

- [ ] Redis para cache distribuído de preços
- [ ] WebSocket para atualização em tempo real
- [ ] Histórico de transações (compras/vendas registradas ao longo do tempo)
- [ ] Gráficos de evolução do portfólio (Recharts já está na stack)
- [ ] Conversão para outras moedas além de BRL/USD
- [ ] Alertas de preço
- [ ] Deploy em produção (CI/CD)
- [ ] Testes automatizados (backend e frontend)
- [ ] Migrations com Alembic (hoje as tabelas são criadas via `metadata.create_all`)

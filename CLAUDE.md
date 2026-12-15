# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Keep this file current.** It is read as the authoritative summary of this platform, including by tooling
outside this repo. When a change adds or removes a service, moves a port, alters a request flow, or changes
a command below, update the affected section in the same change — before reporting the work done.

## What this is

A microservices recipe platform: users sign up, log in, and manage recipes through a Next.js
frontend; recipe events flow through Kafka into a vector store; an LLM agent uses MCP tools to
find or invent recipes from a list of ingredients. See the root `README.md` for the full
service/port table and `docs/system-design.jpg` for the diagram.

## Services and ports

| Service | Port | Responsibility |
|---|---|---|
| `frontend` | 3000 | Next.js (App Router) UI; the only thing a browser talks to |
| `consumer-api` | 8088 | Public gateway: mints/verifies the Access Token, enforces Ownership, proxies to internal services |
| `user-service` | 8081 | User CRUD, dietary restrictions/preferences (MySQL) |
| `recipe-service` | 8082 | Recipe CRUD; publishes create/update/delete events to Kafka (MongoDB) |
| `recipe-embedding-service` | 8083 | Consumes recipe events, embeds with OpenAI, ingredient-similarity search (Qdrant) |
| `discovery-agent-service` | 8084 | LangChain/LangGraph agent (`gpt-4.1-mini`) that finds or invents a recipe |
| `recipe-mcp-server` | 8085 | MCP tool `get_recipe_by_ingredient`, wraps recipe-embedding-service |
| `user-mcp-server` | 8086 | MCP tool `get_user_by_id`, wraps user-service |

Each service directory has its own README with service-specific run/test instructions — read
the relevant one before working in that service.

## Architecture: request flows worth understanding end-to-end

**Auth.** `consumer-api` is the *only* holder of `JWT_SECRET_KEY` and the only service that
mints or verifies the Access Token (`consumer-api/auth.py`). `user-service` never sees a token;
it exposes an internal-only `POST /internal/users/verify-credentials` that `consumer-api` calls
with raw credentials. Every route with `user_id` in its path goes through
`consumer-api/ownership.py`'s `require_ownership`: 401 if the Authorization header is
missing/invalid, 403 if the token's subject doesn't match the path's `user_id`. The frontend
never holds the signing secret either — `frontend/lib/session.ts` decodes the JWT payload
client-side (for routing/expiry checks only) but relies on `consumer-api` to actually verify the
signature on every request.

**Frontend session boundary.** The Access Token lives only in an httpOnly cookie between the
browser and the Next.js server (`frontend/lib/session.ts`). Next.js API routes under
`frontend/app/api/*` read that cookie via `requireSession`, then forward the token as
`Authorization: Bearer <token>` to `consumer-api` via `frontend/lib/consumer-api.ts` —
`consumer-api` never sees a cookie. `frontend/middleware.ts` redirects any page but
`/login`/`/signup` to `/login` when the session is missing/expired; each API route also
re-checks `requireSession` itself since routes can be hit directly. Route handlers wrap
consumer-api calls with `withConsumerApiErrors` (`frontend/lib/api-route.ts`) to translate a
`ConsumerApiError` into the right status/JSON shape instead of repeating try/catch per route.

**Recipe → embedding pipeline.** `recipe-service` publishes to the Kafka topic `recipe-log`
(keyed by `recipe_id`) on create/update; delete publishes a tombstone (`value=None`).
`recipe-embedding-service` consumes that topic, embeds recipe text with OpenAI
(`text-embedding-3-large`), and upserts into Qdrant, scoped by `user_id` metadata. This is the
only coupling between `recipe-service` and `recipe-embedding-service` — there's no direct HTTP
call between them.

**Discovery agent.** `discovery-agent-service` runs a LangGraph agent (`gpt-4.1-mini`) that
calls two MCP servers as tools: `recipe-mcp-server` (checks the user's existing recipes by
ingredient similarity, scoped to `user_id`, via `recipe-embedding-service`; returns at most 2
matches above 0.35 cosine similarity) and `user-mcp-server` (fetches dietary
restrictions/preferences via `user-service`). If no existing recipe matches, the agent invents
one that fits the ingredients and the user's preferences rather than returning nothing. Prompt
guardrails: always use the `user_id` passed by the caller (never one mentioned in free text),
and reject non-real ingredients or off-topic/harmful requests. Both MCP servers do no error
handling of their own — they forward the wrapped service's JSON response as-is.

**Domain vocabulary**, defined precisely because they're easy to use loosely:
- **Access Token**: the signed JWT `consumer-api` mints at signup/login; self-contained, verified without a server-side lookup. Don't say "JWT" or "session token" for this in docs/comments — those name the encoding, not the concept.
- **Ownership**: the rule that a user may only read/modify recipes and profile data filed under their own `user_id`, enforced by `require_ownership`. Narrower than "authorization" — it's this app's one specific rule, not a general permission system.
- **Hallucination** (invented-recipe path only): an invented recipe that violates the user's dietary restrictions, or is structurally nonsensical/unsafe. Doesn't apply to the found-recipe path — a wrong *found* recipe is a grounding/faithfulness bug, not a hallucination.

## Commands

### Full stack (Docker)

```bash
export OPENAI_API_KEY=sk-...
export JWT_SECRET_KEY=some-long-random-string
docker compose up --build
```

Starts MySQL, MongoDB, Kafka/Zookeeper, Qdrant, and all eight application services. App at
`http://localhost:3000`. To bring up a subset (e.g. just one service plus its deps), list the
services explicitly: `docker compose up recipe-service mongodb kafka`.

### Backend service (Python 3.12, FastAPI)

From the service directory:

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port <service-port>   # MCP servers: python <name>-server.py instead
pytest                                              # run that service's tests
```

Each service reads its downstream URLs from environment variables (see its README), with
`localhost`-based defaults for local dev, or a `.env` file in the service directory
(`python-dotenv`). Tests mock out the network/DB boundary (`respx` for HTTP, a mocked
repository or an in-memory SQLite swap for the DB) — no other services or infra need to be
running to run a single service's test suite.

### Frontend (Next.js + TypeScript)

From `frontend/`:

```bash
npm install
npm run dev     # dev server at http://localhost:3000, talks to consumer-api at localhost:8088
npm run build
npm run test    # vitest run
npx vitest run frontend/app/api/profile/route.test.ts   # single file
```

Override `CONSUMER_API_URL` if consumer-api isn't at the default `http://localhost:8088`.

### Discovery agent eval harness

`discovery-agent-service/eval` is a standalone offline eval script (not CI-gated — there is no
CI in this repo) exercising the real stack with real OpenAI calls:

```bash
docker compose up --build   # full stack must be up; OPENAI_API_KEY set
cd discovery-agent-service/eval
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python run.py
```

Seeds two real users through signup/login/recipe-create, runs the golden set, writes a report
to `results/<timestamp>.md` (gitignored). See `discovery-agent-service/eval/README.md` for what
each case category checks and a known, intentionally-unfixed finding (empty ingredient query
causes a hallucinated invention rather than a refusal).

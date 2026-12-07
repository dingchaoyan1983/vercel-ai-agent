# Frontend and backend are split: Vite client + Koa server

The app moved from a single Next.js process to a Vite React client and a Koa
server that wraps the Agent Engine facade. In development Vite proxies `/api` to
Koa; in production Koa serves `client/dist` from the same origin.

Why: the Next layer only provided a page shell and route handlers that already
spoke Web `Request`/`Response`, while the engine needs a long-lived process
(5-minute in-memory stream buffers for resume), which rules out serverless
deployment. Keeping one origin in both modes leaves the OAuth callback URL and
the `allowLocalManagement` origin check working unchanged.

Considered: staying on Next (rejected: serverless-oriented, long-lived stream
state is a poor fit) and separate deployments with CORS (rejected: extra surface
for no local gain).

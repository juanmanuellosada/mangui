# VPS migration (mangui 1 and mangui 2)

Objective: move mangui off Supabase Auth to Better Auth + own Postgres/PostgREST, following the wapy pattern. Branch `vps` (from `main`). Delivery: `ask-on-risk`, local commits only. Tests: Vitest (`npm test`), `npm run typecheck`, plus end-to-end checks against the local Docker stack.

## Specs

- **S1 (mangui 1, survey):** "Relevar: tablas, las 164 políticas de RLS, el trigger on_auth_user_created, los 6 crons de vercel.json, los buckets icons y attachments, y el webhook de Mercado Pago." Result goes to the vault note `Desplegar mis proyectos en un VPS.md`, section "mangui 1", with the survey and the decisions.
- **S2 (mangui 1, auth):** "Sumar Better Auth con email y contraseña y Google, con sus tablas en el esquema auth y la auth.uid() propia de wapy." Done when "la rama vps tiene un commit con Better Auth configurado (email y Google)".
- **S3 (mangui 2, stack):** "Armar docker-compose con app + Postgres 17 + PostgREST y el init de docker/db/init/ con el volcado de Supabase (esquema, usuarios de auth y datos), como en wapy."
- **S4 (mangui 2, users):** "Importar los 6 usuarios con sus hashes y reenlazar las cuentas de Google por email." (Survey found 7 users: 6 real + the read-only demo account.)
- **S5 (mangui 2, cleanup):** "Al cerrar: docker compose down -v y borrar los volcados con datos reales."
- **S6 (mangui 2, done):** "docker compose up levanta mangui local, entro con mi usuario (email y Google) y veo mis movimientos; está anotado en la nota como \"mangui 2\", con los commits."

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1 | inline | done | (vault note) |
| T2 | S2 | inline | pending | |
| T3 | S3, S4 | inline | pending | |
| T4 | S6 | inline | pending | |
| T5 | S5, S6 | inline | pending | |

## Log

- **L1 (2026-12-07, user request, verbatim):** "🖥️ mangui 1: relevamiento y auth propia con Google — Nota: Desplegar mis proyectos en un VPS.md (Receta paso 1, la tabla de mangui y \"wapy 1\" como modelo). Repo: ~/Documentos/Proyectos/mangui, rama nueva vps desde main. Relevar: tablas, las 164 políticas de RLS, el trigger on_auth_user_created, los 6 crons de vercel.json, los buckets icons y attachments, y el webhook de Mercado Pago. Sumar Better Auth con email y contraseña y Google, con sus tablas en el esquema auth y la auth.uid() propia de wapy. Criterio de listo: en la nota hay una sección \"mangui 1\" con el relevamiento y las decisiones, y la rama vps tiene un commit con Better Auth configurado (email y Google)." Then: "🖥️ mangui 2: Docker local con copia de la base y auth propia — Nota: Desplegar mis proyectos en un VPS.md (\"wapy 2\" como modelo). Repo: ~/Documentos/Proyectos/mangui, rama vps. Armar docker-compose con app + Postgres 17 + PostgREST y el init de docker/db/init/ con el volcado de Supabase (esquema, usuarios de auth y datos), como en wapy. Importar los 6 usuarios con sus hashes y reenlazar las cuentas de Google por email. Al cerrar: docker compose down -v y borrar los volcados con datos reales. Criterio de listo: docker compose up levanta mangui local, entro con mi usuario (email y Google) y veo mis movimientos; está anotado en la nota como \"mangui 2\", con los commits."
- **L2:** Survey done read-only via the Supabase connector and the code. Key difference from wapy: 67 client files query data from the browser, so PostgREST must be reachable by the browser → same-origin proxy route `/rest/v1/*` in the app that signs the JWT from the Better Auth session (PostgREST stays internal).

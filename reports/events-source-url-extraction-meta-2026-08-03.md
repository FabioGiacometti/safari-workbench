# Informe: `source_url` + `extraction_meta` en `events`

**Fecha:** 2026-08-03
**Estado:** Aplicado en producción (DB verificada, código en `master`)

## Motivo original

El pedido inicial fue un contrato técnico completo para una extensión de
navegador (Chesafari) que extrae datos de eventos desde Instagram y otras
páginas web, y los guarda en la base de datos existente vía el backend de
Workbench (`/api/admin/*`) — nunca contra Supabase directo, siguiendo la regla
ya establecida del proyecto de que Workbench es el único write path para
eventos `provider=manual`.

Al mapear los campos que la extensión necesita extraer (nombre, artista,
venue, fecha, precio, imagen, **URL fuente**, caption, metadata de
extracción) contra el schema real de `events`, surgió un gap concreto: **no
existía ninguna columna para registrar de dónde vino un evento** (la URL del
post de Instagram) ni para guardar metadata estructurada de la extracción
(confianza por campo, texto crudo, versión del extractor). Sin eso, la
extensión no tiene forma de:

- evitar reimportar el mismo post dos veces (más allá del `dedup_key`
  existente, que solo cubre título+venue+fecha),
- auditar de dónde salió un evento cuando algo sale mal,
- iterar sobre la calidad del extractor con datos reales.

Se decidió cerrar ese gap con una migración aditiva antes de que la extensión
empezara a escribir eventos reales, en vez de improvisar guardando la URL
dentro de `description` o `ticket_url`.

## Qué se hizo

1. **Migración** `supabase/migrations/20260803_events_source_url_extraction_meta.sql`
   ```sql
   ALTER TABLE events
     ADD COLUMN IF NOT EXISTS source_url      text,
     ADD COLUMN IF NOT EXISTS extraction_meta jsonb;
   ```
   Ambas columnas nullable, sin default, sin constraint de unicidad ni de
   forma. Aplicada manualmente por el usuario en el SQL Editor del dashboard
   de Supabase (proyecto `zvtpamjbiqsfrmiuyidl`) y verificada
   programáticamente contra la DB real (`source_url`/`extraction_meta`
   presentes y `null` en filas existentes).

2. **`src/api/handlers/events.js`** — se agregaron `source_url` y
   `extraction_meta` a `ALLOWED_CREATE_FIELDS` y `ALLOWED_UPDATE_FIELDS`, de
   modo que `POST /api/admin/` y `PATCH /api/admin/:id` ya los aceptan como
   campos opcionales. No se tocó la validación de campos requeridos
   (`title`, `venue_id`, `year`, `month`, `day` siguen siendo los únicos
   obligatorios) ni ninguna otra lógica del handler.

3. **`docs/current-event-authoring.md`** — actualizado para reflejar los
   nuevos campos opcionales en create/update, y se agregó una nota en
   "Known limitations" aclarando que el dedupe sigue basado solo en
   `dedup_key` (no en `source_url`).

## Por qué es seguro

- Cambio puramente aditivo: columnas nullable sin default no reescriben la
  tabla ni afectan filas existentes (pipeline o manuales).
- Las allowlists solo ganaron entradas nuevas — ningún caller existente que
  no mande estos campos ve cambio de comportamiento.
- Nada en el código actual lee todavía estas columnas (ni queries, ni RPCs,
  ni la vista `venues_catalog`, ni componentes de UI), así que no hay riesgo
  de romper una lectura existente.
- Safari (consumidor de lectura del feed público) no se ve afectado: sigue
  leyendo lo mismo que antes.

## Estado del repositorio

- Rama de trabajo `feat/events-source-url-extraction-meta` creada, commit
  `b70a0f5`, mergeada a `master` con merge commit `c38267a` (merge local
  `--no-ff`, sin PR de por medio — decisión explícita del usuario de ir
  directo en vez de abrir PR en GitHub) y pusheada a `origin/master`.
- Rama local borrada tras el merge (nunca existió en remoto, se pusheó
  directo a `master`).

## Pendiente / próximos pasos

Esto deja lista la base de datos y el backend para que la extensión pueda
mandar `source_url` y `extraction_meta`, pero el contrato completo discutido
en la conversación tiene piezas aún no implementadas, fuera del alcance de
este cambio puntual:

1. **Autenticación de la extensión** contra Supabase Auth (login real,
   `access_token` guardado en `chrome.storage.local`, header
   `Authorization: Bearer` en cada call a `/api/admin/*`) — no implementado,
   es UI/UX nueva del lado de la extensión.
2. **Imágenes/flyers**: hoy solo se guarda la URL externa de Instagram
   (`image_url` → `events.media`), sin descarga ni re-upload a Storage
   propio. Las URLs firmadas de `cdninstagram.com` expiran — aceptable para
   MVP, pero si esto pasa a uso sostenido conviene diseñar un bucket de
   Supabase Storage con descarga+re-upload server-side.
3. **Búsqueda por `source_url`** para dedupe UX client-side (avisar "ya
   importado" antes de llegar al 409 de `dedup_key`) no tiene endpoint
   dedicado hoy — con el volumen esperado del MVP alcanza con filtrar sobre
   `GET /api/admin/` (100 eventos más recientes), pero no escala
   indefinidamente.
4. **CORS / origen de extensión**: no verificado si el endpoint Vercel
   acepta requests desde `chrome-extension://<id>` — recomendable hacer el
   fetch desde el background/service worker de la extensión para evitarlo.

## Archivos tocados

| Archivo | Tipo de cambio |
|---|---|
| [supabase/migrations/20260803_events_source_url_extraction_meta.sql](../supabase/migrations/20260803_events_source_url_extraction_meta.sql) | Nuevo |
| [src/api/handlers/events.js](../src/api/handlers/events.js) | Modificado (2 líneas) |
| [docs/current-event-authoring.md](../docs/current-event-authoring.md) | Modificado |

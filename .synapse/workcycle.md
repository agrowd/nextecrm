# 🔄 WORK CYCLE LOG

## Current Session: 2026-12-28 (20:32 Argentina)
- **Objective:** Completar el catálogo de scraper B2B «Radar Buenos Aires» (3 rubros × 6 zonas BA) aislado de los bots de NatoH Systems, desplegar en VPS sin interrumpir `nexte-bot1` y construir la segmentación inicial en producción (cero envíos automáticos).
- **Status:** ✅ IMPLEMENTED, VALIDATED (31/31 PASS) & DEPLOYING TO VPS
- **Git Info:** master

### 76. Catálogo Scraper «Radar Buenos Aires» (3 Rubros × 6 Zonas) + Firewall `/ingest`/`/next` + Deploy VPS (`D-59`)
- **Cambios:**
  1. `server/services/geoGridScanner.js` y `server/services/aiGeoStrategist.js`: agregados `buenos_aires_radar` (6 zonas BA), `la_plata`, corredores industriales B2B en CABA/GBA/La Plata/Interior PBA y los 3 rubros `radar_acero_inoxidable`, `radar_refrigeracion` y `radar_equipamiento_gastronomico` (`productLine: 'radar'`). Modo por defecto NatoH Systems excluye rubros Radar; modo `buenos_aires_radar` / `radar_*` rota balanceadamente por las 6 zonas de Buenos Aires priorizando corredores industriales.
  2. `server/index.js`: firewall anti-mezcla en `GET /next` (`'radar.classification': { $ne: 'RADAR' }`) y clasificación + segmentación automática en `POST /ingest` para rubros Radar forzando siempre `botPaused: true` (0 envíos automáticos) y preservando proveedores B2B con teléfono fijo/web en `manual_review`.
  3. `crm-dashboard/index.html`, `crm-dashboard/app.js` y `crm-dashboard/radar.js`: selectores de `Radar Buenos Aires (6 Zonas)` y `optgroup` de los 3 rubros Radar en el Planificador GPS + botón rápido **🔎 Buscar Proveedores BA en Maps** en la sub-pestaña «Radar Buenos Aires».
- **Validación:** Sintaxis `node --check` 100% OK + **31/31** tests automatizados PASS (`16/16` `validateRadarModule.js` + `15/15` `validateRadarBuenosAires.js`, `0` envíos emitidos).

### 75. Segmentación Independiente «Radar Buenos Aires» (`D-58`)
- **Requerimiento:** Segmentación independiente «Radar Buenos Aires» reutilizando los leads existentes para proveedores de acero inoxidable, refrigeración comercial/industrial y equipamiento gastronómico en CABA y Provincia de Buenos Aires, con normalización de localidades en 6 zonas (`CABA`, `GBA Norte`, `GBA Oeste`, `GBA Sur`, `La Plata`, `Interior Bonaerense`), marcado de revisión ante ubicación o actividad indeterminada, distinción proveedor vs comprador potencial, deduplicación sin borrar leads originales, totales por rubro y zona, revisión, exportación CSV/JSON y cero envíos automáticos.
- **Implementación:**
  1. `server/services/radarBuenosAiresSegmenter.js`: normalizador exhaustivo de barrios de CABA, partidos de GBA Norte/Oeste/Sur, Gran La Plata e Interior Bonaerense (protegiendo avenidas tipo *Av. Córdoba* en CABA), detección de otras provincias (`FUERA_DE_ALCANCE`) y genéricos (`POR_REVISAR`), clasificación de segmento (`CALIFICADO_PROVEEDOR`, `EN_REVISION`, `COMPRADOR_OPORTUNIDAD`, `NO_APLICA`), deduplicación canónica y exportador CSV UTF-8 BOM.
  2. `server/models/Lead.js` (`radar.buenosAiresSegment`) y `server/routes/radarRoutes.js` (`/api/radar/segments/buenos-aires/build`, `/summary`, `/leads`, `PATCH /leads/:id`, `/export?format=csv|json`).
  3. `crm-dashboard/index.html` y `crm-dashboard/radar.js`: sub-pestaña **🗺️ Segmentación «Radar Buenos Aires»** con KPIs, matriz clickeable **Rubro × Zona**, tabla de revisión con cambio de zona/aprobación en vivo y exportación CSV/JSON.
- **Validación:** `server/tests/validateRadarBuenosAires.js` (**12/12 pasadas**) + `validateRadarModule.js` (**15/15 pasadas**) + smoke test Chrome UI (`0` errores JS, `0` envíos automáticos).

### 74. Módulo Comercial Independiente NatoH Radar (`D-57`)
- **Análisis Previo (`C:\Users\Try Hard\Desktop\Nexte\natoh-radar`):** Revisados `README.md`, `src/lib/constants.ts`, `src/modules/pipeline/matcher.ts` y `src/app/page.tsx` (nichos activos de acero inoxidable, refrigeración comercial/industrial y equipamiento gastronómico; separación estricta hecho verificado vs. inferencia; primer contacto ofreciendo muestra gratuita).
- **Implementación Aislada en `gmaps-leads-scraper` (cero impacto en NatoH Systems):**
  1. **Modelo (`server/models/Lead.js`):** Subdocumento aislado `radar` + campo `description` + índices sobre `radar.classification`, `radar.commercialStatus`, `radar.niche`, `radar.confidence`. Reutiliza registros existentes sin duplicarlos ni alterar `Lead.status` ni `getNextLead()`.
  2. **Clasificador Híbrido Reglas + IA (`server/services/radarClassifier.js`):** Identifica qué vende la empresa usando únicamente evidencia verificable (`name`, `category`, `description`, `website`, `webAudit.title`, `location`) y separa proveedores B2B (`RADAR`/`BOTH`) de compradores finales (`SYSTEMS`, ej. restaurantes/parrillas/supermercados/service doméstico) y casos sin información suficiente (`UNKNOWN`, `needsHumanReview: true`).
  3. **Biblioteca Independiente de Mensajes y Cumplimiento (`server/services/radarMessageLibrary.js`):** Variantes para `acero_inoxidable`, `refrigeracion`, `equipamiento_gastronomico` y `servicios_relacionados` basadas en el primer contacto de muestra de Martin (sin vender suscripción ni precios en frío), personalización IA opcional sobre datos verificados, selector separado para `BOTH` y verificación de exclusiones (`contactOptOut`, etiquetas `no_responder`), duplicados y autorización.
  4. **Rutas Autenticadas (`server/routes/radarRoutes.js` montado en `/api/radar` en `server/index.js`):** `GET /library`, `GET /leads`, `GET /metrics`, `POST /classify/:id`, `POST /classify-batch`, `POST /preview-message/:id`, `PATCH /leads/:id/tracking`, `POST /leads/:id/contact` (contacto individual humano con bloqueo `403`/`400`/`409` ante exclusión, `BOTH` sin elección, falta de autorización o duplicado).
  5. **Sección CRM (`crm-dashboard/index.html`, `crm-dashboard/radar.js`, hook en `crm-dashboard/app.js`):** Nueva pestaña **NatoH Radar** en sidebar, 7 KPIs + conversión por rubro (`Pendiente`, `Revisado`, `Interesado`, `Demo agendada`, `Muestra entregada`, `Cliente`, `No interesado`), filtros por clasificación/nicho/ubicación/confianza/estado, tabla de revisión humana, modal con evidencia verificable, selector dual `BOTH`, vista previa de borrador y biblioteca de plantillas.
- **Validación Ejecutada (`server/tests/validateRadarModule.js` + Smoke Test Chrome):**
  - **15/15** pruebas unitarias y de integración Express pasadas (`0` fallidas, `0` comandos reales de WhatsApp emitidos).
  - Smoke test en Chrome real de `#view-radar` y `#radarReviewModal` con **0 errores JS** en consola, botón de WhatsApp deshabilitado por defecto hasta autorización explícita.
  - **Pendiente:** Confirmación del usuario antes de commitear/desplegar al VPS.

## Previous Session: 2026-12-15 (10:25 Argentina)
- **Objective:** Solucionar fallo de apertura de tarjetas en la extensión Chrome (`⚠️ No abrió` / panel congelado en `Divinas Boutique`).
- **Status:** ✅ FIXED, VERIFIED LIVE IN CHROME & PUSHED TO MASTER
- **Git Info:** master

### 73. Fix Definitivo de Apertura de Tarjetas en Extensión Chrome `v3.3.0` (`ERR-32`)
- **Reproducción en Vivo (Chrome Real sobre búsqueda de Salta):**
  - `dispatchRealClickSequence()` (eventos sintéticos `pointerdown/mousedown/pointerup/mouseup` con `buttons: 1` antes de `.click()`) falló **0/5 (0%)** al romper `jsaction="...;clickmod:pane.wfvdle..."` de Google Maps.
  - `anchor.click()` puro, cierre `X` + `anchor.click()` y `focus() + Enter` lograron **5/5 (100%)** cada uno.
- **Cambios (`extension/content.js` rev-33, `extension/manifest.json` v3.3.0):**
  1. Reemplazado `dispatchRealClickSequence` por cadena limpia de 3 niveles (`anchor.click()` puro → `closeOpenDetailPanel()` + `anchor.click()` → `closeOpenDetailPanel()` + `focus()` + `Enter`).
  2. Corregido `waitForOpenedBusinessPanel()` para impedir retorno prematuro cuando cambia la URL pero el DOM aún muestra `prevTitle`.
  3. Agregado fallback de teléfono `.UsdlK` y limpieza del glifo `` en `address`.
- **Verificación E2E en Chrome Real:** `40` negocios únicos recolectados en Salta, primeras `4/4` fichas abiertas al primer intento (`0` reintentos, teléfonos/direcciones/categorías exactas).

## Previous Session: 2026-12-14 (10:12 Argentina)
- **Objective:** Diagnosticar y solucionar por qué `nexte-bot1` no enviaba mensajes estando conectado y en horario, incluyendo después de raspar nuevos negocios.
- **Status:** ✅ FIXED, DEPLOYED TO VPS, 77 LEADS RESTORED & LIVE DELIVERY VERIFIED
- **Git Info:** master

### 72. Fix Crítico de Comms Caído (`[comms] sendIq called before startComms`) que Quemaba Leads a `manual_review` (`ERR-31`)
- **Diagnóstico en Vivo (VPS `rascafull-crm`):**
  1. Al principio de la mañana la cola tenía `0` leads pendientes; tras raspar 77 negocios nuevos, `nexte-bot1` los procesó y en **todos** falló `isRegisteredUser()` y `getNumberId()` con `[comms] sendIq called before startComms` (308 errores = 4 × 77 leads), marcando los 77 leads válidos como `manual_review` porque los `catch` internos de `quickVerify()` tragaban el error sin disparar `SESSION_DEAD`.
- **Solución Implementada (`bot/services/whatsappChecker.js`, `bot_1..4/services/whatsappChecker.js`, `bot/index.js`):**
  1. `isFatalSessionError(err)` + pre-chequeo `client.getState()` en `quickVerify()`: cualquier fallo de `startComms` / `sendIq` / protocolo o estado degradado (`CONFLICT`/`UNPAIRED`/`TIMEOUT`) retorna `session_dead` inmediatamente sin quemar el lead. Si todos los intentos fallan con error/timeout, retorna `quick_error_retry`.
  2. `bot/index.js`: `session_dead` y `quick_error_retry` devuelven siempre el lead a `pending` (nunca `manual_review`), resetean `consecutiveAttempts` para no marcar leads como `contacted` por falso atasco, escuchan `change_state`, y alimentan el Circuit Breaker (3 `SESSION_DEAD` → reinicio limpio automático en PM2 preservando sesión).
- **Despliegue & Verificación Real en Producción:**
  1. Archivos subidos al contenedor `rascafull-crm` (`/app/bot/`), `nexte-bot1` reiniciado limpiamente (cargó WhatsApp Web `v2.3000.1058888057` conectado como `+5491157351676`).
  2. Restaurados los **77 leads** de hoy (`2026-12-14`) de `manual_review` → `pending`.
  3. Confirmado en vivo en `nexte-bot1-out.log`: `QuickVerify: {"valid":true,"method":"quick_verified"}`, generación IA 4 mensajes y envío exitoso con `ACK: 2` y 0 errores.

## Previous Session: 2026-11-26 (09:33 Argentina)
- **Objective:** Diagnosticar y solucionar el error `HTTP 500` que mostraba el scraper de Chrome (`POST /ingest`) al intentar enviar determinados negocios de Google Maps.
- **Status:** ✅ COMPLETED, SYNCHRONIZED & DEPLOYED TO VPS
- **Git Info:** master

### 71. Estratega Geográfico IA Nacional (Provincias + Capital), Guardado GPS Garantizado, Scrapeo Profundo y Motor "Analizar Todo" (`D-56`)
- **Causa/Requerimiento:** Solicitud del usuario: *"mejora el scrapeo, hace que guarde las zonas, que con ia busque por donde ir, en provincias, ademas de capital, que analice todo"*. La inspección en vivo de MongoDB mostró 5.076 leads, solo 7 zonas en `ScannedZone` (varias pisadas bajo `"Vista GPS"` por falta de resolución por coordenadas/dirección), 2.963 leads sin dossier y 2.240 sin auditoría web.
- **Implementación Técnica Realizada:**
  1. **Catálogo Nacional 18 Provincias (85+ sub-zonas) + Resolución GPS/Dirección (`server/services/geoGridScanner.js` & `ScannedZone.js`):** Cobertura de CABA, GBA Norte/Sur/Oeste, Interior PBA, Córdoba, Santa Fe, Mendoza, Patagonia Norte/Sur (Neuquén, Bariloche, Comodoro, Ushuaia), Tucumán, Salta, Jujuy, Entre Ríos, NEA (Corrientes, Misiones, Chaco), Cuyo Norte (San Juan, San Luis) e Interior Federal; resolución automática por coordenadas GPS (Haversine) + direcciones extraídas (`sampleAddresses`) + limpieza de sinónimos históricos + `syncZonesFromLeads(Lead)`.
  2. **Estratega Geográfico IA con ChatGPT + Motor "Analizar Todo" (`server/services/aiGeoStrategist.js` & `server/index.js`):** Analiza toda la base por provincia, saturación, rubro, falta de web y aprendizajes de No Interesados, reconstruye `ScannedZone` desde el histórico, completa Dossiers/Scores y auditorías web pendientes, y genera con `gpt-4o-mini` una **Hoja de Ruta IA Nacional de 12 destinos vírgenes** (`Config: ai_route_plan`) seguida automáticamente por `GET /api/scraper/next-target`.
  3. **CRM Dashboard (`index.html` & `app.js`):** Panel visual de **Hoja de Ruta IA Nacional** con mapa de saturación por provincia (🟢 Virgen / 🟡 Parcial / 🔴 Saturado), 12 tarjetas de destinos con justificación de ChatGPT y botón **`🧠 Analizar Todo + Ruta IA`**.
  4. **Extensión Chrome Pro IA `v3.1.0` (`manifest.json`, `background.js`, `popup.html`, `popup.js`, `content.js`):** Salto de anuncios patrocinados, descarte de negocios cerrados permanentemente, soporte de ficha única, extracción robusta de teléfonos (`data-item-id="phone:tel:"`), horarios (`openingHours`), expansión de reseñas ("Más"), checkpoints de zona cada 6 tarjetas con coordenadas GPS + `sampleAddresses`, y botón **`🧠 Analizar Toda la Base + Recalcular Ruta IA`**.

### 70. Rediseño Completo Extensión Chrome Pro v3.0 + Fix Loop de Tarjetas (Abajo→Arriba) + Gestor de Lugares en CRM (`D-55`, `ERR-23`, `ERR-24`)
- **Causa/Requerimiento:** Solicitud del usuario: mejorar UI/UX y funcionamiento de toda la extensión, guardar y evitar repetir lugares ya raspados (configurables y accesibles desde el CRM) y solucionar el problema de que el scraper volvía hacia arriba repitiendo tarjetas (incorporando raspado de abajo hacia arriba).
- **Implementación Técnica Realizada:**
  1. **Backend & Memoria de Lugares (`ScannedZone.js`, `geoGridScanner.js`, `server/index.js`):**
     - Esquema `ScannedZone` corregido (`center.lat/lng` opcionales + `lastScannedAt`, `scanCount`, `searchQuery`, `googleMapsUrl`, `scrapeDirection`, `duplicatesSkipped`).
     - Configuración persistente `scraper_config` (lugares propios, rubros propios, ciudades/rubros habilitados, dirección por defecto `bottom-up`, velocidad y reglas anti-repetición).
     - Nuevos endpoints: `GET/PUT /api/scraper/config`, `GET /api/scraper/pending-targets`, `DELETE /api/scraper/zones-history/:id`, `POST /api/scraper/check-zone` y `POST /api/scraper/check-places` (pre-chequeo por lote de leads ya existentes en MongoDB).
  2. **CRM Dashboard (`crm-dashboard/index.html` & `crm-dashboard/app.js`):**
     - Nuevo Modal **Gestor & Configurador de Lugares del Scraper** con 3 pestañas: Lugares ya Escaneados (con buscador, link a Maps y botón `Liberar`), Configurador de Lugares/Rubros Propios y Reglas de la Extensión, y Próximos Lugares Vírgenes.
  3. **Extensión Chrome Pro v3.0 (`manifest.json`, `background.js`, `popup.html`, `popup.js`, `content.js`):**
     - UI/UX dark SaaS con 3 pestañas (`Auto GPS`, `Zonas CRM`, `Cola Manual`), banner de progreso en vivo con Pausa/Reanudar, logs persistentes y acceso 1-clic al CRM.
     - HUD flotante en Google Maps arrastrable, colapsable, con indicador en vivo de zona virgen vs ya escaneada y badges visuales por tarjeta (`✅ Guardado`, `🔄 En CRM`, `🚫 Sin tel.`).
     - Fix definitivo del loop que saltaba arriba: deduplicación estricta por `PlaceKey` único + raspado **Abajo → Arriba (`bottom-up`)** por defecto + búsqueda viva del nodo DOM + pre-chequeo batch contra MongoDB.

### 69. Fix de `HTTP 500` en `POST /ingest` por Duplicados sin Teléfono (`E11000 duplicate key error: name_1_phone_1`)
- **Causa Raíz Detectada en Logs de Producción (`nexte-backend-error.log`):**
  1. Cuando el scraper encontraba un negocio en Google Maps **sin número de teléfono** (`phone: ""`), como `"ZETTA BEBIDAS - Mayorista Y Minorista de Bebidas"` o `"Distribuidora Mayorista JM"`, el endpoint `POST /ingest` en `server/index.js` solo chequeaba duplicados si `cleanSuffix.length >= 8` o `if (effectivePhone)`.
  2. Al ser `effectivePhone === ""`, `exists` quedaba en `null` (saltándose el chequeo de duplicados) e intentaba hacer `await Lead.create({ name, phone: "" })`.
  3. Como ese negocio sin teléfono ya había sido scrapeado y guardado antes como `discarded`, MongoDB arrojaba `MongoServerError: E11000 duplicate key error collection: gmaps-leads-scraper.leads index: name_1_phone_1 dup key: { name: "...", phone: "" }`, devolviendo `HTTP 500` a la extensión de Chrome (la cual además reintentaba 3 veces antes de seguir).
- **Solución Realizada (`server/index.js`):**
  1. Se amplió la búsqueda de `exists` en `POST /ingest` para incluir `{ name: leadData.name, phone: effectivePhone }` (especialmente cuando `effectivePhone` es `""`).
  2. Se envolvió `await Lead.create(...)` en un `try / catch` específico para `createErr.code === 11000`, contabilizándolo limpiamente como `duplicates++` y respondiendo `HTTP 200 OK` en lugar de `HTTP 500`.

## Previous Session: 2026-11-17 (14:15 Argentina)
- **Objective:** Transformar el sitio web `https://natohsystems.com` (`/srv/natohsystems`) y toda la secuencia de mensajes de WhatsApp (`aiTextGenerator.js`, `painAnalyzer.js`, `closerCopilot.js`, `server/index.js`) al **idioma real del dueño de negocio (cero tecnicismos)**, incorporando el servicio mensual del **Agente IA #1 (Respondedor 24/7 en WhatsApp y Web - $115.000/mes)** y el **Doble Agente IA (Respondedor + Gestor automático) con el Sistema CRM, Agenda de Turnos o Gestor de Pedidos Incluido ($175.000/mes)**, junto con las opciones de pago único (Web $250.000 y Sistema $350.000) (`D-48`).
- **Status:** ✅ COMPLETED, SYNCHRONIZED & DEPLOYED TO VPS
- **Git Info:** master

### 68. Auditoría y Optimización Integral de Subpáginas (`/servicios`, `/casos-de-exito`, `/plataforma`, `/productos/*`, `404`, `AuditExpress`)
- **Causa/Requerimiento:** Solicitud del usuario: *"busca mas cosas que mejorar y hacelo"*. El escaneo completo del sitio detectó que las subpáginas carecían de `metadata`/`canonical` propias y de etiqueta `<main>`, `app/not-found.tsx` seguía mostrando *"Nexte Marketing"* con fondo blanco, `/servicios` y `/plataforma` tenían precios viejos (`$95.000/mes`), `/productos/nexteweb` tenía `$390.000`, `AuditExpress` no enlazaba a `/demos` con el nombre auditado y persistía jerga técnica (`Next.js`, `React`, `PageSpeed`, `Docker`, `PostgreSQL`, `TipTap`, `ERP`) en `data/success-cases.ts`, `components/success-cases.tsx` y `/productos/ejemplos/*`.
- **Implementación Técnica Realizada (20 archivos en `/srv/natohsystems`):**
  1. **Layouts SEO + Canonical por Ruta:** Creados `layout.tsx` con `title`, `description`, `openGraph` y `alternates.canonical` propios para `/servicios`, `/casos-de-exito`, `/plataforma`, `/productos/nexteweb`, `/productos/ejemplos` y `/productos/natoh`, más `<main>` semántico en todas las vistas.
  2. **Rediseño Dark 404 (`app/not-found.tsx`) y Manifests (`app/manifest.ts`, `public/manifest.json`, `components/footer.tsx`):** Eliminada la referencia a *"Nexte Marketing"* y fondo blanco en `404`, incorporando tema `#0D0D0D`, `Navbar`, `Footer` y acceso directo a `/demos`.
  3. **Embudo Personalizado en `AuditExpress` (`components/audit-express.tsx`):** Al auditar una web en `/`, ahora aparece el botón **`Probar Demo IA con mi Negocio`** que abre `/demos?negocio=...` pre-cargado con el nombre detectado.
  4. **Unificación de Precios 2026, Cero Jerga Técnica y Enlaces a `/demos` en Todo el Sitio:** Corregidos `$95.000` → `$115.000 / $175.000` en `/servicios` y `/plataforma`, `$390.000` → `$350.000` en `/productos/nexteweb`, `$350.000` en Pila 3 de `/plataforma`, y eliminadas todas las menciones a `Next.js`, `PageSpeed`, `Docker`, `PostgreSQL`, `Tailwind`, `Vite + React`, `TipTap` y `ERP` en `data/success-cases.ts`, `components/success-cases.tsx` y `/productos/*`.

### 67. Upgrade Integral UI/UX/SEO del Inicio (`/`) e Integración Total con `/demos` (`D-50`)
- **Causa/Requerimiento:** Auditoría de `natohsystems.com/` mostró que `/demos` heredaba `<link rel="canonical" href="https://natohsystems.com/">` del root layout, faltaba en `sitemap.ts`/`robots.txt`, el inicio solo tenía 2 enlaces a `/demos` arriba (ninguno en rubros/planes/footer), el botón `☰` móvil tenía bajo contraste y los widgets flotantes tapaban las tarjetas del Hero y la grilla de precios.
- **Implementación Técnica Realizada (`/srv/natohsystems` en VPS):**
  1. **SEO Técnico & Schemas (`app/layout.tsx`, `app/page.tsx`, `app/demos/layout.tsx`, `app/sitemap.ts`, `public/robots.txt`)**:
     - Eliminado `alternates.canonical` global de `layout.tsx` y movido por ruta (`/` en `app/page.tsx` y `/demos` en `app/demos/layout.tsx`).
     - Actualizados `<title>`, `<meta description>` (<155 chars), `OfferCatalog` JSON-LD con los **4 planes** (`$115k`, `$175k`, `$250k`, `$350k`) sin jerga técnica (`Next.js`), más `SoftwareApplication` en `/demos` y `FAQPage` (5 preguntas reales) en `/`.
     - Añadido `/demos` a `sitemap.ts` (prioridad `0.95`) y `Allow: /demos` en `robots.txt`.
  2. **Integración Total de `/demos` en `/` (`app/home-client.tsx`, `components/nexte-ia-showcase.tsx`, `components/footer.tsx`)**:
     - Escalado a **23 enlaces** directos hacia `/demos` desde `/` (Hero, `NexteIaShowcase` CTA + 4 chips de rubros + enlace inferior, Planes `$115k`/`$175k`, las **8 tarjetas clickeables de rubros** hacia `?rubro=...`, tarjeta puente `DemoAndWebBridgeCard` y `Footer` sin *"En Construcción"*).
     - Añadido `<main>`, corregida jerarquía `h1 -> h2 -> h3` en `#diagnostico-web` y `ProjectsTicker`, y eliminados los `<img>` vacíos en las ondas decorativas del Hero.
  3. **UI/UX Móvil y Flotantes (`components/navbar.tsx`, `components/natoh-float.tsx`, `components/whatsapp-float.tsx`)**:
     - Botón hamburguesa móvil con alto contraste (`min-w-[44px] min-h-[44px] bg-white/10 border-purple-500/40 text-white`).
     - Widgets flotantes ocultos en Hero (`scrollY <= 420`) y coordinados con evento `whatsapp_float_state` para nunca colisionar entre sí.
- **Verificación Visual & SSR (`1440×900` y `390×844`):** `next build` (0 errores, 41 rutas), verificación SSR SEO (`/`, `/demos`, `sitemap.xml`, `robots.txt`) y capturas reales post-deploy confirmando `final_step_160.png` (Hero móvil limpio sin flotantes ni desbordes) + ajuste final sin backticks en `home-client.tsx`.

### 66. Corrección Completa UX/UI Desktop & Móvil + Bugs Críticos de Navegación en `/demos` (`ERR-27`, `ERR-28`)
- **Causa/Requerimiento:** Auditoría real en desktop (`1440×900`) y móvil (`390×844`) detectó bloqueo del selector de rubros cuando había `?rubro=` en URL, ruptura global de `position: sticky` por `overflow-x-hidden`, desnivel de columnas en `Tu Web + Chat`, pill huérfano en escritorio, vista vacía sin guía en Tab 2 de CRM y contraste desigual en sliders ROI.
- **Implementación Técnica Realizada (`/srv/natohsystems` en VPS):**
  1. **Bug URL-Lock en `DemoUrlSync` (`app/demos/page.tsx`)**: Referencia estable vía `onParamsRef = useRef(onParams)` con `[r, n]`, permitiendo cambiar libremente entre los 8 rubros aun entrando por `?rubro=odontologia&negocio=...`.
  2. **Sticky Pinning Global (`app/layout.tsx` & `app/globals.css`)**: Reemplazado `overflow-x-hidden` → `overflow-x-clip` (`overflow-x: clip`), restaurando `Navbar` (`sticky top-0`) y el switcher móvil (`sticky top-16`, fijado en `y = 64px` comprobado).
  3. **Pulido Desktop y Móvil (`app/demos/page.tsx` + `globals.css`)**: Grilla simétrica `4×2` (`sm:grid-cols-4`), cabecera del chat en 1 sola línea en móvil, botones activos reales en `Web + Chat` + normalización de tildes en URL mockup, estado vacío informativo en Pestaña 2 CRM, títulos Kanban sin huérfanos, `demo-dark-scroll`, `whitespace-nowrap shrink-0` en Gastronomía, feedback de micrófono/grabación + `toastTimerRef`, e igualación visual de `.roi-slider` + badge ROI en 1 línea.
- **Verificación Visual Real (`1440×900` + `390×844`):** Compilado en VPS (`npm run build` + `pm2 restart natohsystems`) y verificado con capturas [final_step_89.png](file:///C:/Users/Try%20Hard/.gemini/antigravity/brain/e5927738-8113-4797-99f7-08d76501456f/browser_evidence/fdb59ab2-c377-46da-b0bb-8feba16a3949/final_step_89.png) y [final_step_108.png](file:///C:/Users/Try%20Hard/.gemini/antigravity/brain/e5927738-8113-4797-99f7-08d76501456f/browser_evidence/fdb59ab2-c377-46da-b0bb-8feba16a3949/final_step_108.png).

### 65. Optimización Móvil 390×844 y Guía Visual de 3 Pasos en `/demos` (`/srv/natohsystems`)
- **Causa/Requerimiento:** En celulares (`390×844`), las burbujas flotantes (`NatoHFloat` + toast y `WhatsAppFloat`) tapaban la tabla de precios de la calculadora ROI, el formulario `?negocio=` abierto empujaba el chat fuera de la primera pantalla (`y = 978px`) y faltaba una guía rápida arriba + cambio simple entre Chat IA y Sistema sin scroll anidado.
- **Implementación Técnica Realizada (`/srv/natohsystems` en VPS):**
  1. **`components/natoh-float.tsx` y `components/whatsapp-float.tsx`**: Ocultados automáticamente cuando `pathname?.startsWith("/demos")` para evitar superposiciones sobre la demo interactiva y precios móviles.
  2. **`app/demos/page.tsx`**:
     - **Guía visual rápida en 3 pasos** arriba del selector (*1. Elegí rubro / o tus precios · 2. Probá el Chat / texto, audio o seña · 3. Mirá Sistema / se actualiza solo*).
     - **Selector de 8 rubros en grilla 2×4 (`grid-cols-2`)** en móviles sin ícono SVG duplicado, y barra `✨ {negocio} · Editar precios` + `Copiar` en una sola fila con formulario colapsado por defecto.
     - **Switcher móvil `1. Chat WhatsApp` / `📊 2. Sistema` (`lg:hidden`)** con badge pulsante `¡Nuevo!`, banner `⚡ Sistema actualizado ... Ver →` dentro del chat y cambio automático entre paneles al interactuar desde cualquiera de los dos lados.
     - Eliminado el scroll interno anidado en móvil (`lg:max-h-[440px] lg:overflow-y-auto`), textos neutralizados (sin `"izquierda/derecha"`), botones táctiles ampliados (`min-h-[40-44px]`) y espaciado corregido en sliders y valores oficiales ROI (`whitespace-nowrap shrink-0` + `gap-3`).
- **Verificación Visual Real (`390×844` vía Playwright):** Compilado en VPS (`npm run build` + `pm2 restart natohsystems`) y validado con capturas (`final_step_42.png` y `final_step_53.png`): 0 overflow horizontal (`374.67px`), 0 overlays superpuestos y actualización en vivo de turno `Jue 17:00 hs` (`🤖 Reservado por IA`).

### 64. Sala de Demos Interactivas en Vivo (`natohsystems.com/demos`) con OpenAI Real, Whisper, Vision y Copiloto Personalizado (`D-49`)
- **Causa/Requerimiento:** Prospectos que respondían `"Sí"` pidiendo ver un ejemplo real (como *ONE Smile Odontología Trifiro*) necesitaban poder probar en vivo los 2 Agentes de IA + el Sistema (Turnero / CRM / Stock / Carta QR) con Inteligencia Artificial real y adaptado a su propio negocio.
- **Implementación Técnica Realizada (`/srv/natohsystems` + `rascafull`):**
  1. **Motor Backend de Demos en Vivo (`app/api/demos/chat/route.ts` y `app/api/demos/transcribe/route.ts`)**:
     - Conectado a OpenAI real (`gpt-4o-mini` con soporte multimodal Vision para leer capturas de comprobantes de transferencia bancaria/Mercado Pago + `whisper-1` para notas de voz en WhatsApp).
     - Consciente del estado en vivo (`freeSlots`, `takenSlots`, `stock`): evita doble reserva en horarios ocupados, descuenta stock real al tomar pedidos y devuelve `agent2Action` + `ownerAlert`.
  2. **Interfaz Dual Ultra-Vendible (`app/demos/page.tsx`)**:
     - **8 Presets por Rubro:** `odontologia`, `estetica`, `taller`, `mayorista`, `gastronomia`, `ecommerce`, `inmobiliaria`, `crm`, además de personalización instantánea por URL (`?rubro=...&negocio=...`) o barra **"Efecto Espejo"** (nombre y precios reales del cliente).
     - **Vistas Específicas del Sistema (Columna Derecha):** Grilla horaria real para Turneros, Stock + Remitos en vivo para Mayoristas/Tiendas, Tablero Kanban de 3 columnas + botón `"Simular 24 hs"` para CRM, y Comandas + Comparador de Ahorro vs apps de delivery para Gastronomía.
     - **Experiencia WhatsApp + Web + Control Humano:** Switch `WhatsApp IA` vs `Tu Web + Chat`, botón `Pausar IA / Modo Humano`, envío/simulación de comprobante de seña, grabación de audio, recordatorios bidireccionales y calculadora de retorno.
  3. **Alineación Total del Sitio (`natoh-float.tsx`, `api/natoh/chat/route.ts`, `casos-de-exito/page.tsx`, `success-cases.tsx`) & Copiloto (`closerCopilot.js`)**:
     - Se eliminaron precios viejos y jerga técnica del chat flotante y casos de éxito, enlazando directo a `/demos`. `closerCopilot.js` genera links con `&negocio=` automáticamente.

### 63. Rediseño Comercial de `natohsystems.com` y Mensajes WhatsApp: Doble Agente IA + CRM/Turnero Incluido en Idioma Dueño (`D-48`)
- **Causa/Requerimiento:** Solicitud del usuario: *"analiza el sitio web de https://natohsystems.com , hay que agregar y ofrecer el servicio mensual de agente de ia que responda y otro que gestione un crm que tambien se le ofrece, o turnero o lo que sea que necesite el servicio. Pasar todo a idioma del publico objetivo . Pensaaaaa"* y *"me parece bien, aplicalo tambien en el envio de los mensajes"*.
- **Implementación Técnica Realizada:**
  1. **Generador de Mensajes de WhatsApp y Dossiers (`bot/services/aiTextGenerator.js`, `bot_1..4`, `server/services/painAnalyzer.js`, `server/services/closerCopilot.js`, `server/index.js`)**:
     - Se eliminaron todos los términos técnicos de programación y se redactaron los ganchos y propuestas en el lenguaje cotidiano del dueño de negocio (contestar rápido en WhatsApp fuera de horario, no perder ventas por tardar en pasar precios, no olvidar el seguimiento de presupuestos y evitar que los clientes falten a los turnos).
     - Se incorporó la oferta del **Agente IA #1 (Respondedor 24/7 por $115.000/mes)** y el **Doble Agente IA + Sistema CRM, Turnero o Pedidos Incluido ($175.000/mes)**, además de las opciones de pago único (**Página Web Profesional $250.000** y **Sistema a Medida $350.000**).
  2. **Sitio Web Oficial `https://natohsystems.com` (`/srv/natohsystems` en VPS)**:
     - Actualización integral de `app/page.tsx`, `components/nexte-ia-showcase.tsx`, `data/services-info.ts`, `app/servicios/page.tsx` y `components/navbar.tsx` al idioma del público objetivo:
       * Hero enfocado en *"Que ningún cliente se vaya sin respuesta. Que ninguna venta quede sin seguimiento."*
       * Simulador interactivo mostrando en cada caso real: **1) Qué responde el Agente IA #1 en WhatsApp en <15s** y **2) Qué guarda/agenda automáticamente el Agente IA #2 en el CRM o Turnero incluido**.
       * Grilla de 4 Planes claros (Agente IA Respondedor 24/7 $115.000/mes, Doble Agente IA + CRM/Turnero/Web Incluido $175.000/mes, Página Web Pago Único $250.000, y Sistema de Gestión / Stock a Medida $350.000).

## Previous Session: 2026-11-16 (20:05 Argentina)
- **Objective:** Diagnosticar por qué `bot_1` no envió mensajes hoy y blindar el auto-arranque de `nexte-bot1` ante reinicios del VPS o contenedor Docker (`ERR-26`).
- **Status:** ✅ COMPLETED, SYNCHRONIZED & DEPLOYED TO VPS
- **Git Info:** master

### 62. Auto-Arranque Persistente de `nexte-bot1` tras Reinicio de VPS/Docker (`ERR-26`)
- **Causa/Requerimiento:** El contenedor/VPS se reinició y `ecosystem.config.js` solo levantaba `nexte-backend` y `nexte-frontend` en `pm2-runtime`, dejando `nexte-bot1` apagado hasta que alguien lo iniciara manualmente.
- **Implementación Técnica Realizada:**
  1. Se incorporó `nexte-bot1` en `ecosystem.config.js` con `AUTO_START: "true"` y `BOT_INSTANCE_ID: "bot_1"`.
  2. Se añadió un **Auto-Start Watchdog** en `server/index.js` que 10s después de conectar a MongoDB verifica si existe `bot/sessions/session-bot_1` y si `bot_1` no está conectado, iniciando `nexte-bot1` automáticamente en PM2.
  3. Se actualizó `ProfileManager` (`bot/services/profileManager.js`) para limpiar `DevToolsActivePort` además de `SingletonLock/Cookie/Socket` y procesos `session-bot_1`, y se amplió la ventana horaria vespertina de `rateLimiter.js` hasta las 21:00-21:30 hs.

## Previous Session: 2026-11-13 (10:55 Argentina)
- **Objective:** Eliminar al 100% cualquier mención a estrellas (`⭐`), calificaciones numéricas (`3.8`, `5`) y cantidad de reseñas (`sin reseñas`, `reseñas`) en los mensajes salientes de WhatsApp y en los Dossiers IA (`aiTextGenerator.js`, `painAnalyzer.js`, `/api/ai-config` y limpieza automática en MongoDB), además de blindar la extracción de cabecera en `extension/content.js` y evitar envíos de URLs en frío (`D-46`, `D-47`).
- **Status:** ✅ COMPLETED, SYNCHRONIZED & DEPLOYED TO VPS
- **Git Info:** master

### 61. Eliminación Total de Estrellas/Reseñas y Links en Mensajes Salientes + Fixes de Cola y CRM
- **Causa/Requerimiento:**
  1. El bot envió mensajes diciendo *"tiene una calificación de 5 ⭐ / 3.8 ⭐ pero sin reseñas"* a negocios que sí tenían reseñas y otra calificación (ej. Odonto Andino con 4.7 ⭐).
  2. Causa raíz comprobada: En `extension/content.js`, `main.querySelector('div.F7nice...')` podía capturar una tarjeta de la lista lateral de resultados en vez del encabezado del local abierto (`div.TIHn2`), y cuando `reviewCount` quedaba en `null`, la plantilla `${lead.reviewCount || 0} reseñas` en `painAnalyzer.js` y `aiTextGenerator.js` le inyectaba **`0 reseñas`** al prompt de OpenAI y al `dossier.consultativeHook`.
- **Implementación Técnica Realizada:**
  1. **Eliminación Total en Generador IA y Fallbacks (`bot/services/aiTextGenerator.js` y `bot_1..4`)**:
     - Se quitó por completo la línea `- Calificación Maps:` del prompt de OpenAI para que la IA jamás reciba ni mencione estrellas ni cantidad de reseñas.
     - Se añadió la regla obligatoria `PROHIBIDO MENCIONAR ESTRELLAS (⭐), CALIFICACIONES O RESEÑAS` y `PROHIBIDO INCLUIR LINKS O URLs`.
     - Se añadió `isForbiddenHookOrPain()` y filtro post-generación que descarta cualquier `consultativeHook` o mensaje que contenga `reseña`, `estrella`, `calificación`, `⭐` o links `.com`.
  2. **Eliminación en Generador de Dossier (`server/services/painAnalyzer.js` y `server/index.js`)**:
     - Se removieron todas las referencias a `lead.rating` y `lead.reviewCount` de `buildHeuristicDossier()` y `analyzeLeadPains()`.
     - Se actualizó `/api/ai-config` y se agregó en el arranque de MongoDB (`server/index.js`) una limpieza automática de todos los leads cuyos `dossier.consultativeHook` o `painPoints` pre-existentes mencionaban reseñas o estrellas.
  3. **Fix de Extracción de Cabecera en Extensión (`extension/content.js`)**:
     - Se restringió la lectura de `rating` y `reviewCount` exclusivamente al contenedor de cabecera del detalle activo (`div.TIHn2, div.lMbq3e`) y nunca se fuerza `0` cuando no hay dato.

## Previous Session: 2026-11-12 (14:25 Argentina)
- **Objective:** Análisis integral y potenciación punta a punta del sistema (Extensión Chrome "a mano" con HUD en Google Maps, Backend de Calificación y Lead Scoring B2B, Catálogo de 20 Rubros y Dossier IA alineado a `natohsystems.com`, Bot WhatsApp y Dashboard CRM) para maximizar la captación de clientes objetivo de NatoH Systems.
- **Status:** ✅ COMPLETED, SYNCHRONIZED & DEPLOYING TO VPS
- **Git Info:** master

### 60. Evolución Integral para Captación B2B NatoH Systems (`natohsystems.com`)
- **Causa/Requerimiento:** Solicitud del usuario: *"analiza todo el sistema y sin salir de la estructura de scrappear por google maps 'a mano' mejora cada parte del sistema, back, front y nuevas cosas que sirvan y mejoren la captacion de clientes objetivo (que son los de natohsystem.com) analiza todo"*.
- **Implementación Técnica Realizada:**
  1. **Extensión Chrome rev-27 con HUD Flotante In-Page en Google Maps (`extension/content.js`, `extension/background.js`)**:
     - Se mantiene 100% la estructura de raspar en el navegador "a mano", pero ahora Google Maps muestra un **HUD Flotante interactivo (`#natoh-gmaps-hud`)** en la esquina inferior derecha.
     - Permite ver en vivo cuántas tarjetas hay cargadas en la vista actual de Maps, cuántos leads calificados se enviaron en la sesión, cuál fue el último negocio extraído, etiquetar rubro/zona al vuelo y ejecutar **`📍 Raspar Esta Vista de Maps`**, **`🤖 Siguiente Zona GPS`** o **`⏹️ Detener`** sin siquiera abrir el popup de la extensión.
     - Detección en la ficha de Google Maps de enlaces que en realidad son Instagram, Facebook, Linktree, PedidosYa, Tiendanube o WhatsApp (`externalPlatform`, `instagramUrl`, `facebookUrl`).
     - Corrección en `background.js` de la lectura de `const targetObj = data?.target || data` en `/api/scraper/next-target`.
  2. **Agente 1: 20 Rubros B2B/PyME NatoH Systems & Filtros a Demanda (`server/services/geoGridScanner.js`)**:
     - Ampliación de `RUBROS_CATALOG` a 20 verticales de alto ticket para `natohsystems.com`: Distribuidoras y Mayoristas, Corralones y Ferreterías Industriales, Logística y Transporte, Fábricas y Metalúrgicas, Concesionarias de Autos, Talleres y Repuestos, Clínicas y Policonsultorios, Odontología, Centros de Estética, Veterinarias, Inmobiliarias y Desarrolladoras, Hoteles y Alojamientos, Institutos y Academias, Estudios Jurídicos/Contables, Arquitectura/Constructoras, Restaurantes/Bares, Mueblerías/Deco, Indumentaria, Gimnasios y Peluquerías.
     - Soporte de filtrado combinado por `city` y `rubro` en `getNextRecommendedTarget(city, rubro)` y nuevo endpoint `GET /api/scraper/catalog`.
  3. **Agente 2: Clasificador de Falsas Webs y Auditor Profundo (`server/services/webScraper.js`, `phoneValidator.js`)**:
     - `classifyExternalUrl()` detecta negocios que ponen Instagram, Facebook, Linktree, PedidosYa o links de WhatsApp como su "sitio web" en Google Maps, marcándolos con `isSocialOnly: true` y `hasWebsite: false` para que la IA les ofrezca crear su propio sitio/sistema en lugar de tratar a Instagram como una web corporativa.
     - Extracción automática de enlaces `instagramUrl` y `facebookUrl` desde el HTML del sitio del cliente, más detección de turneros (`hasBookingSystem`), chatbots (`hasChatWidget`), adaptabilidad móvil (`isMobileResponsive`) y tiempo de respuesta (`loadTimeMs`).
     - Descarte automático de líneas gratuitas `0800`/`0810` sin WhatsApp en `phoneValidator.js`.
  4. **Agente 3: Motor de Lead Scoring B2B (0-100) y Cola Priorizada (`server/services/painAnalyzer.js`, `server/models/Lead.js`, `server/index.js`)**:
     - Nueva función `calculateLeadScore(lead, dossier)` que puntúa cada prospecto de 0 a 100 (`priorityTier: 'hot' | 'warm' | 'cold'`) según teléfono móvil válido (+25), rubro objetivo NatoH (+20), brecha digital/falta de web o sistema (+22), tracción comercial en reseñas (+18) y minería de quejas operativas en reseñas de clientes (+15).
     - `GET /next` ahora ordena por `{ leadScore: -1, createdAt: 1 }` para que los bots de WhatsApp contacten siempre primero a los prospectos `🔥 HOT` de mayor conversión y ticket.
     - Nuevo endpoint `POST /api/leads/:id/prioritize` para subir cualquier lead a Score 100 con 1 clic desde el CRM.
  5. **Agente 4 & 5: Secuencias y Copiloto NatoH Systems (`bot/services/aiTextGenerator.js`, `server/services/closerCopilot.js`)**:
     - Incorporación de la solución `software_custom_erp` (Sistemas de Gestión ERP/CRM, Stock, Pedidos y Cotizador IA a medida) y referencias directas a `https://natohsystems.com` y `https://nextemarketing.com`.
     - Sincronizado en `bot/`, `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`.
  6. **Frontend CRM (`crm-dashboard/index.html`, `crm-dashboard/app.js`)**:
     - Selectores interactivos de **Ciudad** y **Rubro NatoH** en la tarjeta del Agente 1 + modal **🗺️ Historial de Zonas**.
     - Filtros en la tabla de Leads por **Solución NatoH**, **Prioridad (`🔥 Hot Leads`)** y **Orden por Score B2B**, badges de puntaje (`🔥 88 pts`), badges de redes/plataformas (`📸 Solo IG`, `🌳 Linktree`, `🛵 PedidosYa`) y botón **⚡ Priorizar en Cola**.
     - Nuevos snippets rápidos en el chat: **`🏢 Portfolio NatoH Systems`** y **`⚙️ Sistema ERP/CRM PyME`**.

## Previous Session: 2026-10-07 (15:20 Argentina)
- **Objective:** Finalización completa de las Fases 2 a 5 de la Arquitectura Multi-Agente de Inteligencia Autónoma (Plan de Agentes). Integración frontend en el CRM Dashboard (Copiloto IA de cierre en vivo con 1-clic, previsualización de 4 mensajes personalizados, gestión de dossiers comerciales por lead y en lote, y mitigación de espacio de compilación Docker en VPS).
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 59. Finalización e Integración de las Fases 2 a 5 Multi-Agente
- **Causa/Requerimiento:** Solicitud del usuario: *"Segui con la fase dos o hasta terminar"*, buscando que el sistema extraiga la mayor cantidad de clientes en Google Maps sin toparse con el límite de 120, audite si tienen web, detecte sus dolores operacionales y necesidades de sistemas con IA, arme una propuesta personalizada y asista al operador en el cierre de ventas sin errores ni alucinaciones.
- **Implementación Técnica Realizada:**
  1. **Agente 1 (Minero Masivo GPS - `server/services/geoGridScanner.js`)**:
     - Creado motor de micro-cuadrículas GPS para eludir el límite artificial de 120 resultados por búsqueda de Google Maps.
     - 9 zonas preconfiguradas de alta densidad comercial en Argentina (CABA, GBA Norte, GBA Sur, GBA Oeste, La Plata, Córdoba, Rosario, Mendoza, Mar del Plata).
     - Endpoints `/api/scraper/cities` y `/api/scraper/generate-grid` para disparar exploraciones masivas.
  2. **Agente 2 & 3 (Auditor Forense & Estratega de Oferta - `server/services/painAnalyzer.js`)**:
     - Auditoría de debilidades web, tecnologías faltantes, píxeles y minería de reseñas negativas/cuellos de botella en Google Maps.
     - Generación del `dossier` comercial que determina la solución Nexte recomendada (`software_sistemas`, `asistente_turnos`, `web_redisenio`, `ecommerce_pedidos`, `ia_natoh`), el gancho consultivo específico (`consultativeHook`) y la oferta sugerida con tarifas de Otoño 2026.
     - Endpoints `/api/leads/:id/analyze-dossier` y `/api/leads/batch-analyze-dossier` para generación individual y masiva.
  3. **Agente 4 (Prospector Consultivo - `bot/services/aiTextGenerator.js`)**:
     - Secuencia dinámica de 4 mensajes generada con `gpt-4o-mini` y anclada al dossier del lead (Mensaje 1: Gancho, Mensaje 2: Solución, Mensaje 3: Propuesta & Promo, Mensaje 4: Cierre & Portfolio).
     - Endpoint `/api/leads/:id/preview-sequence` para que el operador pueda previsualizar exactamente los 4 mensajes antes o después del envío.
  4. **Agente 5 (Copiloto Closer Híbrido - `server/services/closerCopilot.js`)**:
     - Detección en tiempo real de 7 intenciones del cliente (`interes_alto`, `pregunta_precio`, `pide_portfolio`, `duda_tecnica`, `agendar_llamada`, `objecion`, `rechazo`, `saludo`).
     - Generación de respuestas consultivas sugeridas de 1 clic con `gpt-4o-mini` y fallback determinista.
     - Endpoint `/api/conversations/:phone/copilot-suggestion`.
  5. **Dashboard CRM (`crm-dashboard/index.html` & `crm-dashboard/app.js`)**:
     - Incorporada la tarjeta del Copiloto IA (`closerCopilotBox`) encima de la barra de snippets con botones de regenerar, cargar en chat y envío directo de 1 clic.
     - Modal de previsualización de 4 mensajes (`sequencePreviewModal`) con diseño de burbujas y botón de copia al portapapeles por mensaje.
     - Badges de color por solución del dossier en la tabla de leads (`[⚙️ Turnos / IA]`, `[🌐 Web Express]`, etc.).
     - Botón de análisis individual en el modal de detalle del lead y botón de análisis masivo (`btnBatchDossier`) en la barra de herramientas.
     - Conexión del copiloto a `openChat()` y refresco automático al recibir mensajes entrantes en tiempo real mediante WebSocket.
  6. **Optimización de Despliegue Docker (`.dockerignore`)**:
     - Se reforzaron las reglas de exclusión para directorios de sesión pesados de Puppeteer (`sessions/**`, `**/Default/**`, `chrome-profile/**`, `bot_1/`) reduciendo drásticamente el contexto de build para evitar el fallo `no space left on device` en el VPS.
  7. **Decisiones (`.synapse/decisions.md`)**: Registradas decisiones `D-38`, `D-39`, `D-40` y `D-41` con estado `🔒 LOCKED`.

## Previous Session: 2026-09-07 (14:22 Argentina)
- **Objective:** Desactivar completamente las auto-respuestas del bot (IA, demos, plantillas) para implementar el "Modo Solo Envío". El bot ahora únicamente envía la prospección saliente de la cola de Google Maps y registra las respuestas entrantes en el CRM para que sean atendidas exclusivamente por un operador humano.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 58. Implementación del Modo Solo Envío (Cero Respuestas Automáticas)
- **Causa/Requerimiento:** Solicitud explícita del usuario: *"Pone para que no se le responda a nadie, solo enviar mensajes, sino van a haber muchos errores"*.
- **Solución Realizada:**
  1. **Bot (`bot/index.js`)**:
     - Se añadió la guarda `AUTO_REPLY_ENABLED` (por defecto `false`) justo antes de cualquier bloque de respuesta automática en `handleIncomingMessage`.
     - Cuando entra un mensaje de un cliente o contacto:
       * Se guarda en MongoDB (`saveMessageToBackend`) con `direction: 'inbound'` y `status: 'received'`.
       * Se notifica al CRM vía Socket.io (`new_whatsapp_message`) para el chat en vivo.
       * Se frena inmediatamente la secuencia saliente del lead (`abortCurrentSequence = true`) para no enviarle más mensajes en frío si ya contestó.
       * Se clasifica silenciosamente la intención (`interested`, `not_interested`, `manual_review`) para actualizar el CRM.
       * Si es interesado, se notifica por WhatsApp al admin (`5491126642674`).
       * **NO se envía ninguna respuesta automática de WhatsApp al contacto** (`return` inmediato antes del bloque de IA).
     - Se aplicó la misma guarda a `sendAutoResponse` y a los flujos de demo dental y pitch de auto-reply.
     - Sincronizado en `bot/`, `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`.
  2. **Decisiones (`.synapse/decisions.md`)**: Registrada decisión técnica `D-35` con estado `🔒 LOCKED`.

## Previous Session: 2026-09-07 (14:08 Argentina)
- **Objective:** Auditoría exhaustiva y blindaje total de la regla de no-interferencia en números personales. Garantizar con 100% de certeza que si el usuario conecta su número personal, el bot NUNCA responderá a contactos ajenos, amigos o desconocidos fuera de la campaña de leads de Google Maps.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 57. Blindaje Absoluto Anti-Interferencia en Números Personales
- **Fallas Críticas Detectadas en Auditoría:**
  1. `saveMessageToBackend` guardaba cualquier mensaje entrante de un contacto en la colección `Message` sin pasar `status`, por lo que el esquema de MongoDB le asignaba `status: 'sent'` por defecto.
  2. Al llamar inmediatamente a `/lead/check-messages`, el endpoint contaba mensajes con `status: ['sent', 'delivered', 'read']` SIN filtrar por `fromMe: true`. En consecuencia, detectaba el mensaje entrante recién guardado, devolvía `safeToSend: false`, y el bot interpretaba erróneamente que ese número ya había sido contactado por la campaña (`isCampaignLead = true`), procediendo a responder con IA.
  3. En `bot/index.js`, la condición para comandos de prueba (`#test` o `prueba`) no estaba encadenada con `isAdmin`, permitiendo que cualquier tercero que enviara "prueba" activara la secuencia de test.
- **Solución Realizada:**
  1. **Backend (`server/index.js`)**:
     - `POST /messages`: Mensajes entrantes (`fromMe: false`) se guardan estrictamente con `direction: 'inbound'` y `status: 'received'`.
     - `GET /lead/check-messages`: Se restringe el conteo exclusivamente a mensajes salientes (`fromMe: true` o `direction: 'outbound'`).
     - `GET /lead/is-campaign-lead`: Nuevo endpoint de validación estricta que exige:
       * Que el número exista en la colección `Lead` de Google Maps.
       * Que tenga estado `contacted/interested/not_interested/completed` O que existan mensajes salientes (`fromMe: true`). Si no cumple, devuelve `isCampaignLead: false`.
  2. **Bot (`bot/index.js`)**:
     - `handleIncomingMessage`: Utiliza `/lead/is-campaign-lead`. Si el contacto no existe en la base de datos de prospectos de Maps o no recibió mensajes salientes, se ignora con `return` inmediato.
     - Comandos `#test` / `prueba` protegidos estrictamente para uso exclusivo del número de administrador (`cleanContactPhone.endsWith('1126642674')`).
     - Sincronizado en `bot/`, `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`.

## Previous Session: 2026-08-20 (09:48 Argentina)
- **Objective:** Diagnosticar y resolver la causa raíz por la cual Puppeteer Chromium no iniciaba al ejecutar `start_bot`, provocando que el bot quedara en estado `Listo (Sin sesión)` sin generar ni emitir el código QR de WhatsApp Web.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 56. Fix Crítico: Invocación de `this.client.initialize()` en la Construcción de Instancias del Bot
- **Causa Raíz:**
  1. En `bot/index.js`, la función `initializeWhatsApp()` creaba el objeto `Client` de `whatsapp-web.js` y configuraba sus listeners de eventos (`qr`, `ready`, `authenticated`), **pero omitía llamar a `this.client.initialize()` al finalizar la configuración**.
  2. Como resultado, Puppeteer Chromium nunca se ejecutaba en segundo plano, la página de WhatsApp Web no se cargaba y por ende el evento `qr` jamás se emitía, manteniendo la tarjeta estancada en `Listo (Sin sesión)`.
- **Solución Realizada:**
  1. **Bot (`bot/index.js`)**:
     - Se añadió la invocación explícita `this.client.initialize()` tras adjuntar todos los listeners dentro de `initializeWhatsApp()`.
     - Se reforzó el manejador del comando `start_bot` para reiniciar suavemente la instancia si no se encuentra en estado `ready`.
     - Sincronizado en toda la flota de bots (`bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`).

## Previous Session: 2026-08-20 (09:41 Argentina)
- **Objective:** Resolver el fallo de generación de código QR al presionar "Generar Código QR" en la vista de Conexión de Bots del CRM Dashboard.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 55. Fix de Generación y Renderizado de Código QR para Conexión de WhatsApp
- **Causa Raíz:**
  1. Al presionar "Generar Código QR", el bot recibía el comando `start_bot` via Socket.io. Si el bot ya tenía una instancia de Puppeteer instanciada (`isStarted === true`), intentaba re-ejecutar `await this.client.initialize()` sobre el cliente existente en vez de re-crear la sesión, lo que no volvía a emitir el evento `qr`.
  2. En `bot/index.js`, el evento `this.client.on('qr')` no guardaba la variable `this.lastQr = qr`, haciendo que la respuesta a consultas posteriores fuera `undefined`.
  3. En `server/index.js`, el endpoint `/api/bot/:instanceId/generate-qr` no comprobaba ni enviaba inmediatamente el `existingQr` guardado en memoria (`botQRS`).
  4. En `crm-dashboard/app.js`, `requestBotQR` no cambiaba el estado a `starting` de forma síncrona en la UI para dar feedback visual al usuario.
- **Solución Realizada:**
  1. **Bot (`bot/index.js`)**:
     - `this.lastQr = qr` se almacena al recibir el evento `qr` de Puppeteer y se limpia al estar `ready`.
     - Si se recibe el comando `start_bot` o `generate_qr` y el cliente estaba en estado no-autenticado, se destruye y re-inicializa el navegador Puppeteer para forzar la emisión de un nuevo QR de WhatsApp Web.
     - Sincronizado en toda la flota (`bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`).
  2. **Backend (`server/index.js`)**:
     - `/api/bot/:instanceId/generate-qr` verifica si ya existe un QR activo en `botQRS`, actualiza `botStatuses` y lo emite inmediatamente a todos los clientes Socket.io.
  3. **Dashboard (`crm-dashboard/app.js`)**:
     - `requestBotQR` actualiza inmediatamente la tarjeta del bot a estado de carga `starting` ("Generando QR...") y renderiza el QR tan pronto como se recibe en la API o el socket.

## Previous Session: 2026-08-20 (09:25 Argentina)
- **Objective:** Implementación completa de los 5 Módulos de Mejora aprobados para Rascafull CRM: IA Comercial Enriquecida, Snippets 1-Click para Vendedores, Alertas Sonoras y Push para Leads Interesados, Filtros Rápidos en Chats y Script DevOps de Sincronización de Bots.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 54. Implementación de 5 Módulos de Mejora (IA Comercial, Snippets, Alertas, Filtros & DevOps Sync)
- **Solución Realizada:**
  1. **IA Comercial Enriquecida (`bot/services/responseAnalyzer.js`)**: El motor de respuestas IA responde preguntas de precios y demos citando las ofertas vigentes ($180k IA NatoH, $250k Web, $350k Software, $690k Combo) y notificando al asesor.
  2. **Snippets 1-Click (`crm-dashboard/index.html` & `app.js`)**: Barra de accesos rápidos sobre el input de chat para enviar respuestas comerciales (`Demos Web`, `Asistente IA`, `Tarifario Promo`, `Agendar Llamada`, `Turnero Online`, `Carta QR Gastro`).
  3. **Alertas Sonoras y Push (`crm-dashboard/app.js`)**: Web Audio API Chime + Browser Push Notifications en tiempo real cuando un cliente responde con intención "Interesado ⭐".
  4. **Filtros Rápidos en Chats (`crm-dashboard/index.html` & `app.js`)**: Pestañas de filtrado de 1-clic (`Todos`, `⭐ Interesados`, `💬 Respuestas`, `⏸️ Manual`).
  5. **Script DevOps Sync (`scripts/sync-bots.js`)**: Script para propagar cambios de `bot/` a `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`.

## Previous Session: 2026-08-20 (05:05 Argentina)
- **Objective:** Resolver la aparición de números largos (LIDs de WhatsApp Business como `222011322274011`) en la lista de chats del CRM en lugar del nombre real del negocio o su número de teléfono.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 53. Resolución Inteligente de WhatsApp LIDs a Nombres y Teléfonos Reales
- **Causa Raíz:**
  1. WhatsApp Business asigna a los negocios un `LID` (Linked Device ID) de 15 dígitos (ej. `222011322274011@lid`).
  2. En `bot/index.js`, `saveMessageToBackend` extraía la parte inicial del JID (`msg.from` o `msg.to`), enviando la cadena `222011322274011` como campo `phone` a la API central sin resolver previamente el contacto a su número GSM real (`54911...`).
  3. Al guardarse `phone: "222011322274011"` en MongoDB sin vincular `leadId` ni `leadName`, el dashboard formateaba la conversación usando el campo bruto como `+222011322274011`.
- **Solución Realizada:**
  1. **Bot (`bot/index.js`)**:
     - `saveMessageToBackend(msg)` detecta si el JID es un LID (`@lid` o números de >=14 dígitos).
     - Asocia automáticamente con `this.currentlyProcessingLead` in-memory si está activo.
     - Ejecuta `msg.getContact()` / `chat.getContact()` en Puppeteer para obtener el número real `contact.number`.
     - Si es necesario, consulta al backend para recuperar el `name` y `_id` del Lead antes de guardar.
     - Sincronizado en `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`.
  2. **Backend (`server/index.js`)**:
     - Endpoint `POST /api/fix-lid-messages` que analiza mensajes con números LID en MongoDB y los re-vincula por `instanceId` y rango de tiempo con su correspondiente `Lead` en la base de datos.
  3. **CRM Dashboard (`crm-dashboard`)**:
     - `processConversations` en `app.js` prioriza `lead.phone` (teléfono canónico) sobre el string LID.
     - Asigna siempre `displayName = lead.name || lead.businessName`, eliminando los nombres con números largos.
     - Ejecuta automáticamente `/fix-lid-messages` en segundo plano al cargar chats.

## Previous Session: 2026-08-20 (04:58 Argentina)
- **Objective:** Solucionar la dirección/burbujas invertidas de los mensajes en la vista de chats del CRM y mejorar los controles para pausar/reactivar la IA directamente desde la sección de Chats.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 52. Dirección Correcta de Mensajes (Emisor/Receptor) y Control de Pausa desde Chats
- **Problema:**
  1. En los mensajes salientes de prospección (mensajes 1-4 de la secuencia), `fromMe: true` no se incluía explícitamente en el payload de `axios.post('/messages')` en `bot/index.js`.
  2. En el backend, esto guardaba `fromMe: false` en MongoDB e incrementaba erróneamente `unreadCount`.
  3. En `crm-dashboard/app.js`, `renderMessages` usaba una verificación simplificada en vez de la función robusta `isOutboundMsg(msg)`, haciendo que los mensajes de prospección enviados por el bot se mostraran en la izquierda (estilo cliente) como si los hubiese enviado el prospecto.
- **Solución Realizada:**
  1. **Backend (`server/index.js`)**:
     - En `POST /messages`, se evalúa automáticamente `type === 'oferta_servicio' || messageNumber > 0 || type === 'respuesta_automatica' || type === 'mensaje_manual'`, forzando `fromMe: true`.
     - Nuevo endpoint `POST /api/fix-message-directions` que corrige en lote todos los mensajes en MongoDB existentes a `fromMe: true`.
  2. **Bot (`bot/index.js`)**:
     - Añadido `fromMe: true` explícito en todos los envíos de `sendMessageSequence` y respuestas automáticas.
     - Sincronizado en `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`.
  3. **CRM Dashboard (`crm-dashboard`)**:
     - Se actualizó `isOutboundMsg(msg)` en `app.js` para detectar correctamente `oferta_servicio`, `messageNumber > 0`, `mensaje_manual` y metadata.
     - Se vinculó `renderMessages` para invocar `isOutboundMsg(msg)` siempre, garantizando que los mensajes del bot aparezcan en la derecha en verde con tildes de envío.
     - **Control de Pausa en Chats**:
       - Botón directo en la cabecera del chat (`btnToggleBotIA`).
       - Botón destacado en el panel lateral derecho (Ficha del Negocio).
       - Banner de aviso `Atención Manual` al abrir chats pausados.
       - Distintivo visual `⏸️ Manual` en la lista de chats de la izquierda.
       - Auto-pausa instantánea si el operador responde manualmente desde el input del chat.
     - Cache buster actualizado a `v=3.0`.

## Previous Session: 2026-08-20 (04:53 Argentina)
- **Objective:** Verificar y re-confirmar el filtro estricto de seguridad de campaña en la recepción de mensajes de WhatsApp (`handleIncomingMessage` en `bot/index.js` y `/lead/check-messages` en `server/index.js`), asegurando que la IA y las respuestas automáticas SOLO respondan a prospectos que recibieron mensajes de la cola de Rascafull CRM y NUNCA a contactos personales o no pertenecientes a la campaña.
- **Status:** ✅ VERIFIED & AUDITED
- **Git Info:** master
- **Deploy:** Actualizado en master.

### 51. Auditoría de Filtro Estricto de Seguridad por Lead de Campaña
- **Comprobación Realizada:**
  1. `handleIncomingMessage(message)` descarta automáticamente chats propios (`fromMe`), grupos (`@g.us`) y estados (`status@broadcast`).
  2. Ejecuta la **Regla Fundamental de Seguridad de Campaña**:
     - Verifica si el remitente es el lead actualmente en memoria (`currentlyProcessingLead`).
     - Si no lo es, consulta `/lead/check-messages` en el servidor backend.
     - `server/index.js` busca en MongoDB (colecciones `messages` y `leads`) por coincidencia exacta o por sufijo de los últimos 8 dígitos.
  3. **Resultado:** Si el remitente NO es un lead de la campaña al que Rascafull CRM le envió mensajes (`isCampaignLead === false`), el bot registra `👤 [IGNORADO REGLA DE CAMPAÑA]` y **RETORNA INMEDIATAMENTE SIN RESPONDER**.
  4. Si el remitente SÍ es un lead pero está pausado o etiquetado en WhatsApp/CRM (`isLabeledOrPaused === true`), tampoco responde y cede el control al operador humano.

## Previous Session: 2026-08-19 (20:25 Argentina)
- **Objective:** Rediseñar el motor de secuencias de prospección (`advancedTemplateGenerator.js`) con hiper-personalización por datos scrapeados de Maps (rating, opiniones, auditoría web, ubicación), segmentación inteligente por rubros (Salud, Gastro, Fitness/Estética, Comercio, Servicios) y múltiples combinaciones anti-spam para cada mensaje.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 50. Segmentación de Mensajes por Rubro, Variables Scrapeadas y Variantes Anti-Spam
- **Problema:**
  1. Los mensajes posteriores al 2do eran idénticos y genéricos para todos los negocios (un menú completo de opciones que no encajaba con el dolor específico del rubro).
  2. El mensaje 1 no aprovechaba la riqueza de datos scrapeados de Google Maps (calificación de estrellas, cantidad de reseñas, presencia o ausencia de sitio web, falta de botón de WhatsApp).
  3. Riesgo de detección de spam por enviar exactamente la misma estructura de texto a todos los prospectos.
- **Solución Realizada:**
  1. **Mensaje 1 (Hiper-Personalizado con Scraped Data)**:
     - 30 saludos iniciales aleatorios.
     - Detección y mención dinámica de rating y cantidad de opiniones de Maps (ej. *"con 4.9 estrellas y más de 120 opiniones"*).
     - Detección técnica web (sin web en Maps, con web pero sin botón flotante de WhatsApp, o presencia online consolidada).
  2. **Mensaje 2 (Dolor y Valor Específico por Categoría)**:
     - **Salud/Odontología**: Turnero médico online, agendas, reducción de ausentismo con confirmación automática y fichas de pacientes.
     - **Gastronomía**: Carta digital QR, bot de pedidos a WhatsApp sin comisiones de apps (PedidosYa/Rappi) y reservas.
     - **Estética/Fitness**: Asistente virtual 24/7 para consultas de precios y planes, validación de señas/pagos y software de turnos/socios.
     - **Comercio/Indumentaria**: Tienda E-Commerce con Mercado Pago, catálogo online y bot de stock/talles 24/7.
     - **Servicios/Profesionales**: Web de alta conversión, posicionamiento #1 en Google Maps en la zona y cotizador automático.
  3. **Mensaje 3 (Propuesta Comercial Adaptada)**:
     - Tarifarios específicos por rubro con precios vigentes en promoción (Software $350k, IA NatoH $180k, Web $250k / E-Commerce $500k, Maps $150k, Combos $690k).
  4. **Mensaje 4 (Call to Action con Demos del Rubro)**:
     - Ofrece ejemplos reales y demos de sistemas/webs del rubro correspondiente.
  5. Sincronizado en todas las carpetas de bots (`bot/`, `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`).

## Previous Session: 2026-08-17 (11:55 Argentina)
- **Objective:** Solucionar generación y carga del Código QR en "Conexión de Bots" (Bot 1 "Listo sin sesión" no generaba/cargaba QR).
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 49. Reparación Integral de Generación de QR y Puppeteer
- **Causa Raíz:**
  1. En `bot/index.js`, `this.isStarted` bloqueaba la generación de QR si el bot ya había intentado un inicio previo sin emitir el evento `qr`.
  2. Puppeteer en Debian/Docker usaba `headless: 'shell'`, lo cual crasheaba con `/usr/bin/chromium` estándar en Linux Slim.
  3. En el frontend, el QR dependía exclusivamente de un servicio de imágenes externo (`api.qrserver.com`) sin renderizado local.
  4. Faltaba un endpoint REST HTTP como vía redundante a los sockets para forzar el inicio del bot y la generación del QR.
- **Solución Realizada:**
  1. Se reescribió el handler `start_bot` / `generate_qr` en `bot/index.js` para re-emitir el QR si ya existe o reintentar la inicialización limpia de Puppeteer.
  2. Se configuró `headless: process.env.HEADLESS === 'false' ? false : true` y `executablePath` seguro para `/usr/bin/chromium`.
  3. Se integró `qrcode.min.js` (generación local vía Canvas/SVG) con fallback visual y botón de "Regenerar QR".
  4. Se añadieron los endpoints REST `POST /api/bot/:instanceId/generate-qr` y `POST /bot/:instanceId/generate-qr` en `server/index.js`.
  5. Se actualizó el cache buster a `v=2.9`.

## Previous Session: 2026-08-15 (20:55 Argentina)
- **Objective:** Corregir detección de respuesta de clientes (evitar mostrar mensajes propios del bot), mejorar auditor web (detección precisa de botón WhatsApp, CMS, GA4 y Meta Pixel), resolver identificadores LID a nombres y teléfonos reales, y habilitar acciones operativas y re-auditoría masiva.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 48. Precisión de Respuestas, Detección Web Completa y Normalización LID
- **Problema:**
  1. En "Última Respuesta del Cliente", se mostraba el 4to mensaje enviado por nuestro propio bot en vez de esperar una respuesta real del cliente, debido a que `fromMe` no estaba en el Schema de Mongoose y el filtro de mensajes entrantes no discriminaba mensajes de secuencia salientes.
  2. El auditor web marcaba "Botón WA: NO" en `queenfit.com.ar` y otros sitios a pesar de contar con widgets flotantes (`wa.me`, `api.whatsapp.com`, `joinchat`, `wp-block-whatsapp`, etc.).
  3. Los chats de contactos sin nombre de contacto (o recibidos con LID de WhatsApp Business) mostraban cadenas numéricas crudas sin formatear en vez del nombre del negocio o teléfono formateado.
  4. Los botones de acción rápida y re-auditoría requerían comprobación funcional integral y soporte de re-auditoría masiva en background.
- **Solución Realizada:**
  1. **Diferenciación de Mensajes Inbound vs Outbound**:
     - Se añadió `fromMe` y `direction` (`inbound`/`outbound`) en `server/models/Message.js`.
     - Se creó la función helper `isOutboundMsg(msg)` en `app.js` para discriminar ofertas y mensajes generados por el bot.
     - La caja de "Última Respuesta del Cliente" ahora solo muestra respuestas entrantes verídicas o "Sin respuesta del cliente aún".
  2. **Auditor Web de Alta Precisión (`webScraper.js` & `websiteAuditor.js`)**:
     - Soporte para 15+ variantes de botones y widgets de WhatsApp (`wa.me`, `wa.link`, `api.whatsapp.com`, `joinchat`, `wp-block-whatsapp`, `floating-whatsapp`, etc.).
     - Detección de CMS (WordPress, Shopify, Tiendanube, Wix, WooCommerce, Webflow, VTEX, etc.), GA4, GTM, y Meta Pixel.
     - Nuevo endpoint `POST /api/leads/re-audit-all` y botón "Re-auditar Todos" en el dashboard.
  3. **Normalización y Resolución de LIDs a Leads**:
     - `GET /lead/by-phone/:phone` ahora busca en el historial de mensajes para asociar LIDs con el lead correspondiente.
     - `processConversations` formatea visualmente los números con `formatPhoneDisplay` si no tienen nombre.
  4. Cache buster actualizado a `v=2.8`.

## Previous Session: 2026-08-15 (20:40 Argentina)
- **Objective:** Solucionar bloqueo de navegación en el Navbar (los botones hacían animación pero no abrían las vistas).
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull`).

### 47. Corrección de Estructura DOM y Cierre de Función en Frontend
- **Causa Raíz:**
  1. En `crm-dashboard/index.html`, la sección `<section id="view-dashboard">` carecía del tag de cierre `</section>`, provocando que todas las vistas subsiguientes (`view-chats`, `view-leads`, etc.) quedaran anidadas dentro del dashboard y fueran ocultadas por el CSS `.view-section:not(.active)` al cambiar de vista.
  2. En `crm-dashboard/app.js`, la función `setupSettingsListeners` tenía una llave de cierre faltante en el bloque del botón guardar, lo que generaba un `SyntaxError: Unexpected end of input` que interrumpía la ejecución del script antes de registrar los eventos de navegación.
  3. Existía una sección duplicada de `view-settings` mal cerrada en `index.html`.
- **Solución Realizada:**
  1. Se cerró correctamente `<section id="view-dashboard">` y se limpiaron y unificaron las secciones en `index.html`.
  2. Se reparó la sintaxis en `app.js` verificando que `node --check crm-dashboard/app.js` pase al 100% sin errores.
  3. Se actualizó el cache buster a `v=2.7` en `index.html`.

## Previous Session: 2026-08-15 (20:30 Argentina)
- **Objective:** Rediseño completo y robustecimiento de la vista de Chats (3 Paneles), Ficha de Negocio en vivo, Sincronización en tiempo real, Avatares dinámicos con iniciales y métricas de envío/IA.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (pending push)
- **Deploy:** Listo para desplegar en VPS (`git pull` en `/srv/rascafull`).

### 46. Rediseño de Vista de Chats & Ficha de Inteligencia de Negocios
- **Problema:**
  1. En la vista de chat, al no tener seleccionado ningún chat, los elementos del header y footer quedaban sobrepuestos al Empty State porque `.hidden` no tenía `display: none !important;`.
  2. Íconos rotos (`alt="User"`, `alt="WhatsApp"`) procedentes de URLs externas o SVG faltantes.
  3. No se podía ver el perfil completo del negocio desde el chat (rubro, dirección, rating de Google Maps, web audit con GA4/Pixel/CMS, cantidad de mensajes enviados en la secuencia, respuesta del cliente, bot asignado).
- **Solución Realizada:**
  1. **Arquitectura de 3 Paneles**: Panel Izquierdo (Lista de Chats con avatares de iniciales y gradientes de color HSL, filtros por bot B1-B4, búsqueda rápida), Panel Central (Feed de mensajes WhatsApp en tiempo real con burbujas temáticas `#005c4b`/`#202c33`, ticks de entrega y switch de control de IA), y Panel Derecho (**Ficha del Negocio** deslizable).
  2. **Ficha de Inteligencia del Negocio**:
     - Nombre comercial, rubro, rating Google Maps ⭐, teléfono limpio formateado y dirección.
     - **Métricas de Prospección & IA**: Bot asignado, barra de progreso de secuencia (ej: `4/4`), estado de generación IA (ChatGPT 4o-mini), cita textual de última respuesta del cliente, intención detectada con certeza porcentual.
     - **Auditoría Técnica Web**: Enlace directo, CMS detectado, GA4 (Sí/No), Meta Pixel (Sí/No), Widget WhatsApp (Sí/No) y botón de re-auditoría manual en 1 clic.
     - **Gestor de Etiquetas CRM**: Creación interactiva de tags (`+ Agregar`) y borrado individual en vivo.
     - **Acciones Rápidas**: Enlace a WhatsApp Web, Google Maps, y calificación de interés (`👍 Interesado`, `👎 No Interesado`).
  3. **Sincronización en Tiempo Real**: Socket listener para `lead_updated` y `new_message` que refresca instantáneamente la lista, burbujas y ficha de negocio sin recargar la página.
  4. Cache-busting actualizado a `v=2.6`.

## Previous Session: 2026-08-15 (20:20 Argentina)
- **Objective:** Restaurar inicio de `nexte-backend` y mantener `crm-dashboard` montado en vivo.
- **Status:** ✅ VERIFIED & OPERATIONAL ON VPS (`6c3462d`)
- **PM2 State:** `nexte-backend` (online, 81.5mb), `nexte-frontend` (online, 48.1mb).
- **Frontend Changes Active:** Grids fluidos sin desborde, sidebar compacto con scroll invisible, eliminación de la sección editor de mensajes variables.

### 45. Ajuste de Volúmenes en Docker Compose
- **Diagnóstico:** El montaje de `./server` interfería con los módulos internos compilados en la imagen Docker, provocando el error en `nexte-backend`.
- **Solución:** Se mantuvo únicamente `./crm-dashboard:/app/crm-dashboard` como volumen en vivo (estático sin dependencias), restaurando la estabilidad del backend y permitiendo la actualización inmediata del frontend.

## Current Session: 2026-08-15 (20:00 Argentina)
- **Objective:** Solución a la falta de actualización en VPS: Montaje de volúmenes de `crm-dashboard` y `server` en `docker-compose.yml` + Cache-busting `v=2.5`.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (`9581b91`)
- **Deploy:** Listo para desplegar en VPS (`git pull` + `docker-compose down && docker-compose up -d`).

### 44. Montaje de Volúmenes en Docker & Cache Buster
- **Causa Raíz:** `docker-compose.yml` solo tenía montadas las carpetas de `bot/`, `bot_2/`, etc. La carpeta `crm-dashboard/` y `server/` quedaban fijadas en la imagen interna de Docker. Por ende, `git pull` actualizaba los archivos en el host VPS pero el contenedor seguía sirviendo la versión vieja copiada en el build inicial.
- **Solución:**
  1. Se agregaron `- ./crm-dashboard:/app/crm-dashboard` y `- ./server:/app/server` a los volúmenes de `docker-compose.yml`.
  2. Se añadió cache-busting `style.css?v=2.5` y `app.js?v=2.5` en `index.html`.

## Current Session: 2026-08-15 (19:50 Argentina)
- **Objective:** Eliminación de la sección y botón de "Editor de Mensajes Variables" del navbar y dashboard.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (`6eacecf`)
- **Deploy:** Listo para desplegar en VPS (git pull + docker-compose restart).

### 43. Eliminación del Editor de Mensajes Variables
- **Acción:** Se removió el ícono `edit_note` del menú lateral y la vista `view-messages` del dashboard, ya que las secuencias de mensajes ahora se generan 100% con IA ChatGPT y no mediante plantillas estáticas.

## Current Session: 2026-08-15 (19:46 Argentina)
- **Objective:** Ajuste del Navbar vertical (Sidebar) para que todos los íconos quepan y se vean completos en cualquier resolución/pantalla.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (`3532603`)
- **Deploy:** Listo para desplegar en VPS (git pull + docker-compose restart).

### 42. Ajuste de Altura y Espaciado del Navbar Lateral
- **Problema:** En pantallas de laptops o ventanas con barras de marcadores/herramientas, el último ícono del menú lateral ("Editar Mensajes") quedaba cortado abajo porque el navbar tenía altura total rígida, `gap: 12px` y `overflow: hidden`.
- **Solución Realizada:**
  1. Se compactaron los íconos de `48px` a `44px` con `gap: 6px`, reduciendo la altura total requerida a solo ~450px.
  2. Se habilitó scroll fluido invisible (`overflow-y: auto; scrollbar-width: none;`) para garantizar que nunca se corte ningún ícono independientemente de la altura de la ventana.

## Current Session: 2026-08-15 (19:43 Argentina)
- **Objective:** Corrección del layout y responsive grid en el Dashboard para evitar desbordes visuales.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master (`b79365d`)
- **Deploy:** Listo para desplegar en VPS (git pull + docker-compose restart).

### 41. Corrección de Desborde de Layout en Dashboard
- **Problema:** Las tarjetas de métricas, realtime stats y slots de bots se desbordaban por el lateral derecho de la pantalla en monitores estándar / ventanas ajustadas debido a grids con anchos mínimos rígidos (`minmax(220px, 1fr)`) y padding excesivo.
- **Solución Realizada:**
  1. Se ajustaron los grids principales (`.stats-grid`, `.realtime-stats`, `.per-bot-stats`) para usar columnas fluidas con `min-width: 0`, `max-width: 100%` y `box-sizing: border-box`.
  2. Se eliminaron estilos inline que forzaban `repeat(4, 1fr)` rígidos en `index.html`.
  3. Se añadieron media queries dinámicas para 1400px, 1100px y 768px.
  4. Se aseguró `overflow-x: hidden` en `.view-section` y `.content-area`.

## Previous Session: 2026-08-15 (19:35 Argentina)
- **Objective:** Control de IA en Chats, Exclusión estricta de contactos etiquetados y auto-pausa por intervención manual.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** master
- **Deploy:** Listo para desplegar en VPS (git pull + docker-compose up -d --build).

### 40. Control de IA en Chats, Etiquetas y Pausa de Respuestas Automáticas
- **Problema:** El bot respondía automáticamente a todo contacto entrante, interfiriendo con conversaciones personales, contactos etiquetados en WhatsApp/CRM y chats donde interviene un operador humano.
- **Solución Realizada:**
  1. **Filtro de Campaña Estricto:** La IA solo procesa y responde si el número pertenece a un lead existente en la base de datos al que se le envió la secuencia de prospección.
  2. **Detección de Etiquetas (WhatsApp & CRM):** Si el chat tiene etiquetas en WhatsApp Business (`chat.labels`) o en el CRM (`lead.tags` / `lead.labels`), la IA se desactiva y el bot omite cualquier respuesta automática.
  3. **Control Interactivo en CRM Chat:** En el header de conversación se integró el botón interactivo **`[🤖 IA: ACTIVA / PAUSADA]`**, selector dinámico de etiquetas (`🏷️ Cliente`, `🏷️ Manual`, `🏷️ En Seguimiento`, `🏷️ No Responder`), y banner visual de aviso.
  4. **Auto-Pausa por Intervención Manual:** Al redactar y enviar un mensaje manual desde el CRM Chat (o WhatsApp), el sistema marca automáticamente `manualIntervention: true` y `botPaused: true` para que el bot nunca interrumpa al operador humano.
  5. **Endpoints Backend:** Creados `GET/PUT /lead/by-phone/:phone` y `PUT /api/lead/:id/bot-control` con soporte de emisión Socket.io en tiempo real.
  6. **Sincronización:** Actualizado `server/models/Lead.js`, `server/index.js`, `crm-dashboard/`, y todas las instancias de bots (`bot/`, `bot_1/` a `bot_4/`).

## Previous Session: 2026-06-11 (23:55 Argentina)
- **Objective:** Mejoras estéticas front, visualización de píxeles Meta/Google, enlaces a redes e intención IA.
- **Status:** ✅ COMPLETED
- **Git Info:** master
- **Deploy:** Listo para desplegar en VPS (git pull + docker-compose up --build).

### 32. Integración de Auditoría Web, Badges IA y Rediseño de Flota
- **Solución:**
  1. Se modificó el esquema de `Lead.js` agregando los campos de seguimiento IA.
  2. Se actualizó el endpoint de actualización y el de conversaciones unificadas (populando `leadId`).
  3. Se actualizó el payload del bot para enviar la intención detallada de la IA al CRM.
  4. Se implementaron badges dinámicos con Material Icons para intenciones de IA en la bandeja de entrada y tabla de leads.
  5. Se expuso la auditoría web detallada con badges `[FB]` (Meta Pixel) y `[GG]` (Google Analytics/GTM) en la tabla y modal de leads.
  6. Se agregaron accesos premium a redes sociales (Instagram/Facebook) detectadas.
  7. Se atenuaron a opacidad del 55% los slots de bots inactivos (`not_running`) con transiciones fluidas en hover.
  8. Se sincronizaron todas las instancias (`bot_1` a `bot_4`) y se validó sintácticamente.

## Previous Session: 2026-06-11 (11:00 Argentina)
- **Objective:** Actualización de plantillas de mensajes para reflejar el año 2026 y más de 10 años de trayectoria.
- **Status:** ✅ COMPLETED
- **Git Info:** Sincronizado y verificado.
- **Deploy:** Listo para desplegar en VPS (git pull + docker-compose up --build).

### 31. Actualización de Plantillas a 2026 y más de 10 años de trayectoria
- **Problema:** Los templates de prospección en frío hacían referencia a la trayectoria de 10 años (2015-2025) y promociones de 2025. Al estar en el año 2026, esto daba una imagen desactualizada.
- **Solución:**
  1. Se modificó `bot/services/advancedTemplateGenerator.js` actualizando la trayectoria a "más de 10 años (2015-2026)" y las ofertas de categorías a "PROMO 2026" / "Arrancá 2026".
  2. Se modificó `bot/services/aiTextGenerator.js` en los prompts e insights para referenciar "más de 10 años de experiencia (2015-2026)".
  3. Se actualizó el prompt en `bot/services/responseAnalyzer.js` para indicar "más de 10 años de trayectoria".
  4. Se actualizaron los textos fijos en `bot/services/smartTemplateGenerator.js` a "más de 10 años".
  5. Se actualizaron las variaciones de presentación en `bot/services/whatsappChecker.js` de "10 años (2015-2025)" a "más de 10 años (2015-2026)".
  6. Se actualizó la lógica de detección del mensaje 2 en `bot/index.js` para incluir "2015-2026" en los keywords de seguimiento de prospección.
  7. Se sincronizó la flota completa con `node scripts/sync-bots.js` y se verificó la compilación sintáctica exitosamente.

## Previous Session: 2026-06-11 (09:20 Argentina)
- **Objective:** Implementación del warm-up inteligente entre bots y corrección de logs en tiempo real.
- **Status:** ✅ COMPLETED
- **Git Info:** Sincronizado y verificado.
- **Deploy:** Listo para desplegar en VPS (git pull + docker-compose up --build).

### 30. Warm-up Inteligente con Protocolo de 3 Pasos y Corrección de Logs
- **Problema:** 
  1. El sistema de calentamiento anterior causaba un bucle infinito de mensajes entre los bots ya que se respondían infinitamente.
  2. Falta de inicialización de `global.io` y `global.botStatuses` en `server/index.js`, lo que rompía la emisión de logs en tiempo real y eventos de leads a la UI.
- **Solución:**
  1. Diseñado e implementado un protocolo de calentamiento de 3 pasos (`initiators`, `responses`, `closers`) que previene bucles infinitos y simula diálogos humanos de forma inteligente.
  2. Actualizado `server/warmupConfig.json` con los números de teléfono reales detectados de la flota de bots.
  3. Corregido `server/index.js` asignando `global.io = io` y `global.botStatuses = botStatuses` de manera explícita y segura, y haciendo que `safeLog` use `global.io`.
  4. Sincronizadas las carpetas de bots con `sync-bots.js` y validada la sintaxis sin errores.

## Previous Session: 2026-06-11 (08:45 Argentina)
- **Objective:** Diseñar y realizar la alineación de logs y conectividad entre frontend, servidor y bots.
- **Status:** ✅ COMPLETED
- **Git Info:** Cambios de alineación de logs y UI aplicados y sincronizados.
- **Deploy:** Listo para desplegar en VPS mediante git pull + docker-compose up --build.

### 29. Alineación de Conectividad y Logs del Sistema (Servidor, Bots, Dashboard)
- **Problema:** El usuario quiere que el servidor, los bots y la UI estén completamente alineados y conectados, incluyendo poder ver los logs del servidor y los detalles de los bots en tiempo real desde el dashboard. Actualmente, la mayoría de los logs de depuración (tanto del servidor como de los bots) usan `console.log` estándar y no se envían a MongoDB ni al WebSocket de la UI. Además, falta soporte UI para Bot 4 y existen redundancias de funciones en `app.js`.
- **Solución Realizada:**
  1. Implementada la intercepción global de consola (`console.log`, `console.error`, `console.warn`, `console.info`) en el servidor y en los bots (con flag anti-recursión) canalizando todo a la BD de logs y Socket.io.
  2. Registrado el socket del bot de manera global (`global.botSocket = this.socket`) para acceso del interceptor de consola.
  3. Agregada la consola de Bot 4 en `index.html`.
  4. Eliminadas las redundancias en `crm-dashboard/app.js` y actualizado `clearAllConsoles()` para soportar Bot 4.
  5. Sincronizadas las modificaciones a las carpetas `bot_1` a `bot_4` usando `sync-bots.js`.

## Previous Session: 2026-06-11 (06:30 Argentina)
- **Objective:** Analizar los logs de producción de `nexte-bot1` y diagnosticar por qué no está enviando mensajes.
- **Status:** ✅ DIAGNOSTICADO
- **Git Info:** Sin cambios de código necesarios en esta fase de diagnóstico.
- **Deploy:** N/A (Verificación de logs de PM2 en VPS).

### 28. Diagnóstico de Inactividad de Envío en nexte-bot1
- **Problema:** El usuario reporta que el bot no está enviando mensajes de forma automática a los leads, a pesar de estar online en PM2 y haber enviado una respuesta manual de prueba.
- **Causa Raíz:**
  1. **Horario Laboral Aleatorio:** El bot está dormido bajo la restricción `outside_business_hours`. El día de ayer (10 de junio) calculó un horario de operación aleatorio de **09:07 a 19:38** (hora Argentina). A las 19:52 Arg (22:52 UTC), al estar fuera de ese rango, entró en modo de suspensión inteligente por **818.2 minutos** (13.6 horas).
  2. **Hora de la Consulta:** Actualmente son las **06:28 AM** en Argentina, por lo que el bot sigue dentro del periodo de sueño programado hasta aproximadamente las 09:30 AM Arg (cuando despertará, detectará el cambio de fecha local, reseteará stats y asignará una nueva ventana aleatoria para el día).
  3. **Ausencia de API Key de Gemini:** Los logs muestran `❌ GEMINI_API_KEY no configurada en .env`, por lo que el generador de texto está usando el **Modo Templates Fallback** (las 10 variantes preestablecidas por mensaje), lo cual es estable y correcto para evitar costos o fallas de IA.
  4. **Mensaje Ignorado de LID:** Se recibió un mensaje entrante de un número de negocio (`167954796826725@lid`), el cual se resolvió a número real pero no se encontró en la cola de leads pendientes, por lo que fue ignorado correctamente para no responder spam.

## Previous Session: 2026-05-24 (13:20 Argentina)
- **Objective:** Fix math discrepancy in combo savings ($180k to $530k) and resolve syntax corruption in template generator across all bots.
- **Status:** 🟡 PENDING DEPLOY ON VPS (Timeout encountered)
- **Git Info:** Synced bot folders, pushed master.
- **Deploy:** Timeout `UnixHTTPConnectionPool` (60s) encountered on VPS while creating container. Need to increase timeout and restart Docker.

### 27. Pricing Discount Math Correction & Syntax Repair
- **Problema:** El combo Otoño indicaba un "Ahorro directo de $180.000" cuando el precio normal es $950.000 y la promo es $420.000 (el ahorro matemático correcto es **$530.000**). Además, el archivo `advancedTemplateGenerator.js` en `bot/services/` tenía una sintaxis rota y código duplicado remanente que impedía compilar/ejecutar el bot.
- **Solución:**
  1. Se reparó la sintaxis en `bot/services/advancedTemplateGenerator.js`, cerrando limpiamente el array `this.presentaciones` y reescribiendo de manera consolidada `this.propuestas` con exactamente 10 propuestas válidas y limpias.
  2. Se corrigió el valor de ahorro en todas las propuestas del combo para reflejar con precisión el ahorro de **$530.000** sobre el precio de lista.
  3. Se sincronizaron las mejoras en todas las réplicas de bots (`bot_1`, `bot_2`, `bot_3`, `bot_4`) con `sync-bots.js`.
  4. Se validó la correcta compilación de cada uno con `node -c`.
- **Archivos:** `bot/services/advancedTemplateGenerator.js` y sincronizaciones.

## Previous Session: 2026-05-22 (11:20 Argentina)
- **Objective:** Implement randomized bot daily schedule (9-10 AM to 7-8 PM) and strictly cap daily limits at 50 leads/day.
- **Status:** ✅ COMPLETED & SYNCHRONIZED
- **Git Info:** Synced rateLimiter.js modifications across all bot slots.
- **Deploy:** Ready to push to GitHub and update VPS.

## Previous Session: 2026-02-23 (12:00-12:30 Argentina)
- **Objective:** Fix Bot 2 inactivity, status@broadcast DB crash, and Bot 1 hands.
- **Status:** ✅ ALL FIXES DEPLOYED.
- **Git Info:** Changes committed.
- **Deploy:** Ready for deployment via Docker build.


## Previous Session: 2026-02-18 (02:00-05:10 Argentina)

## Estado Actual de los Bots (FUNCIONANDO)
| Bot | Número | Status | Fixes Aplicados |
|:---|:---|:---|:---|
| Bot 1 (`bot/`) | +549 11 5735-1676 | ✅ ready | isQuickAutoReply + ack msg + smart discard + retry counter |
| Bot 2 (`bot_2/`) | +549 11 2817-9269 | ✅ ready | isQuickAutoReply + ack msg (no necesitaba smart discard) |

## Validación en Producción
```
🤖 Auto-reply ignorado en análisis de rechazo: "No comprendí tu mensaje. Si deseás ser atendido por un aseso..."
```
↑ Esto apareció en los logs inmediatamente al prender Bot 1. El fix funciona.

## Fixes Applied This Session

### 26. Randomized Hours Schedule & Strict 50 Limit Capping
- **Problema:** El usuario solicitó mantener la funcionalidad actual pero con un inicio aleatorio entre las 9 y 10 AM y finalización entre las 7 y 8 PM (Argentina). También requirió respetar estrictamente el límite de 50 leads al día (sin escalar hasta 200).
- **Solución:** Modificado `bot/services/rateLimiter.js` para generar `dailyStartHour` (9.0 a 10.0 decimal) y `dailyEndHour` (19.0 a 20.0 decimal). Se limitó `targetLeads` y `startLeads` a `50` y el `increment` a `0`. En `loadStats()` se agregó un guard para forzar el clampado a 50 de cualquier archivo stats preexistente. Corregido y validado con `node -c`. Sincronizado a todas las instancias `bot_1` a `bot_4` usando `sync-bots.js`.
- **Archivos:** `bot/services/rateLimiter.js` y sincronización a todos los bots.

### 19. Fix Bot 2 Inactivity (ERR-13, RateLimiter instanceId bug)
- **Problema:** Bot 2 se quedaba inactivo ("ready" pero durmiendo +600 mins por `outside_business_hours`).
- **Solución:** Descubrimos que `IntelligentRateLimiter` necesitaba el `instanceId` en su inicialización (`new IntelligentRateLimiter(this.instanceId)`). Al no enviarlo, los bots compartían el archivo de estado `global`, pisándose las cuotas. Corregido en los 4 bots.
- **Archivos:** `bot/index.js`, `bot_2/index.js`, `bot_3/index.js`, `bot_4/index.js`.

### 20. Fix `status@broadcast` DB Crash (ERR-14)
- **Problema:** Errores 500 y promesas rotas en Node.js al guardar mensajes en la DB, causadas por estados de WhatsApp (`status@broadcast`). Al no tener formato de teléfono válido, crasheaba al limpiarlo en el server.
- **Solución:** Filtro en `handleIncomingMessage` y `saveMessageToBackend` para abortar si el emisor/receptor es `status@broadcast`. Validación de `null`/`undefined` phone en el endpoint de Express `/messages`.
- **Archivos:** `bot/index.js`, `bot_2/index.js`, `bot_3/index.js`, `bot_4/index.js`, `server/index.js`.

### 21. Multi-Bot Services Synchronization & Quarantine List
- **Problema:** Desincronización de código, causando falsos positivos de QuickVerify y faltaba mecanismo para aislar leads problemáticos.
- **Solución:** Copiados los `bot_2/services` hacia el resto, con parcheos correctos de "Sales Pitch injection". Implementado script `export-manual-review.js` y estado BD de Quarantine (`manual_review`).

## Previous Fixes (2026-02-18)

### 15. Auto-Reply Detection + Acknowledgment (ERR-09, D-21, D-23)
- **Problema:** Auto-replies de WhatsApp Business abortaban la secuencia.
- **Solución:** `isQuickAutoReply()` detecta por keywords/estructura/timing. Si es auto-reply → bot envía "Veo que tienen respuesta automática" y sigue. Si es respuesta real → corta secuencia.
- **Archivos:** `bot/index.js`, `bot_2/index.js`

### 16. Smart Lead Discard — No Infinite Loop (ERR-10, D-22)
- **Problema:** `no_phone`/`invalid_phone` → `pending` → loop infinito.
- **Solución:** `no_phone`/`invalid_phone` → `discarded` (permanente). `internal_error` → retry 3x con `retryCount`, después `failed`.
- **Archivos:** `bot/index.js`, `server/models/Lead.js`

### 17. Bot 2 Sync (ERR-11)
- **Problema:** bot_2 no tenía ninguno de los fixes.
- **Solución:** Sincronizado `isQuickAutoReply()` + guards + ack msg + `autoReplyDetected` flag.
- **Bug encontrado:** `else` perdido en el if/else del handler → corregido.
- **Archivos:** `bot_2/index.js`

### 18. Auto-Reply Timestamp Bugfix (ERR-12)
- **Problema:** Auto-respuesta triggeraba en mensajes muy antiguos (ej: +24hs) al reiniciarse el bot o recargar el chat.
- **Solución:** Agregado check `isRecent` (últimos 5 minutos) en `bot_1`, `bot_2`, `bot_3` y `bot_4`.
- **Incidente:** El parcheo inicial rompió la sintaxis en los 4 bots (ERR-12). Se arregló usando `node -c` para validar.
- **Archivos:** `bot/index.js`, `bot_2/index.js`, `bot_3/index.js`, `bot_4/index.js`

## Lecciones Clave de Esta Sesión
1. **NUNCA poner errores permanentes como `pending`** — crea loops infinitos. Usar `discarded`.
2. **Cada bot tiene código independiente (D-11)** — SIEMPRE verificar que fixes estén en TODOS los bots (incluyendo bot 3 y 4).
3. **Al hacer multi-replace en el mismo archivo, verificar que el if/else no se rompa** — además, cuidado con los cierres de corchetes `{}` al agregar nuevas condiciones.
4. **Validar sintaxis antes de dar por terminado** — siempre correr `node -c [archivo]` después de refactors.
5. **`docker system prune -af --volumes`** libera espacio (43GB en este caso) cuando el build falla por `no space left on device`.

## Previous Session: 2026-02-11 (20:00 Argentina)
- **Objective:** Fix 3 critical bot issues causing lead burning.
- **Status:** ✅ FIXES PUSHED (3 commits).

## Fixes Applied This Session

### 11. session_dead Detection Fix (ERR-06)
- **Commit:** `ee23cb3` — Inner catch blocks now detect detached/closed errors and return `session_dead`.

### 12. QuickVerify False Negatives Fix (ERR-07, D-19)
- **Commit:** `41b7e10` + `872359d` — When quickVerify says no, check last 100 messages. If we already sent → `contacted`. If no history → `check_failed`.
- **⚠️ Lección:** `sendMessage('.')` crea chats para CUALQUIER número. No es verificación válida.

### 13. In-Memory Lead Tracking + Stop on Response (ERR-08, D-20)
- **Commit:** `41b7e10` — `currentlyProcessingLead` con flag `stopSending`. Message handler resuelve LID y compara. Secuencia se corta al recibir respuesta.

### 14. Recovery Script (Bot 1)
- **Archivo:** `server/recover-burned-bot1.js` — 6 leads quemados por falsos negativos.

---

## Previous Session: 2026-02-05 (08:40 Argentina)
- **Objective:** Fix bot_1 not sending + bot_2 WAPhoneUtils error.
- **Status:** ✅ FIXES PUSHED.

## Fixes Applied This Session

### 1. Timezone Bug in rateLimiter.js (ERR-01)
- **Problema:** `getNextBusinessHour()` y `getSmartDelay()` usaban hora UTC.
- **Solución:** Cambiado a usar `getArgentinaHour()` y `getArgentinaDay()`.
- **Commit:** `e7010e4`

### 2. WAPhoneUtils Error in bot_2 (ERR-02)  
- **Evolución del diagnóstico:**
  1. purpule-fox fork → tarball 404
  2. npm ^1.34.6 → NO tiene el fix
  3. **DESCUBIERTO:** bot_1 funciona porque usa git master
- **Solución:** `bot_2/package.json` ahora usa:
  ```
  "whatsapp-web.js": "git+https://github.com/pedroslopez/whatsapp-web.js.git"
  "puppeteer": "^22.15.0"
  ```
- **Commit:** `6eeea0f`

### 3. Anti-Spam URLs in Templates (MSG 3)
- **Problema:** URLs como `www.tunegocio.com.ar` pueden ser marcadas como spam.
- **Solución:** Reemplazado por `tunegocio punto com punto ar` y removidas comillas de URL.
- **Commit:** `912a752`

### 4. Anniversary Promo & Urgency (MSG 3 & 5)
- **Cambio:** Agregada mención "ANIVERSARIO: SOLO HOY" en Propuestas y CTAs.
- **Objetivo:** Generar urgencia y justificar el descuento.
- **Commit:** `912a752`

## VPS Deploy Commands (Para el Usuario)
```bash
cd /srv/rascafull
git pull
docker compose down
docker compose build --no-cache
docker compose up -d
docker compose logs -f
```

### 5. Smart Sleep Loop (Zero Dead Time)
- **Problema:** El bot dormía intervalos random de 15m aunque el RateLimiter pidiera esperar solo 2m.
- **Solución:** Implementado `Smart Loop` en `startLeadProcessing` que duerme el tiempo EXACTO (`nextAvailable - now`) + pequeño jitter.
- **Script:** `update-sleep-logic.js`

### 6. Fix for Validator & DB Repair (CRITICAL)
- **Problem:** Validator was corrupting valid numbers by double-prefixing.
- **Problem 2:** Fix script crashed on `E11000 duplicate key` when correcting numbers to an existing phone.
- **Problem 3:** Scripts failed in Docker due to local URI default vs Atlas requirement.
- **Solution:** 
  1. Updated Validator regex.
  2. Updated `fix-all-leads.js` to DELETE duplicates instead of crashing.
  3. Updated scripts to load `.env` correctly from `server/` to access Atlas URI.
- **Result:** Script successfully processed 4595 leads, fixing/cleaning 2427 of them. System is healthy.

### 6. Fix Phone Validator (Double Prefix)
- **Problema:** Números válidos eran rechazados porque el validador forzaba `549` incluso si ya lo tenían (ej: `549 + 54911...` = 15 dígitos).
- **Solución:** Detectar si ya empieza con `549` o `54` y limpiarlo antes de formatear.
- **Script:** `update-validator.js`

## Decisions Locked This Session
- **D-02 UPDATED:** Use git master for whatsapp-web.js (not npm)
- **D-09 UPDATED:** npm v1.34.6 does NOT fix WAPhoneUtils
- **D-10 NEW:** Timezone bug fixed in rateLimiter.js
- **D-12 NEW:** Anti-Spam URLs implemented
- **D-13 NEW:** Anniversary Promo urgency added
- **D-14 NEW:** Smart Sleep Loop (Exact Wait Times)
- **D-15 NEW:** Validator Fix (Prevent Double Prefix)

### 7. Code Synchronization (CRITICAL)
- **Problem:** `bot_2` runs from `bot_2/` folder, but fixes were applied to `bot/`.
- **Solution:** Copied `bot/services/whatsappChecker.js` (with Retry V2) to `bot_2/`, `bot_3/`, and `bot_4/`.
- **Commit:** `sync-bots`

### 8. Manual Stats Reset (Bot 1)
- **Problem:** Bot 1 stopped at 50/50 leads, but user reported only 22 sent (likely counted from previous tests).
- **Solution:** Manually reset `leadsProcessed` to 22 via `docker exec`.
- **Discovery:** Stats file is `/app/bot/stats/daily-limits.json` (global), NOT `daily-limits-bot_1.json`.

### 9. Zombie Leads Recovery (CRITICAL)
- **Problem:** User reported `0` pending leads but database had ~4800 total.
- **Diagnosis:** 3285 leads were stuck in `processing` and 5 in `queued` (zombies from previous crash/restart).
- **Solution:** Created `recover.js` script to reset `processing/queued` -> `pending`.
- **Result:** **3290 leads recovered** and available for processing.

### 10. Recovery Script (recover-leads.js)
- **Objetivo:** Analizar la DB y corregir leads que quedaron como `failed` o `phoneInvalid` por el bug del doble prefijo.
- **Script:** `/gmaps-leads-scraper/server/recover-leads.js`
- **Backup:** Solo modifica leads inválidos y los pone en `pending`.

### 22. Add NexteMarketing Services List to 4th Message
- **Problem:** The user requested to add the Nexte Marketing services after the promotion message (Message 3), meaning a 5-message sequence total.
- **Solution:** Edited `bot/services/advancedTemplateGenerator.js` to include 10 variations of 'serviciosCompletos' and ensured the script returns 5 messages instead of 4. Updated `aiTextGenerator.js` fallback array from 4 to 5 messages to match. Synced bots.
- **Archivos:** `bot/services/advancedTemplateGenerator.js`, `bot/services/aiTextGenerator.js`, `scripts/sync-bots.js`

### 23. Remove Promo Expiration from Message 5 (CTA)
- **Problem:** The user requested the removal of the urgency clauses (promo valid until Saturday) from the final call to action message.
- **Solution:** Edited `bot/services/advancedTemplateGenerator.js` to remove the  clauses from all 10 CTA variations. Synced bots.
- **Archivos:** `bot/services/advancedTemplateGenerator.js`, `scripts/sync-bots.js`

### 24. Heavy Refactor of Bot Messages (B2B, Short, No Emojis)
- **Problem:** The user requested the removal of all long, spam-looking texts and legacy unused arrays from the bot's messaging system, moving to a short, serious, B2B tone with dynamic variables.
- **Solution:** Fully rewrote `bot/services/advancedTemplateGenerator.js`. Removed legacy `saludos`, `introsNegocio`, `categoryKeywords`, `categoryPhrases`, and old fallback arrays. Created 5 clean arrays (`mensajes1ConWeb`, `mensajes1NoWeb`, `mensajes2Presentacion`, `mensajes3Propuesta`, `mensajes4Precios`, `mensajes5Cta`) with 10 high-quality variations each. Added support for `{rubro}`, `{rating}`, and `{reviews}` injection strings by extracting data directly from the lead object. Updated `aiTextGenerator.js` fallback to match the serious tone. Synced bots.
- **Archivos:** `bot/services/advancedTemplateGenerator.js`, `bot/services/aiTextGenerator.js`

### 25. Extension Scraper Update (Rating, Reviews, Category)
- **Problem:** The Chrome Extension scraper did not natively extract rating, review count, or category from Maps, making the newly proposed dynamic variables incomplete.
- **Solution:** Injected robust CSS and RegExp extraction targeting 'aria-label' and '.fontBodyMedium' directly into `extension/content.js`. Pushed to GitHub.
- **Archivos:** `extension/content.js`

## Current Session: 2026-06-16 (16:40 Argentina)
- **Objective:** Diagnosticar la restricción de 7 días de WhatsApp y proveer soluciones.
- **Status:** ✅ COMPLETED
- **Git Info:** master
- **Deploy:** N/A (Acción operativa en la VPS).

### 33. Diagnóstico de Restricción de WhatsApp de 7 Días
- **Problema:** El usuario compartió una captura de pantalla que muestra que la cuenta de WhatsApp fue restringida en dispositivos vinculados por 7 días debido a sospechas de spam/mensajes automáticos.
- **Causa Raíz:** WhatsApp detectó patrones de automatización o reportes de spam de los leads y bloqueó la funcionalidad de WhatsApp Web (Linked Devices) del número por 7 días.
- **Solución:** 
  1. Diagnosticar el impacto en el bot.
  2. Proveer las dos opciones: esperar los 7 días (y bajar el límite diario a 10-15 leads al reiniciar) o vincular un nuevo número inmediatamente.
  3. Detallar comandos para limpiar los archivos de sesión del bot en la VPS si deciden cambiar de número para forzar la generación de un nuevo código QR.

## Current Session: 2026-07-03 (08:55 Argentina)
- **Objective:** Resolver falta de espacio en el servidor VPS NatoH (DonWeb).
- **Status:** ✅ COMPLETED
- **Git Info:** master
- **Deploy:** N/A (Mantenimiento de servidor).

### 34. Limpieza y Recuperación de Almacenamiento en VPS (NatoH)
- **Problema:** El servidor se quedó sin almacenamiento (4.56% libre, 59.10 GB ocupados de 61.93 GB).
- **Causa Raíz:** Acumulación de cache de build de Docker, logs de contenedores y temporales de Chromium.
- **Solución:** Diseñar y entregar una guía de limpieza profunda y segura de Docker y del sistema operativo Linux para liberar hasta un 70% de espacio.

## Current Session: 2026-07-29 (12:09 Argentina)
- **Objective:** Implementación y sincronización de la secuencia de 4 mensajes 100% generados con ChatGPT (Sin Ads, Enfoque Software e IA NatoH).
- **Status:** ✅ COMPLETED
- **Git Info:** master
- **Deploy:** Listo para deploy en el VPS.

### 35. Rediseño Total de Secuencia con ChatGPT (100% IA Personalizada sin Ads)
- **Acción:** Diseñado el nuevo flujo dinámico de 4 mensajes con `gpt-4o-mini`:
  1. Msg 1: Saludo + Enganche ultra-personalizado basado en datos reales de Maps sin plantillas robóticas.
  2. Msg 2: Presentación adaptada al rubro específico y trayectoria (+10 años / 2015-2026).
  3. Msg 3: Propuesta a medida enfocada en Software/Sistemas a medida, IA NatoH, Web/E-commerce, Contenido y SEO Local (Sin Publicidad/Ads). Combo con descuento personalizado.
  4. Msg 4: Cierre natural ofreciendo ejemplos de trabajos realizados y agendamiento.
  5. Elaborado ejemplo demostrativo completo para validación del usuario.

## Current Session: 2026-08-03 (09:54 Argentina)
- **Objective:** Visualización de último envío en tarjeta de bot (nombre + hora) y formateo limpio de teléfonos para notificaciones de Admin.
- **Status:** ✅ COMPLETED
- **Git Info:** master
- **Deploy:** Pushed to origin/master (ecb97d6).

### 39. Visualización de Último Envío & Formateo de Teléfonos
- **Frontend CRM:** Agregada la fila **"Último Envío"** en la tarjeta de cada bot (ej. `FedericoNatoH (09:42 hs)`).
- **Backend & Bot Statuses:** Registra dinámicamente `lastSentInfo` (nombre del lead, teléfono y hora local) y lo emite en tiempo real vía Socket.io.
- **Formateo de Teléfonos para Admin:** Integrada función `formatPhoneClean(phone)` que formatea números a formato limpio internacional (ej. `+54 9 11 5832-6331`) en alertas y notificaciones al admin `5491126642674`.
- **Logs del VPS:** Entregados comandos exactos para inspeccionar el historial y estado real de envíos de mensajes del Bot 1.

## Current Session: 2026-09-16 (13:45 Argentina)
- **Objective:** Excluir contactos con etiquetas de WhatsApp del envío de mensajes de prospección.
- **Status:** ✅ COMPLETED
- **Git Info:** master
- **Deploy:** Listo para deploy en VPS.

### 40. Exclusión de Contactos con Etiquetas de WhatsApp y CRM
- **Problema:** Contactos que tenían etiquetas asignadas en WhatsApp (ej. de WhatsApp Business) recibían mensajes de prospección en frío porque en la base de datos figuraban en estado `pending`.
- **Solución:**
  1. `bot/index.js`: Implementado `checkContactWhatsAppLabels(whatsappFormat)` que verifica exhaustivamente mediante Puppeteer (`window.Store.Label` y `window.Store.Chat`) y WWebJS API (`Chat.getLabels()`).
  2. `sendMessageSequence`: Comprueba etiquetas en BD y en WhatsApp Web en vivo. Si el contacto tiene etiquetas, se aborta inmediatamente el envío antes de invocar la IA, se actualiza en MongoDB el estado (`contacted`, `interested`, etc.), se guardan las etiquetas en `tags`/`labels` y se marca `botPaused: true` para evitar bucles infinitos.
  3. `whatsappChecker.js`: Añadida detección de etiquetas en `checkChatExists`.
  4. `server/index.js` & `server/models/Lead.js`: En `/next` y `Lead.getNextLead`, se excluyen leads que tengan etiquetas o `botPaused: true`. Se mejoró el webhook `/api/webhooks/whatsapp-status` para persistir `tags`, `labels` y pausar el bot.
  5. Sincronización automática de etiquetas (`syncTagsWithBackend`) programada cada 15 min y 15s post inicio.
  6. Sincronizada la flota de bots (`bot_1`, `bot_2`, `bot_3`, `bot_4`) con `scripts/sync-bots.js`.

## Current Session: 2026-10-07 (13:05 - 13:25 Argentina)
- **Objective:** Diseño e implementación de la Fase 1 del Pipeline Multi-Agente: Minería de Reseñas, Auditor Forense, Estratega de Oferta (Dossier) y Generador de Mensajes Consultivos.
- **Status:** ✅ COMPLETED
- **Artifact:** `plan_agentes_inteligencia.md`
- **Git Info:** master

### 41. Arquitectura Multi-Agente Autónoma (Rascafull IA)
- **Propuesta:** División del pipeline en 5 agentes autónomos especializados:
  1. **Agente 1 (Minero Masivo Maps):** Exploración por cuadrículas GPS (Grid Scanning) para superar el límite de 120 fichas de Maps.
  2. **Agente 2 (Auditor Forense & Minador de Dolores):** Auditoría técnica profunda de la web (SSL, velocidad, CMS) y análisis NLP de quejas/dolores en reseñas de Google Maps.
  3. **Agente 3 (Estratega de Oferta):** Genera el Dossier de Venta clasificando el arquetipo (Sin Web, Web Obsoleta, Turnero/IA NatoH, Software a medida) y la propuesta de precios.
  4. **Agente 4 (Prospector Consultivo WA):** Apertura en WhatsApp 100% personalizada basada en dolores reales, variabilidad anti-spam y rotación multi-bot.
  5. **Agente 5 (Copiloto / Closer Híbrido):** Clasificación en vivo de respuestas de clientes y generación de sugerencias de cierre con 1 clic para el operador humano.

### 42. Implementación de Fase 1 (Minería de Dolores & Dossier de Venta)
- **Extensión Chrome (`extension/content.js`):**
  - Implementada extracción automática de reseñas públicas de clientes (`div.jftiEf`, `span.wiI7pd`, estrellas y autor) en Google Maps, empaquetadas en `lead.reviews`.
- **Modelo de Datos (`server/models/Lead.js`):**
  - Incorporados subdocumentos `reviews` y `dossier` (`primaryPain`, `painPoints`, `targetService`, `consultativeHook`, `suggestedPitch`, `suggestedOffer`, `confidence`).
- **Servicio de Diagnóstico (`server/services/painAnalyzer.js`):**
  - Creado Agente 2 & 3 con soporte dual: inferencia LLM (`gpt-4o-mini`) y motor heurístico determinístico de alta precisión.
  - Clasifica las oportunidades clave: `software_turnero`, `web_express`, `rediseño_web`, `ecommerce`, `ia_natoh`.
- **Backend Pipeline (`server/index.js`):**
  - Integrado `/ingest` para correr auditoría web completa y generación de dossier en background.
  - Creados endpoints `POST /api/leads/:id/analyze-dossier` y `POST /api/leads/batch-analyze-dossier`.
  - Agregado `axios` a dependencias de `server/package.json` y soporte HTTP con `fetch` nativo para cero dependencias externas.
- **Generador de Mensajes Bot (`bot/services/aiTextGenerator.js`):**
  - Integrado `consultativeHook` y `primaryPain` en la generación de secuencias y plantillas de fallback.
  - Añadido `generateQuickDossier` para asegurar que cualquier lead entrante siempre cuente con diagnóstico previo a la mensajería.
- **Sincronización:**
  - Flota completa (`bot`, `bot_1`, `bot_2`, `bot_3`, `bot_4`) sincronizada con `scripts/sync-bots.js`.
- **Validación:**
  - Ejecutados tests automatizados para leads sin web y clínicas con quejas de turnos en reseñas; generaron ganchos y diagnósticos con 100% de precisión.

## Current Session: 2026-10-08 (10:35 Argentina)
- **Objective:** Coherencia de Adquisición de Clientes: Memoria de Zonas GPS en Scraping, Calificación Temprana de Leads Viables y Mensajes Consultivos Hiper-Personalizados (Sin sonar a robot).
- **Status:** ✅ COMPLETED
- **Git Info:** master
- **Deploy:** ✅ Desplegado exitosamente en VPS (`149.50.128.73:5782`). Contenedor `rascafull-crm` online, PM2 backend (8484) y frontend (8485) activos y verificados.

### 43. Memoria Persistente de Zonas GPS, Calificación Pre-Ingesta y Ofertas Especializadas
- **Problema Planteado:**
  1. El scraper repetía zonas en Google Maps y no registraba el historial de búsqueda.
  2. Entraban prospectos no comerciales (policías, ministerios) o con números fijos/inválidos que saturaban la cola y hacían fallar a los bots.
  3. Los mensajes de prospección (especialmente Mensaje 3) sonaban a robot ofreciendo un folleto estático de 6 servicios juntos a cualquier rubro.
  4. Necesidad de enfocar el sistema en un bot estable primero (Bot 1) adaptando el CRM.
- **Solución Implementada:**
  1. **Memoria de Zonas GPS (`ScannedZone.js` & `geoGridScanner.js`):**
     - Mongoose Model `ScannedZone` con índice único `{ zoneId, keyword }`.
     - 26 sub-zonas granulares (CABA, GBA Norte/Oeste/Sur, La Plata, Córdoba, Rosario, Mendoza, Mar del Plata) y catálogo de 15 rubros prioritarios.
     - `getNextRecommendedTarget(city)`: calcula la próxima cuadrícula no explorada o la más antigua, generando la URL exacta de Google Maps.
     - Registro automático de cada lote de leads ingerido en `recordZoneScan`.
     - Endpoints: `GET /api/scraper/next-target`, `GET /api/scraper/zones-history`, `POST /api/scraper/mark-scanned`.
  2. **Calificación Temprana y Sanitización de Teléfonos (`phoneValidator.js` & `server/index.js`):**
     - En `POST /ingest`, se limpian y formatean números celulares argentinos al formato canónico `549...`.
     - Descarte automático (`status: 'discarded'`, `isQualified: false`) de entidades públicas y números fijos/inválidos, manteniendo la cola de prospectos 100% viable.
     - Endpoint `GET /api/leads/qualification-stats` con contadores y ratio de calificación.
  3. **Ofertas No Robóticas Ultra-Especializadas (`aiTextGenerator.js`):**
     - Rediseñado el prompt de Mensaje 3: se eliminó la lista genérica de 6 precios. Ahora presenta exclusivamente la solución que encaja con el negocio (Web Express si no tiene web, Rediseño si es obsoleta, Turnos a Medida para salud/estética/servicios, Carta QR sin comisiones para gastronomía).
     - Se mantuvieron las tarifas transparentes Otoño 2026 sin sonar a plantilla.
     - Sincronización completa de toda la flota (`bot/`, `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`).
  4. **Adaptación del Dashboard CRM (`crm-dashboard/index.html` & `crm-dashboard/app.js`):**
     - Tarjeta en tiempo real de "Leads Calificados" (% calificados, válidos vs descartados).
     - Componente interactivo "Agente 1: Planificador Autónomo de Zonas GPS": muestra zona sugerida, rubro, solución Nexte, cobertura de base de datos, botón "Abrir en Google Maps" con 1 clic, "Copiar Búsqueda", "Otra Zona" y "Marcar Escaneada".
     - Integración reactiva en `fetchStats()` y exportación global a `window`.
  5. **Despliegue y Sanitización en VPS:**
     - Conexión remota por SSH a `149.50.128.73:5782`.
     - Liberados más de 16 GB de caché previa y contenedores obsoletos de Docker (`docker builder prune`, `docker image prune`).
     - Actualizado código a `HEAD` (`git pull origin master`).
     - Recompilado y levantado contenedor `rascafull-crm` con Docker Compose.
     - Verificado estado saludable: `nexte-backend` (puerto 8484) y `nexte-frontend` (puerto 8485) online, MongoDB conectado, 9.4 GB de disco libre.
  6. **Limpieza Radical del Dashboard & Enfoque 100% en Bot 1:**
     - Eliminadas tablas y secciones obsoletas del Dashboard: `Historial Acumulado (Logouts y Números)`, `Tiempo Estimado Restante`, `Mensajes por Bot`, `Leads Rechazados` y `scraperStatusCard`.
     - Unificada la barra superior en 6 KPIs ejecutivos sin duplicidades.
     - Mapeados los nombres de soluciones del Agente 1 a etiquetas humanas legibles (`⚙️ Sistema de Turnos & Gestión Online`, `🌐 Web Express`, etc.).
     - Corregido el cálculo de combinaciones de cuadrículas (390 posibles) y cobertura de BD en `geoGridScanner.js`.
     - Creado endpoint `POST /api/leads/auto-qualify-all` y ajustado `qualification-stats` para auditar y calificar automáticamente leads preexistentes en la cola.
     - Transformada la vista de bots en una tarjeta Hero dedicada a **Bot 1** con botón directo de vinculación WhatsApp / QR y flota secundaria (Bots 2-4) colapsada en reserva.




## Current Session: 2026-10-28 (14:15 Argentina)
- **Objective:** Auditoría técnica exhaustiva de extremo a extremo (Scrapeo en Extensión Chrome, Motor de Envío de Mensajes en Bot y Arquitectura Backend/CRM).
- **Status:** ✅ AUDIT COMPLETED
- **Hallazgos Documentados:** Registrados en `testing_qa.md` (ISSUE-09) cubriendo 8 falencias en la Extensión Chrome, 9 en el Bot de WhatsApp y 5 en el Servidor Central.


## [2026-10-28 15:14] - Ejecución Completa de Remediación (Extensión, Bot y Backend)
- **Extensión Chrome (`extension/` v2.0.0 rev-26):**
  - `background.js`: URL default `http://149.50.128.73:8484`, eliminado `chrome.tabs.onActivated`, reintentos en `postLead`, y bucle autónomo `startAgent1Auto` + `zoneFinished` conectado a `/api/scraper/next-target` y `/api/scraper/mark-scanned`.
  - `popup.html` & `popup.js`: Botones `🤖 Auto-Raspar Zonas GPS (Agente 1)` y `📍 Raspar Vista Actual de Maps`, más producto cartesiano completo en `queue(k, l)`.
  - `content.js`: Reset `stopRequested = false`, `getUpdatedTitleText()` anti-Stale-DOM, corte inteligente en `scrollFeed()` tras 3 scrolls sin cambios, y micro-scroll en panel de detalle para extraer reseñas reales.
- **Bots WhatsApp (`bot/` sincronizado a `bot_1`..`bot_4`):**
  - Aborto real en `/lead/check-messages`, eliminada inyección de 5to mensaje legacy, preservación de estado en vivo (`sequenceAbortedByReply`), corte si falla Msg 1, fix `message.getContact()`, eliminada doble llamada a `client.initialize()`, `log()` unificado con `instanceId`, `syncOfflineMessages()` con `fromMe` real y `onlyExistingLead: true`, e integración de `rateLimiter.getSmartDelay()`.
- **Backend (`server/index.js`):**
  - Auto-recuperación de leads en `processing` >15m y garantía sincrónica de `webAudit` + `dossier` en `GET /next`.
  - Resolución inteligente de `zoneId` y `rubro` en `POST /ingest`, acceso público a `/api/scraper/*` para la extensión, eliminación de rutas duplicadas, protección `SAFE_RESET_GUARD` en resets masivos, y middleware 404 movido al final.

## [2026-11-19 12:35] - Reparación Definitiva de Vinculación QR en Bot 1 y Desbloqueo de Cuota MongoDB Atlas (512 MB → 25.2 MB)
- **Problemas Diagnosticados y Resueltos:**
  1. **Bucle de QR (Conecta y vuelve a aparecer QR / LOGOUT - `ERR-29`):**
     - Eliminado el doble disparo `start_bot` + `/generate-qr` en `crm-dashboard/app.js` y agregados guards `this.isInitializing` y `this.isAuthenticated` + evento `bot_authenticated` en `bot/index.js` (`bot_1..4`) y `server/index.js`.
     - Removido el segundo flag `--user-data-dir=browser-bot_1` que colisionaba con `LocalAuth` (`session-bot_1`), corregido `pgrep -f` / `pkill -9 -f` en `profileManager.js` para matar procesos Chromium huérfanos reales en Debian, y eliminado `--watch=false` en `server/index.js` (que activaba `watching: enabled` en PM2).
     - Agregado monkey-patch en `bot/index.js` (`D-52`) sobre `Client.prototype.inject` y `_registerFramenavigatedHandler` para soportar la nueva ruta standalone `https://web.whatsapp.com/login/` de WhatsApp Web `2.3000.1055376512` (donde `WAWebSocketModel` es `null` antes de escanear el QR, usando `WAWebConnModel.Conn.ref` y `WAWebLoginLaunchSocketUtils.refreshLoginQR()`).
  2. **Cuota de MongoDB Atlas Llena al 100% (`512 MB / 512 MB` - `ERR-30`, `D-51`):**
     - Purgada la colección `logs` (`494.443` documentos, `435,41 MB`), reduciendo el uso total del cluster a **`25,20 MB`** y restableciendo todas las escrituras de leads y mensajes.
     - Desactivada la inserción en MongoDB de cada `console.log` interceptado (`safeLog` y `bot_log`) y añadido índice TTL de 24h (`expires: 86400`) en `server/models/Log.js`.
  3. **Aislamiento de Secuencia Activa ante Mensajes Entrantes de Otros Contactos (`isCurrentProcessingLead`):**
     - En `handleIncomingMessage` (`bot/index.js` y `bot_1..4`), si un contacto anterior o con etiqueta activa (ej. `VENTA`) enviaba un mensaje mientras el bot estaba en medio de una secuencia de 4 mensajes hacia un lead nuevo, `this.abortCurrentSequence = true` se activaba globalmente y cortaba la secuencia del lead actual en el Mensaje 1/4.
     - Ahora `this.abortCurrentSequence` y `this.currentlyProcessingLead.stopSending` solo se activan cuando `isCurrentProcessingLead === true` (el remitente coincide con el lead que está recibiendo la secuencia en ese momento).

## [2026-11-25 14:55] - Mejora Comercial y SEO de Mensajes Salientes con Nuevas Demos en Vivo, Gestión de Ingresos y Prueba Social Anónima (`D-53`)
- **Archivos Actualizados y Sincronizados:**
  1. `bot/services/aiTextGenerator.js` (y `bot_1..4/services/aiTextGenerator.js`):
     - Actualizadas las 7 secuencias dinámicas (`serviceFallbacks`) y el `systemPrompt` / `userPrompt` de OpenAI (`gpt-4o-mini`).
     - Incorporadas las capacidades nuevas de las demos en vivo: **escucha de audios de WhatsApp**, **validación de fotos de comprobantes de seña/transferencia**, **bloqueo automático en Agenda de Turnos/Canchas sin sobreturnos**, **seguimiento automático a las 24 hs** y **módulo de Gestión de Ingresos y Caja**.
     - Incorporada **prueba social anónima** mencionando experiencia real comprobada en **Consultorios Odontológicos, Centros de Estética, Depilación Definitiva, Psicólogos, Empresas de Construcción, Predios de Fútbol, Asociaciones Civiles y Gestión de Ingresos** (prohibiendo estrictamente dar nombres propios de marcas o clientes).
     - Nuevo cierre en **Mensaje 4** (sin link en frío) ofreciendo pasar el acceso a la **demo interactiva en vivo personalizada con el nombre del negocio** para probarla 1 minuto desde el celular.
     - Agregado método `checkHealth()` en `AITextGenerator` para eliminar el warning al iniciar el bot.
  2. `server/services/painAnalyzer.js`:
     - Ampliado el scoring B2B (+20 pts) y los dossiers heurísticos/IA para incluir psicología, depilación, construcción, predios de fútbol, asociaciones civiles y gestión de ingresos.
  3. `server/services/closerCopilot.js` & `server/services/geoGridScanner.js` & `server/index.js`:
     - Actualizado `buildPersonalizedDemoUrl` y la respuesta de 1 clic (`interes_demo`) del Copiloto Closer, sumados los rubros de Psicología, Predios de Fútbol, Construcción y Asociaciones Civiles en `RUBROS_CATALOG`, y actualizado `/api/ai-config`.

## [2026-11-25 15:35] - Agente 6: Estudio ChatGPT de Mensajes de "No Interesados" (Respuestas Humanas Posteriores vs. Auto-Replies y Otros Bots - `D-54`)
- **Archivos Creados y Actualizados:**
  1. `bot/services/responseAnalyzer.js` & `bot/index.js` (sincronizados a `bot_1..4`):
     - Filtrado estricto de auto-respuestas instantáneas de WhatsApp Business (`<18s`, saludos, horarios, menús, vCards) y respuestas de **otros bots / asistentes virtuales** que tratan al número como paciente/cliente (`intent: 'other_bot' | 'auto_reply'`, `isAutomatedOrOtherBot: true`), ignorándolos sin ensuciar métricas ni marcar falsos interesados/no interesados.
     - Cálculo de `responseDelaySeconds` (cuánto tardó la persona en responder después de nuestro mensaje saliente) y `respondedAtMessageNumber` (en cuál de los 4 mensajes respondió).
     - Estudio profundo de cada respuesta humana de "No Interesado" con ChatGPT (`rejectionCategory`, `rejectionStudy`, `improvementTip`).
  2. `server/models/Lead.js` & `server/services/notInterestedAnalyzer.js` & `server/index.js`:
     - Nuevo servicio `notInterestedAnalyzer.js` y endpoints `GET /api/leads/not-interested-study` y `POST /api/leads/study-not-interested`.
     - Limpia automáticamente falsos positivos generados por otros bots y estudia con ChatGPT (`gpt-4o-mini`) todas las respuestas humanas reales de "No Interesados", devolviendo diagnóstico ejecutivo, patrones de objeción oculta (*"Ya tenemos recepcionista"*, *"Ya tenemos sistema"*, *"Por ahora te agradezco"*), análisis de timing y plantillas de rebote.
  3. `crm-dashboard/index.html` & `crm-dashboard/app.js` & `server/services/closerCopilot.js`:
     - Nuevo panel interactivo **"Agente 6: Estudio ChatGPT de No Interesados (Respuestas Humanas Posteriores)"** en el Dashboard CRM y respuestas de rebote en el Copiloto Closer para cada categoría de objeción.

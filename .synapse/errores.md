# 🐛 ERROR LOG & SOLUTIONS

Este archivo documenta errores encontrados y sus soluciones para NO repetirlos.

---

## ERR-01: `outside_business_hours` cuando estamos en horario (2026-02-05)
**Síntoma:** Bot 1 muestra `⚠️ Rate limit alcanzado: outside_business_hours` a las 08:18 Argentina.
**Root Cause:** `rateLimiter.js` funciones `getNextBusinessHour()` y `getSmartDelay()` usaban `new Date().getHours()` que retorna hora UTC del servidor, NO hora Argentina.
**Solución:** Cambiar a usar `this.getArgentinaHour()` y `this.getArgentinaDay()`.
**Commit:** `e7010e4` - `fix: timezone bug in rateLimiter - now uses Argentina time`
**Estado:** ✅ FIXED

---

## ERR-02: `WAPhoneUtils` module not found (2026-02-05)
**Síntoma:** bot_2 se autentica pero nunca llega a "ready", loop infinito de errores `Requiring unknown module "WAPhoneUtils"`.
**Root Cause (EVOLUCIÓN):**
1. Primero creímos que era por usar `pedroslopez` fork viejo → probamos `purpule-fox` fork
2. El tarball de `purpule-fox` daba 404 → probamos npm `^1.34.6`
3. npm `^1.34.6` NO tiene el fix → comparamos con bot_1 que SÍ funciona
4. **DESCUBRIMIENTO:** bot_1 usa `git+https://github.com/pedroslopez/whatsapp-web.js.git` (git master)

**Solución FINAL:** Usar git master, NO npm:
```json
"whatsapp-web.js": "git+https://github.com/pedroslopez/whatsapp-web.js.git"
"puppeteer": "^22.15.0"
```
**Commit:** `6eeea0f` - `fix: bot_2 now uses git master whatsapp-web.js like bot_1`
**Estado:** 🟡 PENDING VPS REBUILD

---

## ERR-03: `docker compose build bot_2` falla silenciosamente
**Síntoma:** El comando retorna éxito pero no hace nada. Los cambios en `bot_2/package.json` nunca se desplegaron.
**Root Cause:** `docker-compose.yml` tiene UN solo servicio llamado `app`. El comando `docker compose build bot_2` dice "no such service" pero SILENCIOSAMENTE.
**Solución:** SIEMPRE usar `docker compose build --no-cache` sin nombre de servicio.
**Decisión:** D-06 LOCKED
**Estado:** ✅ DOCUMENTED

---

## ERR-04: `Code 21` Chromium Profile Lock
**Síntoma:** `The profile appears to be in use by another Chromium process`
**Root Cause:** Sesiones anteriores dejaron archivos lock en `/app/bot_X/sessions/`.
**Solución:** Limpiar manualmente: `rm -rf /srv/rascafull/bot_2/sessions` + `docker compose restart`
**Decisión:** D-03 LOCKED (no copiar `.wwebjs_auth` al Dockerfile)
**Estado:** ✅ DOCUMENTED

---

## ERR-05: `daily-limits.json` location confusion (2026-02-06)
**Síntoma:** `docker exec` failed finding `/app/bot/stats/daily-limits-bot_1.json`.
**Root Cause:** The `rateLimiter.js` logic defaults to `global` instanceId unless explicitly overridden in constructor. The file is actually named `daily-limits.json` (without `global` prefix in some versions, or `daily-limits-global.json`).
**Discovery:** Actual file on VPS was `daily-limits.json` inside `/app/bot/stats`.
**Solución:** Always check `ls /app/bot/stats` before assuming filename.
**Estado:** ✅ DOCUMENTED

---

## ERR-06: `session_dead` tragado como `quick_not_registered` (2026-02-10)
**Síntoma:** Bot_2 marcó 50+ leads como `not_interested` en ráfaga durante crash de Chromium.
**Root Cause:** Errors `detached Frame`, `Target closed` en los catch INTERNOS de `isRegisteredUser`/`getNumberId` no eran detectados. Caían al return genérico `quick_not_registered`.
**Solución:** Añadir detección de errores de sesión en catches internos + retornar `session_dead` inmediato.
**Commit:** `ee23cb3`
**Estado:** ✅ FIXED

---

## ERR-07: quickVerify falsos negativos ~43% con WhatsApp Business (2026-02-11)
**Síntoma:** Bot_1 marcaba leads válidos como `quick_not_registered` sin crash de sesión. 6 de 14 leads afectados.
**Root Cause:** `isRegisteredUser()` de wwebjs es poco confiable con cuentas WhatsApp Business. Retorna `false` para números que SÍ tienen WhatsApp.
**Solución:** Cuando quickVerify dice no → revisar últimos 100 mensajes del chat con `fetchMessages()`. Si hay mensajes nuestros → falso negativo confirmado, marcar `contacted`. Si no hay historial → marcar `check_failed` para reintento.
**⚠️ NO usar `sendMessage('.')` como trial**: crea chats para cualquier número, incluso inválidos.
**Commit:** `872359d`
**Estado:** ✅ FIXED

---

## ERR-08: Lead no encontrado cuando responde vía LID (2026-02-11)
**Síntoma:** Bot recibe respuesta de WhatsApp Business (`@lid`), resuelve el número real, pero `/leads?search=` no lo encuentra. Bot sigue enviando 4 mensajes completos.
**Root Cause:** La búsqueda HTTP del lead por teléfono no matchea con el formato guardado en la DB.
**Solución:** Tracking in-memory del lead actual (`this.currentlyProcessingLead`). El message handler compara directamente el número entrante (resolviendo LID) con el lead en proceso. Flag `stopSending` corta la secuencia.
**Commit:** `41b7e10`
**Estado:** ✅ FIXED

---

## ERR-17: UnixHTTPConnectionPool read timeout (read timeout=60) (2026-06-11)
**Síntoma:** Durante el despliegue en la VPS, `docker compose` compila exitosamente pero falla al crear/iniciar el contenedor arrojando error de timeout.
**Root Cause:** El demonio de Docker está saturado, sin memoria/recursos suficientes para responder en 60 segundos a las llamadas de compose de crear la red y contenedores.
**Solución:** Reiniciar el daemon de Docker (`systemctl restart docker`), liberar espacio y recursos de Docker (`docker system prune -f`), e incrementar el tiempo de espera por defecto de Docker Compose definiendo `COMPOSE_HTTP_TIMEOUT=300`.
**Estado:** ✅ DOCUMENTED

---

## ERR-09: Auto-reply de WhatsApp Business abortaba secuencia (2026-02-17)
**Síntoma:** Bot 1 recibía auto-respuestas de WhatsApp Business (menús, bienvenidas) y las interpretaba como respuestas humanas. Esto causaba: `⛔ SECUENCIA ABORTADA` tras el primer mensaje, `isRejection()` clasificaba auto-replies como rechazos y enviaba disculpas.
**Root Cause:** `handleIncomingMessage` no distinguía entre auto-replies y respuestas reales. CUALQUIER mensaje del número actual → `stopSending = true` + `abortCurrentSequence = true`. Además `isRejection()` procesaba auto-replies y los clasificaba como rechazos.
**Solución (3 partes):**
1. `isQuickAutoReply()` — Nuevo método con detección por keywords ("gracias por comunicarte", "bienvenido", "menú"), estructura (3+ `?`, emojis numerados 1️⃣2️⃣), y timing (<5s para mensajes >300 chars).
2. Guard en response detection — Si `isQuickAutoReply()` → NO setear `stopSending`/`abortCurrentSequence`. Bot envía reconocimiento ("Veo que tienen respuesta automática") y sigue.
3. Guard antes de `isRejection()` — Si auto-reply → `return` sin pasar por análisis de rechazo.
**Validación en producción:** `🤖 Auto-reply ignorado en análisis de rechazo: "No comprendí tu mensaje. Si deseás ser atendido por un aseso..."` ← FUNCIONANDO
**Commit:** `350b108`
**Estado:** ✅ FIXED

---

## ERR-10: Loop infinito de leads sin teléfono / número inválido (2026-02-18)
**Síntoma:** Leads con `no_phone` o `invalid_phone` volvían a status `pending` → bot los procesaba de nuevo → mismo error → `pending` → loop eterno.
**Root Cause:** Fix anterior (sesión 2026-02-17) cambió `not_interested`/`failed` a `pending` SIN distinguir entre errores transitorios y permanentes. Un lead SIN teléfono nunca va a tener teléfono.
**Solución (Smart Discard):**
- `no_phone` → `discarded` (PERMANENTE, no vuelve a cola)
- `invalid_phone` → `discarded` (PERMANENTE, formato no va a cambiar)
- `internal_error` → `pending` con contador `retryCount` (max 3, después `failed`)
- Nuevo status `discarded` agregado al enum de Lead schema.
**Archivos modificados:** `bot/index.js`, `server/models/Lead.js`
**Commit:** `350b108`
**Estado:** ✅ FIXED

---

## ERR-11: bot_2 no tenía los fixes de bot_1 (2026-02-18)
**Síntoma:** bot_2 seguía abortando secuencias por auto-replies porque no tenía `isQuickAutoReply()` ni los guards.
**Root Cause:** D-11 (cada bot tiene código independiente). Fixes aplicados solo a `bot/index.js` no aplican a `bot_2/index.js`.
**Solución:** Sincronizados manualmente: `isQuickAutoReply()`, guards en handler, auto-reply acknowledgment, `autoReplyDetected` flag.
**Bug encontrado durante sync:** Al aplicar el segundo chunk del fix, el `else` se perdió, causando que el branch de auto-reply Y el de respuesta real se ejecutaran juntos. Corregido inmediatamente.
**Commit:** `350b108`
**Estado:** ✅ FIXED

---

## ERR-12: Syntax errors by naive string replacement in bot files (Current Session)
**Síntoma:** `SyntaxError: Missing catch or finally after try` o `Unexpected token }` al correr los bots.
**Root Cause:** Añadir el bloque `if (isRecent)` usando reemplazo de texto puro rompió el anidamiento de corchetes e incluso borró líneas accidentalmente en `bot_4`.
**Solución:** Validar siempre con `node -c bot/index.js` tras cada parche masivo. Restauración de corchetes manual en los 4 bots.
**Estado:** ✅ FIXED

---

## ERR-13: Bot stays inactive, sleeping 600+ minutes (2026-02-23)
**Síntoma:** Bot inicia correctamente con status "ready" pero el Smart Loop pausa inmediatamente reportando `Rate Limit (outside_business_hours)` a una hora en la que debería trabajar.
**Root Cause:** Los bots instanciaban `new IntelligentRateLimiter()` sin el atributo `this.instanceId`. El limiter caía en el fallback "global", guardando todos los stats en el mismo `daily-limits-global.json`. Por lo tanto, un bot (ej. Bot 1) gastaba la cuota o alteraba la fecha/fase forzando a los demás (Bot 2, 3, 4) al límite.
**Solución:** Inicializar siempre pasándole la variable correcta: `this.rateLimiter = new IntelligentRateLimiter(this.instanceId)`.
**Estado:** ✅ FIXED

---

## ERR-14: Endpoint POST /messages 500 TypeError (2026-02-23)
**Síntoma:** Excepciones no capturadas rompiendo el proceso o impidiendo procesados futuros. Error TypeError con `replace()` is not a function al llamar a la BD.
**Root Cause:** Mensajes nativos de sistema de WhatsApp (`status@broadcast` - estados y actualizaciones de canales) entran por el event listener de `message`. Como no traen un JID estándar numeríco, al llegar al backend, `req.body.phone` venía inválido o nulo.
**Solución:** Abortar el flujo temprano chequeando `if (message.from === 'status@broadcast') return;` directamente en los bots. Y agregar un if validando `!phone` en `/messages` de `server/index.js` retornando un Bad Request (400) en lugar de un Error 500.
**Estado:** ✅ FIXED

---

## ERR-15: SyntaxError and corrupted template generator files with mathematically incorrect savings ($180k to $530k) (2026-05-24)
**Síntoma:** Los bots no iniciaban (SyntaxError) debido a un bloque de código roto y duplicado en `advancedTemplateGenerator.js` en la línea 145 (`Nexte es transparencia y resulta        this.propuestas = [`). Además, la promoción del "Combo Otoño Todo Junto" indicaba un ahorro de `$180.000` (el cual no correspondía con el precio de lista de `$950.000` a promo `$420.000`), confundiendo al cliente.
**Root Cause:**
1. Un reemplazo naive fallido en la sesión previa corrompió la estructura del array de propuestas en `advancedTemplateGenerator.js`, dejando código duplicado y roto.
2. El ahorro de `$180.000` se había calculado erróneamente en base a la diferencia entre los precios promo individuales sumados ($600k) y el combo promo ($420k), en lugar de la diferencia real del precio de lista ($950k) contra la promo combo ($420k), lo cual da un ahorro real de **$530.000**.
**Solución:**
1. Se reescribió de manera limpia y robusta el bloque del array `this.presentaciones` (cerrándolo correctamente) y el array de las 10 variantes de `this.propuestas` en `advancedTemplateGenerator.js` para corregir la sintaxis rota y actualizar todas las descripciones a los correctos **$530.000** de ahorro directo.
2. Se eliminaron los duplicados del array y se escaparon correctamente las comillas en la propuesta 9 (`Tu sitio web \"dominio propio\"`).
3. Se corrió la sincronización `sync-bots.js` y se validó la sintaxis (`node -c`) exitosamente en todos los bots (`bot`, `bot_1` a `bot_4`).
**Estado:** ✅ FIXED

---

## ERR-16: Bots get stuck during initialize() or throw TargetCloseError when starting second bot due to naive pkill & headless Chrome (2026-05-24)
**Síntoma:**
1. Al iniciar `bot_1`, se queda congelado indefinidamente en `? Inicializando cliente WhatsApp...` y nunca muestra el QR ni da error.
2. Al iniciar `bot_2`, arroja un error crítico `TargetCloseError: Protocol error (Runtime.callFunctionOn): Target closed` y se detiene.
3. El primer bot activo se muere de repente apenas se prende el segundo.
**Root Cause:**
1. **Conflicto de Headless Mode:** En versiones de Puppeteer v22+, la bandera `headless: true` activa la "nueva" versión headless de Chrome. Esta versión es inestable, muy pesada en RAM/CPU, y tiende a colgarse (hanging `initialize()`) o crashearse en entornos de contenedores slim como Docker.
2. **Naive pkill en Startup:** El script `profileManager.js` ejecutaba en su arranque un comando global `pkill -9 -f chromium`. Dado que todos los bots (`bot_1` a `bot_4`) se ejecutan dentro del mismo contenedor Docker (`rascafull-crm`), levantar un bot (como `bot_2`) mataba instantáneamente el proceso Chromium activo de cualquier otro bot en ejecución (como `bot_1`), causando caídas cruzadas.
**Solución:**
1. **Configuración Estable de Headless:** Se cambió en `bot/index.js` la configuración de Puppeteer para forzar `headless: 'shell'` en lugar de `true` si la variable `HEADLESS` en el entorno es verdadera, alineándolo con la decisión bloqueada `D-01`. Esto utiliza el motor de headless clásico, sumamente estable y liviano en Docker.
# 🐛 ERROR LOG & SOLUTIONS

Este archivo documenta errores encontrados y sus soluciones para NO repetirlos.

---

## ERR-22: `HTTP 500` en el Scraper al enviar un negocio a `POST /ingest` (2026-11-26)
**Síntoma:** La extensión de Chrome muestra `HTTP 500` (y reintenta 3 veces) al raspar ciertos negocios de Google Maps.
**Root Cause:** Cuando un negocio de Google Maps no tiene teléfono cargado (`phone: ""`), el chequeo de duplicados en `POST /ingest` (`if (cleanSuffix.length >= 8) ... else if (effectivePhone)`) no se ejecutaba porque `effectivePhone` era un string vacío `""`. Si ese mismo negocio sin teléfono ya había sido scrapeado antes (quedando guardado como `discarded`), `Lead.create()` chocaba contra el índice único compuesto `name_1_phone_1` de MongoDB (`E11000 duplicate key error collection: gmaps-leads-scraper.leads index: name_1_phone_1 dup key: { name: "...", phone: "" }`), lanzando una excepción no controlada que devolvía `HTTP 500`.
**Solución:** Chequear siempre `{ name: leadData.name, phone: effectivePhone }` antes de crear el documento en `POST /ingest` y capturar `createErr.code === 11000` en `Lead.create()` para tratarlo como `duplicates++` con respuesta `200 OK`.
**Estado:** ✅ FIXED

---

## ERR-23: Scraper vuelve hacia arriba y empieza de nuevo con tarjetas anteriores (2026-11-26)
**Síntoma:** Al llegar al final de las tarjetas de Google Maps, el scroll saltaba violentamente hacia arriba y el scraper volvía a cliquear la tarjeta #1, #2, etc.
**Root Cause:** `cardsList()` en `extension/content.js` hacía `[...document.querySelectorAll('[role="article"]'), ...document.querySelectorAll('a.hfpxzc')]` y usaba `new Set(nodes)`. Como el `<div>` y su `<a>` hijo son nodos DOM diferentes, el array tenía TODAS las tarjetas duplicadas (`[art1..artN, link1..linkN]`). Al llegar al índice `N`, tomaba `link1` y llamaba a `scrollIntoView()`, saltando de golpe arriba del todo.
**Solución:** Recolectar únicamente `a.hfpxzc[href*="/maps/place/"]` deduplicados por `PlaceKey` canónico (`!1s0x...:0x...` o slug), procesar por defecto **Abajo → Arriba (`bottom-up`)** desde el final del scroll con búsqueda viva del nodo DOM + `sessionProcessedKeys` + pre-chequeo por lote en `/api/scraper/check-places`.
**Estado:** ✅ FIXED

---

## ERR-24: `ScannedZone` fallaba al guardar zonas manuales (`center.lat is required`) (2026-11-26)
**Síntoma:** Al terminar o ingestar zonas manuales, `recordZoneScan` arrojaba `ValidationError: center.lat is required` y además Mongoose descartaba `lastScannedAt` y `scanCount` porque no existían en el esquema.
**Root Cause:** `ScannedZoneSchema` exigía `center.lat` y `center.lng` como `required: true` y carecía de los campos `lastScannedAt`, `scanCount`, `searchQuery`, `googleMapsUrl` y `scrapeDirection`.
**Solución:** Hacer opcionales `center.lat`/`lng` (`default: null`), añadir todos los campos de telemetría/URL/dirección al esquema, y conectar un configurador completo en CRM (`Config: scraper_config`) sincronizado con la extensión.
**Estado:** ✅ FIXED

---

## ERR-25: Tarjeta que no abre marcada falsamente como "Duplicado" + falsos positivos por nombre en `check-places` (2026-11-27)
**Síntoma:** Si al hacer clic sobre una tarjeta de Google Maps la ficha no abría (ej. tapada por la barra superior con `block: 'nearest'`), `getUpdatedTitleText` devolvía el título del negocio anterior tras 3.8s, extraía la ficha previa y la marcaba como `🔄 Duplicado` sin haber abierto nunca el negocio nuevo. Además, `check-places` comparaba solo por `name`, pudiendo saltar sucursales o negocios homónimos en otras provincias.
**Root Cause:** Fallback silencioso `if (Date.now() - t0 > 3800) return cur;` en `getUpdatedTitleText`, uso de `block: 'nearest'`, y match por `name` en `POST /api/scraper/check-places`.
**Solución:** 1) Eliminar el fallback silencioso en `getUpdatedTitleText` y lanzar error si el panel sigue en `prevTitle` para reintentar 3 veces con `block: 'center'` y eventos completos de mouse; si falla, marcar `⚠️ No abrió` (nunca `Duplicado`). 2) En `POST /api/scraper/check-places`, verificar exclusivamente por `placeKey` / CID exacto (`0x...:0x...`) o `mapsUrl` exacto.
**Estado:** ✅ FIXED

---

## ERR-26: `BOT 1` congelado en "QR Escaneado (Sincronizando...)" tras 4 días por `detached Frame` + `SingletonLock` (2026-11-30)
**Síntoma:** El dashboard quedaba en *"QR Escaneado (Sincronizando...)"* y `nexte-bot1` entraba en loop `SESSION_DEAD: Attempted to use detached Frame` y luego fallaba con `Failed to create /app/bot/sessions/session-bot_1/SingletonLock: File exists (17)`.
**Root Cause:** Tras 4 días de uptime, WhatsApp Web refrescó el frame; el Circuit Breaker intentaba `destroy()` + `initialize()` dentro del mismo proceso Node sin frenar `smartLoop` ni limpiar `SingletonLock` ni salir para reinicio limpio de PM2.
**Solución:** 1) Reinicio limpio inmediato en VPS preservando la sesión autenticada (`+5491157351676` reconectado y enviando sin re-escanear QR). 2) En `bot/index.js` (`bot_1..4`), cuando el Circuit Breaker detecta 3 `SESSION_DEAD`, detiene `processingTimer`, destruye cliente, limpia perfil y ejecuta `process.exit(1)` para auto-recuperación limpia vía PM2.
**Estado:** ✅ FIXED

---

## ERR-27: Extensión Chrome no abría tarjetas / leía `[role="main"][0]` vacío en Google Maps (2026-12-09)
**Síntoma:** La extensión no lograba abrir/leer las fichas de negocios en Google Maps (quedaba sin extraer datos o marcaba `⚠️ No abrió`).
**Root Cause:** Google Maps renderiza **dos** nodos `[role="main"]`: `[0]` es el sidebar de resultados (con `h1` `"Resultados"` y `"Patrocinado"`, y 0 teléfonos/direcciones/webs) y `[1]` es el panel real del negocio (`aria-label="<Nombre>"`, `h1.DUwDvf`). `content.js` hacía `document.querySelector('[role="main"]')` (tomando siempre `[0]`), usaba `behavior: 'smooth'` antes de `.click()` sin esperar fin de animación, y `isSponsoredCard` podía bloquear el `waitFor` inicial cuando las primeras tarjetas eran patrocinadas.
**Solución:** Implementado `getDetailMainPanel(expectedLabel)` que filtra cualquier `[role="main"]` que contenga `[role="feed"]` o `"Resultados"`, espera real `waitForOpenedBusinessPanel()` validando panel + `h1.DUwDvf` + cambio de URL, `scrollIntoView({ behavior: 'auto', block: 'center' })` + `dispatchRealClickSequence()` con coordenadas `clientX/clientY` y fallback por título `.qBF1Pd` / `[role="article"]`, y timeout de seguridad 15s en `sendBg()`.
**Estado:** ✅ FIXED

---

## ERR-01: `outside_business_hours` cuando estamos en horario (2026-02-05)
**Síntoma:** Bot 1 muestra `⚠️ Rate limit alcanzado: outside_business_hours` a las 08:18 Argentina.
**Root Cause:** `rateLimiter.js` funciones `getNextBusinessHour()` y `getSmartDelay()` usaban `new Date().getHours()` que retorna hora UTC del servidor, NO hora Argentina.
**Solución:** Cambiar a usar `this.getArgentinaHour()` y `this.getArgentinaDay()`.
**Commit:** `e7010e4` - `fix: timezone bug in rateLimiter - now uses Argentina time`
**Estado:** ✅ FIXED

---

## ERR-02: `WAPhoneUtils` module not found (2026-02-05)
**Síntoma:** bot_2 se autentica pero nunca llega a "ready", loop infinito de errores `Requiring unknown module "WAPhoneUtils"`.
**Root Cause (EVOLUCIÓN):**
1. Primero creímos que era por usar `pedroslopez` fork viejo → probamos `purpule-fox` fork
2. El tarball de `purpule-fox` daba 404 → probamos npm `^1.34.6`
3. npm `^1.34.6` NO tiene el fix → comparamos con bot_1 que SÍ funciona
4. **DESCUBRIMIENTO:** bot_1 usa `git+https://github.com/pedroslopez/whatsapp-web.js.git` (git master)

**Solución FINAL:** Usar git master, NO npm:
```json
"whatsapp-web.js": "git+https://github.com/pedroslopez/whatsapp-web.js.git"
"puppeteer": "^22.15.0"
```
**Commit:** `6eeea0f` - `fix: bot_2 now uses git master whatsapp-web.js like bot_1`
**Estado:** 🟡 PENDING VPS REBUILD

---

## ERR-03: `docker compose build bot_2` falla silenciosamente
**Síntoma:** El comando retorna éxito pero no hace nada. Los cambios en `bot_2/package.json` nunca se desplegaron.
**Root Cause:** `docker-compose.yml` tiene UN solo servicio llamado `app`. El comando `docker compose build bot_2` dice "no such service" pero SILENCIOSAMENTE.
**Solución:** SIEMPRE usar `docker compose build --no-cache` sin nombre de servicio.
**Decisión:** D-06 LOCKED
**Estado:** ✅ DOCUMENTED

---

## ERR-04: `Code 21` Chromium Profile Lock
**Síntoma:** `The profile appears to be in use by another Chromium process`
**Root Cause:** Sesiones anteriores dejaron archivos lock en `/app/bot_X/sessions/`.
**Solución:** Limpiar manualmente: `rm -rf /srv/rascafull/bot_2/sessions` + `docker compose restart`
**Decisión:** D-03 LOCKED (no copiar `.wwebjs_auth` al Dockerfile)
**Estado:** ✅ DOCUMENTED

---

## ERR-05: `daily-limits.json` location confusion (2026-02-06)
**Síntoma:** `docker exec` failed finding `/app/bot/stats/daily-limits-bot_1.json`.
**Root Cause:** The `rateLimiter.js` logic defaults to `global` instanceId unless explicitly overridden in constructor. The file is actually named `daily-limits.json` (without `global` prefix in some versions, or `daily-limits-global.json`).
**Discovery:** Actual file on VPS was `daily-limits.json` inside `/app/bot/stats`.
**Solución:** Always check `ls /app/bot/stats` before assuming filename.
**Estado:** ✅ DOCUMENTED

---

## ERR-06: `session_dead` tragado como `quick_not_registered` (2026-02-10)
**Síntoma:** Bot_2 marcó 50+ leads como `not_interested` en ráfaga durante crash de Chromium.
**Root Cause:** Errors `detached Frame`, `Target closed` en los catch INTERNOS de `isRegisteredUser`/`getNumberId` no eran detectados. Caían al return genérico `quick_not_registered`.
**Solución:** Añadir detección de errores de sesión en catches internos + retornar `session_dead` inmediato.
**Commit:** `ee23cb3`
**Estado:** ✅ FIXED

---

## ERR-07: quickVerify falsos negativos ~43% con WhatsApp Business (2026-02-11)
**Síntoma:** Bot_1 marcaba leads válidos como `quick_not_registered` sin crash de sesión. 6 de 14 leads afectados.
**Root Cause:** `isRegisteredUser()` de wwebjs es poco confiable con cuentas WhatsApp Business. Retorna `false` para números que SÍ tienen WhatsApp.
**Solución:** Cuando quickVerify dice no → revisar últimos 100 mensajes del chat con `fetchMessages()`. Si hay mensajes nuestros → falso negativo confirmado, marcar `contacted`. Si no hay historial → marcar `check_failed` para reintento.
**⚠️ NO usar `sendMessage('.')` como trial**: crea chats para cualquier número, incluso inválidos.
**Commit:** `872359d`
**Estado:** ✅ FIXED

---

## ERR-08: Lead no encontrado cuando responde vía LID (2026-02-11)
**Síntoma:** Bot recibe respuesta de WhatsApp Business (`@lid`), resuelve el número real, pero `/leads?search=` no lo encuentra. Bot sigue enviando 4 mensajes completos.
**Root Cause:** La búsqueda HTTP del lead por teléfono no matchea con el formato guardado en la DB.
**Solución:** Tracking in-memory del lead actual (`this.currentlyProcessingLead`). El message handler compara directamente el número entrante (resolviendo LID) con el lead en proceso. Flag `stopSending` corta la secuencia.
**Commit:** `41b7e10`
**Estado:** ✅ FIXED

---

## ERR-17: UnixHTTPConnectionPool read timeout (read timeout=60) (2026-06-11)
**Síntoma:** Durante el despliegue en la VPS, `docker compose` compila exitosamente pero falla al crear/iniciar el contenedor arrojando error de timeout.
**Root Cause:** El demonio de Docker está saturado, sin memoria/recursos suficientes para responder en 60 segundos a las llamadas de compose de crear la red y contenedores.
**Solución:** Reiniciar el daemon de Docker (`systemctl restart docker`), liberar espacio y recursos de Docker (`docker system prune -f`), e incrementar el tiempo de espera por defecto de Docker Compose definiendo `COMPOSE_HTTP_TIMEOUT=300`.
**Estado:** ✅ DOCUMENTED

---

## ERR-09: Auto-reply de WhatsApp Business abortaba secuencia (2026-02-17)
**Síntoma:** Bot 1 recibía auto-respuestas de WhatsApp Business (menús, bienvenidas) y las interpretaba como respuestas humanas. Esto causaba: `⛔ SECUENCIA ABORTADA` tras el primer mensaje, `isRejection()` clasificaba auto-replies como rechazos y enviaba disculpas.
**Root Cause:** `handleIncomingMessage` no distinguía entre auto-replies y respuestas reales. CUALQUIER mensaje del número actual → `stopSending = true` + `abortCurrentSequence = true`. Además `isRejection()` procesaba auto-replies y los clasificaba como rechazos.
**Solución (3 partes):**
1. `isQuickAutoReply()` — Nuevo método con detección por keywords ("gracias por comunicarte", "bienvenido", "menú"), estructura (3+ `?`, emojis numerados 1️⃣2️⃣), y timing (<5s para mensajes >300 chars).
2. Guard en response detection — Si `isQuickAutoReply()` → NO setear `stopSending`/`abortCurrentSequence`. Bot envía reconocimiento ("Veo que tienen respuesta automática") y sigue.
3. Guard antes de `isRejection()` — Si auto-reply → `return` sin pasar por análisis de rechazo.
**Validación en producción:** `🤖 Auto-reply ignorado en análisis de rechazo: "No comprendí tu mensaje. Si deseás ser atendido por un aseso..."` ← FUNCIONANDO
**Commit:** `350b108`
**Estado:** ✅ FIXED

---

## ERR-10: Loop infinito de leads sin teléfono / número inválido (2026-02-18)
**Síntoma:** Leads con `no_phone` o `invalid_phone` volvían a status `pending` → bot los procesaba de nuevo → mismo error → `pending` → loop eterno.
**Root Cause:** Fix anterior (sesión 2026-02-17) cambió `not_interested`/`failed` a `pending` SIN distinguir entre errores transitorios y permanentes. Un lead SIN teléfono nunca va a tener teléfono.
**Solución (Smart Discard):**
- `no_phone` → `discarded` (PERMANENTE, no vuelve a cola)
- `invalid_phone` → `discarded` (PERMANENTE, formato no va a cambiar)
- `internal_error` → `pending` con contador `retryCount` (max 3, después `failed`)
- Nuevo status `discarded` agregado al enum de Lead schema.
**Archivos modificados:** `bot/index.js`, `server/models/Lead.js`
**Commit:** `350b108`
**Estado:** ✅ FIXED

---

## ERR-11: bot_2 no tenía los fixes de bot_1 (2026-02-18)
**Síntoma:** bot_2 seguía abortando secuencias por auto-replies porque no tenía `isQuickAutoReply()` ni los guards.
**Root Cause:** D-11 (cada bot tiene código independiente). Fixes aplicados solo a `bot/index.js` no aplican a `bot_2/index.js`.
**Solución:** Sincronizados manualmente: `isQuickAutoReply()`, guards en handler, auto-reply acknowledgment, `autoReplyDetected` flag.
**Bug encontrado durante sync:** Al aplicar el segundo chunk del fix, el `else` se perdió, causando que el branch de auto-reply Y el de respuesta real se ejecutaran juntos. Corregido inmediatamente.
**Commit:** `350b108`
**Estado:** ✅ FIXED

---

## ERR-12: Syntax errors by naive string replacement in bot files (Current Session)
**Síntoma:** `SyntaxError: Missing catch or finally after try` o `Unexpected token }` al correr los bots.
**Root Cause:** Añadir el bloque `if (isRecent)` usando reemplazo de texto puro rompió el anidamiento de corchetes e incluso borró líneas accidentalmente en `bot_4`.
**Solución:** Validar siempre con `node -c bot/index.js` tras cada parche masivo. Restauración de corchetes manual en los 4 bots.
**Estado:** ✅ FIXED

---

## ERR-13: Bot stays inactive, sleeping 600+ minutes (2026-02-23)
**Síntoma:** Bot inicia correctamente con status "ready" pero el Smart Loop pausa inmediatamente reportando `Rate Limit (outside_business_hours)` a una hora en la que debería trabajar.
**Root Cause:** Los bots instanciaban `new IntelligentRateLimiter()` sin el atributo `this.instanceId`. El limiter caía en el fallback "global", guardando todos los stats en el mismo `daily-limits-global.json`. Por lo tanto, un bot (ej. Bot 1) gastaba la cuota o alteraba la fecha/fase forzando a los demás (Bot 2, 3, 4) al límite.
**Solución:** Inicializar siempre pasándole la variable correcta: `this.rateLimiter = new IntelligentRateLimiter(this.instanceId)`.
**Estado:** ✅ FIXED

---

## ERR-14: Endpoint POST /messages 500 TypeError (2026-02-23)
**Síntoma:** Excepciones no capturadas rompiendo el proceso o impidiendo procesados futuros. Error TypeError con `replace()` is not a function al llamar a la BD.
**Root Cause:** Mensajes nativos de sistema de WhatsApp (`status@broadcast` - estados y actualizaciones de canales) entran por el event listener de `message`. Como no traen un JID estándar numeríco, al llegar al backend, `req.body.phone` venía inválido o nulo.
**Solución:** Abortar el flujo temprano chequeando `if (message.from === 'status@broadcast') return;` directamente en los bots. Y agregar un if validando `!phone` en `/messages` de `server/index.js` retornando un Bad Request (400) en lugar de un Error 500.
**Estado:** ✅ FIXED

---

## ERR-15: SyntaxError and corrupted template generator files with mathematically incorrect savings ($180k to $530k) (2026-05-24)
**Síntoma:** Los bots no iniciaban (SyntaxError) debido a un bloque de código roto y duplicado en `advancedTemplateGenerator.js` en la línea 145 (`Nexte es transparencia y resulta        this.propuestas = [`). Además, la promoción del "Combo Otoño Todo Junto" indicaba un ahorro de `$180.000` (el cual no correspondía con el precio de lista de `$950.000` a promo `$420.000`), confundiendo al cliente.
**Root Cause:**
1. Un reemplazo naive fallido en la sesión previa corrompió la estructura del array de propuestas en `advancedTemplateGenerator.js`, dejando código duplicado y roto.
2. El ahorro de `$180.000` se había calculado erróneamente en base a la diferencia entre los precios promo individuales sumados ($600k) y el combo promo ($420k), en lugar de la diferencia real del precio de lista ($950k) contra la promo combo ($420k), lo cual da un ahorro real de **$530.000**.
**Solución:**
1. Se reescribió de manera limpia y robusta el bloque del array `this.presentaciones` (cerrándolo correctamente) y el array de las 10 variantes de `this.propuestas` en `advancedTemplateGenerator.js` para corregir la sintaxis rota y actualizar todas las descripciones a los correctos **$530.000** de ahorro directo.
2. Se eliminaron los duplicados del array y se escaparon correctamente las comillas en la propuesta 9 (`Tu sitio web \"dominio propio\"`).
3. Se corrió la sincronización `sync-bots.js` y se validó la sintaxis (`node -c`) exitosamente en todos los bots (`bot`, `bot_1` a `bot_4`).
**Estado:** ✅ FIXED

---

## ERR-16: Bots get stuck during initialize() or throw TargetCloseError when starting second bot due to naive pkill & headless Chrome (2026-05-24)
**Síntoma:**
1. Al iniciar `bot_1`, se queda congelado indefinidamente en `? Inicializando cliente WhatsApp...` y nunca muestra el QR ni da error.
2. Al iniciar `bot_2`, arroja un error crítico `TargetCloseError: Protocol error (Runtime.callFunctionOn): Target closed` y se detiene.
3. El primer bot activo se muere de repente apenas se prende el segundo.
**Root Cause:**
1. **Conflicto de Headless Mode:** En versiones de Puppeteer v22+, la bandera `headless: true` activa la "nueva" versión headless de Chrome. Esta versión es inestable, muy pesada en RAM/CPU, y tiende a colgarse (hanging `initialize()`) o crashearse en entornos de contenedores slim como Docker.
2. **Naive pkill en Startup:** El script `profileManager.js` ejecutaba en su arranque un comando global `pkill -9 -f chromium`. Dado que todos los bots (`bot_1` a `bot_4`) se ejecutan dentro del mismo contenedor Docker (`rascafull-crm`), levantar un bot (como `bot_2`) mataba instantáneamente el proceso Chromium activo de cualquier otro bot en ejecución (como `bot_1`), causando caídas cruzadas.
**Solución:**
1. **Configuración Estable de Headless:** Se cambió en `bot/index.js` la configuración de Puppeteer para forzar `headless: 'shell'` en lugar de `true` si la variable `HEADLESS` en el entorno es verdadera, alineándolo con la decisión bloqueada `D-01`. Esto utiliza el motor de headless clásico, sumamente estable y liviano en Docker.
2. **Matado Quirúrgico de Procesos (Targeted pkill):** Se modificaron los métodos `killZombieChrome` y `cleanProfileLocks` en `profileManager.js` para recibir el `instanceId` actual. El bot ahora realiza un matado de procesos selectivo buscando la clave `browser-${instanceId}` (que mapea a su directorio `--user-data-dir` único), garantizando que un bot **nunca** interrumpa ni mate los procesos de otro bot activo.
3. Se sincronizó (`sync-bots.js`) y se validó en todas las carpetas.
**Estado:** ✅ FIXED

---

## ERR-18: Cuenta de WhatsApp restringida por 7 días (2026-06-16)
**Síntoma:** El bot no envía mensajes y se observa en la cuenta del teléfono una restricción de dispositivos vinculados por 7 días.
**Root Cause:** Detección automática por parte de WhatsApp de mensajes fríos masivos/prospección automatizada.
**Solución:** Acción operativa: Esperar a que expire la penalización (y reanudar con límites diarios muy bajos de 10-15) o borrar sesión en `/srv/rascafull/bot/sessions` para escanear un nuevo número de teléfono.
**Estado:** ✅ DIAGNOSED / OPERATIONAL

---

## ERR-19: Docker build falla con "ResourceExhausted / no space left on device" por build context de 4.51GB con sesiones de Chromium (2026-09-17)
**Síntoma:** Al ejecutar `docker compose build --no-cache`, el build transfiere un contexto de 4.51GB y falla en el paso 17 `COPY . .` con:
`failed to solve: ResourceExhausted: failed to copy files: write /app/bot_3/sessions/session-bot_3/Default/Service Worker/ScriptCache/...: no space left on device`.
Posteriormente `docker compose up -d` falla con `no space left on device`.
**Root Cause:**
1. `.dockerignore` no excluía los directorios de sesiones de los bots secundarios (`bot_1/sessions`, `bot_2/sessions`, `bot_3/sessions`, `bot_4/sessions`), perfiles de Chrome ni caches de WhatsApp (`.wwebjs_cache`, `.wwebjs_auth`).
2. Chromium dentro de las sesiones acumula gigabytes de `ScriptCache` y `Cache`.
3. Al no estar ignorados, Docker transfiere 4.51GB en el context y copia gigabytes dentro de la imagen, llenando el disco del VPS al 100%.
**Solución:**
1. Actualizar `.dockerignore` con `**/sessions`, `**/chrome-profile`, `**/.wwebjs_auth`, `**/.wwebjs_cache`, `logs/`, `**/*.log`, etc. El build context baja de 4.51GB a ~5MB.
2. En el VPS: limpiar el cache de build acumulado (`docker builder prune -a -f` y `docker system prune -f`), purgar caches temporales de Chromium en `*/sessions/*/Default/Service Worker/ScriptCache` y `Cache`, y liberar espacio en disco.
3. Hacer commit y push a GitHub para que `git pull` descargue los cambios y el nuevo `.dockerignore`.
**Estado:** ✅ FIXED

---

## ERR-20: Extensión abortaba al cambiar de pestaña, descartaba leads por Stale DOM (`h1` anterior) y no reseteaba `stopRequested` (2026-10-28)
**Síntoma:**
1. Cambiar de pestaña en Chrome detenía inmediatamente el scraping.
2. Si se presionaba "Detener" una vez, no volvía a funcionar hasta recargar Google Maps (F5).
3. Entre el 30% y 50% de las tarjetas de Google Maps se saltaban como "Lead duplicado en sesión" a pesar de ser comercios distintos.
**Root Cause:**
1. `background.js` tenía un listener en `chrome.tabs.onActivated` que llamaba a `stopScraping()`.
2. `content.js` nunca reseteaba `stopRequested = false` al iniciar una nueva cola.
3. Al hacer click en una tarjeta nueva, `getTitleEl()` leía inmediatamente el `h1` de la tarjeta anterior antes de que React/Maps actualizara el panel lateral.
**Solución:**
1. Eliminado `chrome.tabs.onActivated` en `background.js` y agregado modo autónomo GPS (`startAgent1Auto`) + `scrapeCurrentView`.
2. Reseteo de `stopRequested = false` al inicio de cada ejecución en `content.js`.
3. Nuevo `getUpdatedTitleText(prevTitle, expectedLabel)` en `content.js` que espera a que el `h1` coincida con el `aria-label` de la tarjeta clickeada o cambie respecto al `prevTitle`, más micro-scroll en el panel de detalle para cargar reseñas.
**Estado:** ✅ FIXED

---

## ERR-21: Sobrescritura de estado de leads respondidos en vivo, 5to mensaje legacy y `ReferenceError: msg is not defined` en Bot (2026-10-28)
**Síntoma:**
1. Cuando un lead respondía en vivo a mitad de secuencia (pasando a `interested` o `not_interested`), al salir del bucle `sendMessageSequence` el bot lo pisaba con `status: 'contacted'`.
2. Cuando un lead tenía auto-respuesta de WhatsApp Business, el bot inyectaba un 5to mensaje genérico (`salesPitches`) encima de los 4 mensajes de IA.
3. Si un contacto `@lid` respondía durante la secuencia, `msg.getContact()` lanzaba `ReferenceError: msg is not defined`.
**Root Cause:**
1. `updateLeadStatus(lead.id, 'contacted')` se ejecutaba incondicionalmente después del bucle `for` en `sendMessageSequence`.
2. Bloque legacy de `salesPitches.splice` seguía activo en `bot/index.js`.
3. Variable mal nombrada (`msg` en vez de `message`) en `handleIncomingMessage`.
**Solución:**
1. Flag `sequenceAbortedByReply` y contador `actualMessagesSent` para preservar el estado si la secuencia se interrumpió por respuesta o etiqueta en vivo.
2. Eliminado el bloque de inyección de 5to mensaje y activado aborto real cuando `/lead/check-messages` devuelve `safeToSend: false`.
3. Corregido `await message.getContact()`, eliminada doble llamada a `this.client.initialize()` y sincronizados `bot/`, `bot_1/`, `bot_2/`, `bot_3/`, `bot_4/`.
**Estado:** ✅ FIXED

---

## ERR-22: `MODULE_NOT_FOUND` para `cheerio` y `openai` dentro del contenedor `rascafull-crm` en `/app/server` (2026-11-12)
**Síntoma:** Al reiniciar `nexte-backend` en producción tras sincronizar `webScraper.js`, `painAnalyzer.js` y `closerCopilot.js`, PM2 reportaba `Error: Cannot find module 'cheerio'` y luego `Error: Cannot find module 'openai'`.
**Root Cause:** El contenedor Docker `rascafull-crm` instala dependencias aisladas por subcarpeta (`/app/server/node_modules`) donde están `axios`, `express`, `mongoose`, `socket.io`, `joi`, pero no `cheerio` ni el SDK `openai`.
**Solución:**
1. En `server/services/webScraper.js`, se reemplazó `cheerio` por extracción regex nativa ultrarrápida para `<title>`, `viewport`, links de Instagram/Facebook, widgets de reservas y chat.
2. En `server/services/painAnalyzer.js`, `server/services/closerCopilot.js` y `bot*/services/aiTextGenerator.js`, se reemplazó `require('openai')` por llamadas HTTP directas vía `axios.post('https://api.openai.com/v1/chat/completions', ...)` sin dependencias externas adicionales.
**Estado:** ✅ FIXED

---

## ERR-23: Falso positivo de `existing_messages` en `/lead/check-messages` por colisión de claves `$or` y fallo de validación de `status: 'received'` en `Message.js` (2026-11-13)
**Síntoma:**
1. Al escanear el QR en `bot_1` (`nexte-bot1`), el bot generaba los 4 mensajes con IA pero abortaba en el paso `4.5️⃣ Ejecutando DOBLE-CHECK de seguridad contra BD...` con razón `existing_messages`, marcando los leads como `contacted` sin enviar los mensajes.
2. En `nexte-backend-error.log` aparecía `Message validation failed: status: 'received' is not a valid enum value for path 'status'`.
**Root Cause:**
1. En `GET /lead/check-messages` (`server/index.js`), el filtro de `Message.countDocuments` tenía dos propiedades literales `$or` al mismo nivel (`{ $or: [filtroTelefono], $or: [filtroSaliente] }`). En JavaScript la segunda clave `$or` sobrescribe la primera, haciendo que MongoDB contara todos los mensajes salientes de toda la base de datos sin filtrar por teléfono (`existingOutboundMessages > 0` siempre).
2. En `server/models/Message.js`, el `enum` de `status` no incluía `'received'`, que es el valor asignado en `POST /messages` para mensajes entrantes (`fromMe: false`).
**Solución:**
1. Envuelto ambos bloques `$or` dentro de un `$and: [ { $or: [...] }, { $or: [...] } ]` en `GET /lead/check-messages` (`server/index.js`).
2. Agregado `'received'` al `enum` de `status` en `server/models/Message.js`.
3. Agregada rutina automática al iniciar `server/index.js` que devuelve a `status: 'pending'` los leads marcados como `contacted` en las últimas 12 horas que tengan `0` mensajes salientes reales en la colección `Message`.
**Estado:** ✅ FIXED

---

## ERR-24: `this.whatsappChecker.formatForWhatsApp is not a function` en envío manual desde CRM y resolución `@lid` (2026-11-13)
**Síntoma:**
1. Al enviar un mensaje manual desde el chat del CRM, `bot/index.js` arrojaba `TypeError: this.whatsappChecker.formatForWhatsApp is not a function`.
2. Cuando un cliente respondía desde una cuenta WhatsApp Business con identificador `@lid` (ej. `264257305936919@lid`), se guardaba el mensaje con el número del LID en lugar del teléfono real del lead.
**Root Cause:**
1. `this.whatsappChecker` en `bot/index.js` es un objeto plano con `verifyWithRetry`, mientras que `formatForWhatsApp` se importa como función independiente desde `./services/phoneValidator`.
2. `handleIncomingMessage` guardaba el mensaje antes de resolver el `@lid` contra el contacto o el historial de `Message`.
**Solución:**
1. Reemplazado `this.whatsappChecker.formatForWhatsApp(cleanDigits)` por `formatForWhatsApp(cleanDigits)` en `handleManualReply` (`bot/index.js`) y añadida resolución de `@lid` en backend y bot.
**Commit:** `af9bf83`
**Estado:** ✅ FIXED

---

## ERR-25: Mención inexacta de estrellas (`⭐`) y falso `"sin reseñas"` en mensajes salientes de IA (2026-11-13)
**Síntoma:**
El bot envió como Mensaje 1: *"Noté que ANDINO CENTRO ODONTOLÓGICO tiene una calificación de 3.8 ⭐ pero sin reseñas"* y el cliente respondió *"tenemos 4.7 y si tenemos reseñasss chee"*.
**Root Cause:**
1. En `extension/content.js`, `main.querySelector('div.F7nice...')` buscaba dentro de todo `[role="main"]` (que en ciertos layouts de Google Maps incluye también la columna de resultados de búsqueda), pudiendo capturar las estrellas de otra tarjeta de la lista en vez del encabezado del local activo (`div.TIHn2`).
2. Si el selector de cantidad de reseñas no hacía match (`lead.reviewCount === null`), la expresión `${lead.reviewCount || 0} reseñas` en `painAnalyzer.js` y `aiTextGenerator.js` convertía `null` en **`0 reseñas`**, haciendo que OpenAI redactara `"pero sin reseñas"` tanto en el mensaje como en `lead.dossier.consultativeHook`.
**Solución:**
1. **Eliminación 100% de Estrellas y Reseñas en Mensajes (`D-47`):** Se quitó por completo toda mención o variable de `rating` y `reviewCount` de `bot/services/aiTextGenerator.js` (`bot_1..4`), `server/services/painAnalyzer.js` y `/api/ai-config` (`server/index.js`), prohibiendo hablar de estrellas, puntajes o reseñas y agregando un filtro post-generación que reemplaza cualquier gancho que mencione reseñas o `⭐`.
2. **Sanitización en MongoDB:** Al iniciar `server/index.js`, se limpian automáticamente todos los `dossier` existentes en la base de datos que contengan `"reseña"`, `"estrella"`, `"calificación"` o `"⭐"`.
3. **Cabecera Estricta en Extensión (`extension/content.js`):** Se acotó la extracción de `rating` y `reviewCount` exclusivamente a `div.TIHn2, div.lMbq3e` y jamás se fuerza `0` cuando el dato no está disponible.
**Estado:** ✅ FIXED

---

## ERR-26: `nexte-bot1` no iniciaba automáticamente tras reinicio del VPS o del contenedor Docker (2026-11-16)
**Síntoma:**
El usuario reporta que hoy no se enviaron mensajes. Al revisar `npx pm2 list` dentro de `rascafull-crm`, solo figuraban `nexte-backend` y `nexte-frontend`, mientras que `nexte-bot1` no estaba corriendo.
**Root Cause:**
1. El VPS (`149.50.128.73`) tuvo un reinicio de sistema/contenedor (`reboot system boot 6.1.0-56-amd64`), y el archivo `ecosystem.config.js` que ejecuta `pm2-runtime` al levantar el contenedor solo incluía `nexte-backend` y `nexte-frontend`, omitiendo `nexte-bot1`.
2. Además, en `session-bot_1` quedaban archivos de bloqueo huérfanos (`SingletonLock`, `SingletonCookie`, `SingletonSocket`, `DevToolsActivePort`) tras un apagado abrupto del contenedor, y `ProfileManager.killZombieChrome` solo buscaba `browser-bot_1` en vez de `session-bot_1`.
**Solución:**
1. Agregado `nexte-bot1` (con `AUTO_START: "true"`, `BOT_INSTANCE_ID: "bot_1"`) a `ecosystem.config.js`.
2. Agregado un **Auto-Start Watchdog** en `server/index.js` que 10 segundos después de iniciar `nexte-backend` verifica si existe `bot/sessions/session-bot_1` y si `bot_1` no está conectado a Socket.IO, levantando automáticamente `nexte-bot1` en PM2.
3. Mejorado `ProfileManager` para limpiar también `DevToolsActivePort` y procesos huérfanos de `session-${instanceId}`.
**Estado:** ✅ FIXED


---

## ERR-27: `?rubro=...&negocio=...` bloqueaba el cambio de rubro en `/demos` por `useEffect` sobre callback inestable (2026-11-17)
**Síntoma:** Al ingresar a `natohsystems.com/demos?rubro=odontologia&negocio=ONE%20Smile`, hacer clic en otro rubro (*CRM Presupuestos*, *Carta QR*, etc.) devolvía instantáneamente la vista a `odontologia`.
**Root Cause:** `DemoUrlSync` tenía `[r, n, onParams]` como dependencias de `useEffect`, pero `handleUrlParams` (`onParams`) se recreaba en cada render de `DemosInteractiveContent`. Cualquier `setActiveRubro` disparaba re-render -> recreaba `onParams` -> re-ejecutaba el `useEffect` reseteando el rubro al de la URL.
**Solución:** Guardar `onParams` en `useRef` dentro de `DemoUrlSync` y depender únicamente de `[r, n]`.
**Estado:** ✅ FIXED

---

## ERR-28: `overflow-x-hidden` en `html` y `body` anulaba `position: sticky` en todo `natohsystems.com` (2026-11-17)
**Síntoma:** Tanto el `Navbar` (`sticky top-0`) como la barra móvil de `/demos` (`sticky top-16`) se desplazaban 1:1 fuera de pantalla al scrollear hacia abajo.
**Root Cause:** `app/layout.tsx` (`html` y `body` con `overflow-x-hidden`) y `app/globals.css` (`overflow-x: hidden`) fuerzan en CSS que `overflow-y` compute a `auto`, rompiendo todo descendiente `position: sticky`.
**Solución:** Reemplazar `overflow-x-hidden` / `overflow-x: hidden` por `overflow-x-clip` / `overflow-x: clip` en ambos archivos.
**Estado:** ✅ FIXED

---

## ERR-29: Bucle de QR en `bot_1` (conecta y vuelve a mostrar el QR / LOGOUT) por doble proceso Chromium, doble `--user-data-dir`, flag `--watch=false` en PM2 y nueva ruta `/login/` de WhatsApp Web 2.3000+ (2026-11-19)
**Síntoma:**
1. Al escanear el código QR de `bot_1` desde el celular, el QR parpadea (aparece y desaparece), muestra brevemente que se conectó y segundos después vuelve a mostrar el QR o cae en `🔌 WhatsApp desconectado: LOGOUT`.
2. Al iniciar una sesión limpia en WhatsApp Web `2.3000.1055376512`, `whatsapp-web.js@1.34.7` queda colgado en `initialize()` o arroja `Execution context was destroyed, most likely because of a navigation`.
**Root Cause:**
1. **Doble Disparo y Re-entrada sin Guard (`isInitializing` / `isAuthenticated`):** En `crm-dashboard/app.js`, `requestBotQR` emitía simultáneamente `sendCommand(instanceId, 'start_bot')` por Socket.IO y `POST /api/bot/:instanceId/generate-qr` (que volvía a emitir `start_bot`). Además, al escanear el QR, el evento `authenticated` ponía `this.lastQr = null` mientras `this.isReady` seguía en `false` durante los 5–15s de carga de chats. Cualquier solicitud entrante veía `!this.isReady && !this.lastQr`, llamaba a `this.client.destroy()` a mitad de arranque/autenticación (dejando el Chromium #1 vivo como proceso huérfano) y lanzaba un segundo proceso Chromium #2 sobre la misma carpeta `session-bot_1`. Ambos procesos competían por IndexedDB/ServiceWorker (`AbortError: Failed to access storage` → `LOGOUT`), y el Chromium #1 huérfano seguía emitiendo QRs cada 20s, pisando el estado `"ready"` del dashboard con `"qr_required"`.
2. **Doble `--user-data-dir` y `pgrep -E` inválido en Linux:** `bot/index.js` pasaba `--user-data-dir=.../browser-bot_1` además del `--user-data-dir=.../session-bot_1` inyectado por `LocalAuth`, y `profileManager.js` ejecutaba `pgrep -E -f` (flag `-E` inválido en Debian `procps`), por lo que `killZombieChrome` fallaba silenciosamente sin matar procesos Chromium huérfanos.
3. **Flag `--watch=false` en PM2 CLI:** En `server/index.js`, `pm2 start ... --watch=false` era interpretado por `commander` como `--watch "false"` (truthy), activando `watching: enabled` sobre `/app/bot`.
4. **Nueva Ruta Standalone `https://web.whatsapp.com/login/` (WA Web `2.3000.1055376512`):** Meta separó la ruta `/login/` para sesiones no autenticadas, donde `window.require('WAWebSocketModel')` devuelve `null` hasta después del login, mientras `WAWebConnModel.Conn.ref` ya emite el QR.
**Solución:**
1. **Guards Anti-Concurrencia y Estado `authenticated` (`bot/index.js`, `server/index.js`, `crm-dashboard/app.js`):** Agregados `this.isInitializing` y `this.isAuthenticated`, evento `bot_authenticated` hacia el backend/dashboard (limpiando `botQRS.delete(instanceId)` e ignorando QRs tardíos si el bot ya está `authenticated` o `ready`), eliminado el doble envío Socket+REST en `requestBotQR`, y removido el `--user-data-dir` duplicado.
2. **Fix `ProfileManager.killZombieChrome` y PM2:** Removidos `-E`/`-e` de `pgrep`/`pkill` en `profileManager.js`, eliminado `--watch=false` en `server/index.js` y unificado el nombre canónico `nexte-bot1` con `pm2 describe ... && pm2 restart || pm2 start`.
3. **Monkey-Patch `Client.prototype.inject` para `/login/` (`D-52`):** Soporte en `bot/index.js` (y `bot_1..4`) para detectar `location.pathname.startsWith('/login')` + `WAWebConnModel.Conn.ref`, auto-refrescar el QR con `WAWebLoginLaunchSocketUtils.refreshLoginQR()` y reintentar automáticamente `inject()` si ocurre `Execution context was destroyed` durante la navegación `/` ↔ `/login/`.
**Estado:** ✅ FIXED

---

## ERR-30: Bloqueo total de escrituras en MongoDB Atlas (`code: 8000, AtlasError: you are over your space quota, using 512 MB of 512 MB`) por colección `logs` sin TTL (2026-11-19)
**Síntoma:**
`nexte-backend-error.log` arrojaba `MongoServerError: you are over your space quota, using 512 MB of 512 MB. Writes are blocked on your cluster` y `nexte-bot1` fallaba al procesar leads con `Request failed with status code 500`.
**Root Cause:**
El interceptor global `safeLog` (`server/index.js`) y el handler `socket.on('bot_log')` guardaban cada línea de consola (incluyendo bloques ASCII de códigos QR y logs internos de Chromium) en la colección `logs` de MongoDB Atlas sin índice TTL, acumulando `494.443` documentos (`435,41 MB` de datos + índices) hasta llenar el límite de 512 MB del tier M0.
**Solución:**
1. Se purgó la colección `logs` en MongoDB Atlas, bajando el uso total de la base de datos de **512 MB / 512 MB** a **25,20 MB / 512 MB** y desbloqueando inmediatamente todas las escrituras.
2. En `server/index.js`, `safeLog` y `socket.on('bot_log')` ahora transmiten en vivo por Socket.IO (`realtime_bot_log`) y se apoyan en los logs en disco de PM2 sin insertar cada `console.log` en MongoDB.
3. En `server/models/Log.js`, se agregó un índice TTL de 24 horas (`expires: 86400`) en `timestamp` para que los logs explícitos del sistema se auto-purguen diariamente.
**Estado:** ✅ FIXED

---

## ERR-31: `[comms] sendIq called before startComms` quemaba todos los leads nuevos a `manual_review` sin reiniciar el bot (2026-12-14)
**Síntoma:**
`nexte-bot1` figuraba `online` y conectado en el dashboard/PM2 dentro del horario laboral, pero no enviaba ningún mensaje; al raspar 77 negocios nuevos, todos desaparecían de `pending` en ~5 minutos quedando en `manual_review` mientras el bot volvía a imprimir `NO HAY LEADS DISPONIBLES`.
**Root Cause:**
1. Tras ~48h de inactividad en Chromium (`WhatsApp Web v2.3000.1057361855` -> actualización a `v2.3000.1058888057`), el socket interno de comunicaciones de WhatsApp Web quedó caído y tanto `client.isRegisteredUser()` como `client.getNumberId()` lanzaban `[comms] sendIq called before startComms` (308 errores = 4 intentos × 77 leads).
2. En `bot/services/whatsappChecker.js` (`quickVerify`), ambos bloques `catch` internos solo detectaban `detached` / `Target closed` / `Session closed` y **tragaban** `sendIq called before startComms`, volviendo inalcanzable el `catch` externo que intentaba manejar ese error y devolviendo falsamente `{ valid: false, method: 'quick_not_registered' }`.
3. En `bot/index.js` (`sendMessageSequence`), cualquier resultado distinto de `session_dead` se marcaba directamente como `status: 'manual_review'`, reseteando `consecutiveSessionDeadCount = 0` e impidiendo que saltara el Circuit Breaker de auto-recuperación en PM2.
**Solución:**
1. En `bot/services/whatsappChecker.js` (y sincronizado en `bot_1..4`), se agregó `isFatalSessionError(err)` (incluyendo `sendIq called before startComms`, `startComms`, `detached`, `Target closed`, `Session closed`, `Execution context was destroyed`, `Protocol error`, `browser has disconnected`) + pre-chequeo de `client.getState()` antes de `isRegisteredUser()` + devolución de `session_dead` inmediata en ambos `catch` internos y `quick_error_retry` cuando todos los intentos fallan por error/timeout.
2. En `bot/index.js`, se agregó listener `change_state`, protección en `sendMessageSequence` para que `session_dead` y `quick_error_retry` devuelvan el lead a `pending` sin quemarlo a `manual_review`, reset de `lastProcessedLead`/`consecutiveAttempts` en `session_dead` (evitando falsos "stuck lead" → `contacted`), y escalado a `SESSION_DEAD` si falla el envío del Mensaje 1 por comms caído.
3. Desplegado en VPS (`rascafull-crm`), reiniciado `nexte-bot1` limpiamente (actualizó a WA Web `v2.3000.1058888057`), restaurados los 77 leads de hoy a `pending` y verificado envío real en vivo con `QuickVerify: quick_verified` + `ACK: 2`.
**Estado:** ✅ FIXED

---

## ERR-32: Extensión Chrome `v3.2.0` quedaba congelada en una ficha (`⚠️ No abrió` / `Reintento 2...`) por eventos sintéticos `pointer/mouse` rompiendo `jsaction/clickmod` de Google Maps (2026-12-15)
**Síntoma:**
Al raspar resultados en Google Maps (`tienda de ropa showroom indumentaria` en Salta), la extensión lograba abrir 1–2 tarjetas y luego todas las siguientes (`KRONOS`, `RINA indumentaria`, etc.) marcaban `⚠️ No abrió` mientras el panel central quedaba congelado en la ficha anterior (`Divinas Boutique`).
**Root Cause:**
1. Prueba en vivo en Chrome real sobre Google Maps demostró que `dispatchRealClickSequence()` (que disparaba `pointerdown`/`mousedown`/`pointerup`/`mouseup` sintéticos con `buttons: 1` justo antes de `a.click()`) obtuvo **0 / 5 (0%)** de aperturas: el manejador Wiz `jsaction="...;clickmod:pane.wfvdle..."` de Google Maps abortaba el cambio de panel al recibir el gesto sintético, cambiando solo `location.href` sin montar el nuevo `[role="main"]`.
2. Adicionalmente, `waitForOpenedBusinessPanel()` aceptaba `keyInUrl` o `urlChanged` incluso cuando `curTitle` seguía siendo `prevTitle`, devolviendo prematuramente el panel viejo antes de que terminara de renderizar la ficha nueva.
**Solución (`extension/content.js` rev-33 / `manifest.json` v3.3.0):**
1. Eliminado `dispatchRealClickSequence()`. `clickCardReliably()` ahora usa los 3 métodos verificados **5 / 5 (100%)** en Chrome real: Intento 1 `anchor.click()` puro, Intento 2 cerrar ficha abierta (`button[aria-label="Cerrar"]`) + `anchor.click()` puro, Intento 3 cerrar ficha + `anchor.focus()` + `KeyboardEvent('Enter')`.
2. Blindaje en `waitForOpenedBusinessPanel()`: nunca retorna si `curTitle` coincide con `prevTitle` (salvo que se cliquee el mismo negocio) y exige encabezado real `h1.DUwDvf` / `h1.fontHeadlineLarge`.
3. Fallback de teléfono desde la tarjeta (`.UsdlK`) y limpieza de íconos Material (`\uE000-\uF8FF`) en `address`.
4. Verificado end-to-end en Chrome real sobre Salta (`40` tarjetas detectadas, `4/4` primeras fichas abiertas en el primer intento con 0 reintentos, teléfonos y direcciones exactos).
**Estado:** ✅ FIXED
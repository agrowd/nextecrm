const originalConsoleLog = console.log;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
const originalConsoleInfo = console.info;

let isLoggingInternal = false;

function safeBotLog(level, args, originalFn) {
  originalFn.apply(console, args);

  if (isLoggingInternal) return;
  isLoggingInternal = true;

  try {
    const message = args.map(arg => {
      if (arg === null) return 'null';
      if (arg === undefined) return 'undefined';
      if (typeof arg === 'object') {
        try {
          return JSON.stringify(arg);
        } catch (e) {
          return '[Circular or Non-Serializable Object]';
        }
      }
      return arg.toString();
    }).join(' ');

    const socket = global.botSocket;
    const instanceId = process.env.BOT_INSTANCE_ID || 'bot';
    if (socket && socket.connected) {
      // No saturar red/DB con bloques gigantes de ASCII QR ni logs internos del navegador
      if (message && !message.includes('▄▄▄') && !message.includes('███') && !message.includes('[BROWSER LOG]')) {
        socket.emit('bot_log', {
          instanceId,
          level,
          message: message.length > 1000 ? message.slice(0, 1000) + '...' : message,
          timestamp: new Date().toISOString()
        });
      }
    }
  } catch (err) {
    originalConsoleError('Error in bot safeBotLog interceptor:', err);
  } finally {
    isLoggingInternal = false;
  }
}

console.log = (...args) => safeBotLog('info', args, originalConsoleLog);
console.error = (...args) => safeBotLog('error', args, originalConsoleError);
console.warn = (...args) => safeBotLog('warn', args, originalConsoleWarn);
console.info = (...args) => safeBotLog('info', args, originalConsoleInfo);

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const axios = require('axios');
const cron = require('node-cron');
const path = require('path');
const fs = require('fs');
require('dotenv').config();
const { io } = require('socket.io-client');

// 🩹 MONKEY PATCH: Fix para evitar crash por EBUSY en Windows al cerrar sesión
// Esto captura el error cuando Puppeteer intenta borrar archivos bloqueados
const originalLogout = LocalAuth.prototype.logout;
LocalAuth.prototype.logout = async function () {
  try {
    await originalLogout.call(this);
  } catch (err) {
    // Ignorar error EBUSY (típico de Windows)
    if (err.message && (err.message.includes('EBUSY') || err.code === 'EBUSY')) {
      console.log('🛡️ EBUSY error interceptado en logout (Windows file lock) - Ignorando para mantener bot vivo');
    } else {
      console.error('Error en LocalAuth.logout:', err);
      // No relanzar para evitar crash fatal
    }
  }
};

// 🩹 MONKEY PATCH (D-52): Soporte para la nueva ruta standalone https://web.whatsapp.com/login/ (WA Web 2.3000.1055376512+)
// En /login/, WAWebSocketModel es null hasta después de escanear el QR, mientras WAWebConnModel.Conn.ref ya emite el QR.
// Además auto-reintenta inject() si ocurre "Execution context was destroyed" durante la redirección / -> /login/ o /login/ -> /.
try {
  let puppeteer;
  try {
    puppeteer = require('puppeteer');
  } catch (e) {
    puppeteer = require('whatsapp-web.js/node_modules/puppeteer-core');
  }
  const { Events, WhatsWebURL } = require('whatsapp-web.js/src/util/Constants');
  const { exposeFunctionIfAbsent } = require('whatsapp-web.js/src/util/Puppeteer');
  const { LoadUtils } = require('whatsapp-web.js/src/util/Injected/Utils');
  const WebCacheFactory = require('whatsapp-web.js/src/webCache/WebCacheFactory');
  const { ClientInfo } = require('whatsapp-web.js/src/structures');
  const InterfaceController = require('whatsapp-web.js/src/util/InterfaceController');

  Client.prototype.initialize = async function () {
    let browser = null;
    let page = null;

    await this.authStrategy.beforeBrowserInitialized();

    const puppeteerOpts = this.options.puppeteer;
    if (puppeteerOpts && (puppeteerOpts.browserWSEndpoint || puppeteerOpts.browserURL)) {
      browser = await puppeteer.connect(puppeteerOpts);
      page = await browser.newPage();
    } else {
      const browserArgs = [...(puppeteerOpts.args || [])];
      if (this.options.userAgent !== false && !browserArgs.find((arg) => arg.includes('--user-agent'))) {
        browserArgs.push(`--user-agent=${this.options.userAgent}`);
      }
      browserArgs.push('--disable-blink-features=AutomationControlled');

      browser = await puppeteer.launch({
        ...puppeteerOpts,
        args: browserArgs,
      });
      page = (await browser.pages())[0];
    }

    if (this.options.proxyAuthentication !== undefined) {
      await page.authenticate(this.options.proxyAuthentication);
    }
    if (this.options.userAgent !== false) {
      await page.setUserAgent(this.options.userAgent);
    }
    if (this.options.bypassCSP) await page.setBypassCSP(true);

    this.pupBrowser = browser;
    this.pupPage = page;

    await this.authStrategy.afterBrowserInitialized();

    if (this.options.evalOnNewDoc !== undefined) {
      await page.evaluateOnNewDocument(this.options.evalOnNewDoc);
    }

    console.log(`🌐 [WWebJS] Navegando a ${WhatsWebURL}...`);
    await Promise.race([
      page.goto(WhatsWebURL, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
        referer: 'https://whatsapp.com/',
      }).catch((err) => {
        console.log(`ℹ️ [WWebJS] Navegación inicial redirigida (${err.message})`);
      }),
      new Promise((r) => setTimeout(r, 15000)),
    ]);

    console.log(`✅ [WWebJS] page.goto completado (URL actual: ${page.url()}). Registrando framenavigated e iniciando inject()...`);
    this._registerFramenavigatedHandler();
    await this.inject();
  };

  Client.prototype._registerFramenavigatedHandler = function () {
    if (this._framenavigatedRegistered) return;
    this._framenavigatedRegistered = true;

    this.pupPage.on('framenavigated', async (frame) => {
      if (frame.parentFrame() !== null) return;
      try {
        console.log(`🧭 [WWebJS] framenavigated -> ${frame.url()}`);
        const isLogout = frame.url().includes('post_logout=1') || this.lastLoggedOut;
        if (isLogout) {
          this.emit(Events.DISCONNECTED, 'LOGOUT');
          await this.authStrategy.logout();
          await this.authStrategy.beforeBrowserInitialized();
          await this.authStrategy.afterBrowserInitialized();
          this.lastLoggedOut = false;
        }
        const storeAvailable = await this.pupPage.evaluate(() => {
          return typeof window.WWebJS !== 'undefined';
        }).catch(() => false);
        if (!isLogout && storeAvailable) return;
        await this.inject();
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        if (!msg.includes('Execution context was destroyed') && !msg.includes('aborted')) {
          console.warn('⚠️ [WWebJS framenavigated]:', msg);
        }
      }
    });
  };

  Client.prototype.inject = async function () {
    if (this._injectAbort) this._injectAbort.abort();
    const abort = new AbortController();
    this._injectAbort = abort;

    const pollEvaluate = async (fn, timeoutMs) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (abort.signal.aborted) return null;
        try {
          const res = await this.pupPage.evaluate(fn);
          if (res) return res;
        } catch (e) {
          const msg = String(e && e.message ? e.message : e);
          if (!msg.includes('Execution context was destroyed') && !msg.includes('Cannot find context')) {
            throw e;
          }
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error('pollEvaluate timeout');
    };

    try {
      const authTimeout = this.options.authTimeoutMs || 30000;
      console.log(`💉 [WWebJS] inject() paso 1: esperando window.Debug.VERSION...`);
      await pollEvaluate(() => Boolean(window.Debug && window.Debug.VERSION), authTimeout);
      if (abort.signal.aborted) return;

      await this.setDeviceName(this.options.deviceName, this.options.browserName);
      const pairWithPhoneNumber = this.options.pairWithPhoneNumber;
      const version = await this.getWWebVersion();
      console.log(`💉 [WWebJS] inject() paso 2: WhatsApp Web v${version} en ${this.pupPage.url()}`);

      const needAuthentication = await pollEvaluate(() => {
        const state = window.require?.('WAWebSocketModel')?.Socket?.state;
        if (!state) {
          const isLoginRoute = window.location.pathname.startsWith('/login');
          const conn = window.require?.('WAWebConnModel')?.Conn;
          const isReg = Boolean(window.require?.('WAWebUserPrefsMultiDevice')?.isRegistered?.());
          if ((isLoginRoute || !isReg) && conn && Boolean(conn.ref)) {
            return { need: true, state: 'UNPAIRED' };
          }
          return false;
        }
        if (state === 'OPENING' || state === 'UNLAUNCHED' || state === 'PAIRING') {
          return false;
        }
        return {
          need: state === 'UNPAIRED' || state === 'UNPAIRED_IDLE',
          state,
        };
      }, authTimeout);
      if (abort.signal.aborted || !needAuthentication) return;
      console.log(`💉 [WWebJS] inject() paso 3: needAuthentication=${JSON.stringify(needAuthentication)}`);

      if (needAuthentication.need) {
        const { failed, failureEventPayload, restart } = await this.authStrategy.onAuthenticationNeeded();
        if (failed) {
          this.emit(Events.AUTHENTICATION_FAILURE, failureEventPayload);
          await this.destroy();
          if (restart) return this.initialize();
          return;
        }

        if (pairWithPhoneNumber && pairWithPhoneNumber.phoneNumber) {
          this.requestPairingCode(
            pairWithPhoneNumber.phoneNumber,
            pairWithPhoneNumber.showNotification,
            pairWithPhoneNumber.intervalMs,
          );
        } else {
          let qrRetries = 0;
          this.on(Events.LOADING_SCREEN, () => {
            qrRetries = 0;
          });

          await exposeFunctionIfAbsent(this.pupPage, 'onQRChangedEvent', async (qr) => {
            this.emit(Events.QR_RECEIVED, qr);
            if (this.options.qrMaxRetries > 0) {
              qrRetries++;
              if (qrRetries > this.options.qrMaxRetries) {
                this.emit(Events.DISCONNECTED, 'Max qrcode retries reached');
                await this.destroy();
              }
            }
          });

          await exposeFunctionIfAbsent(this.pupPage, 'onLoginRouteAuthenticated', async () => {
            console.log('🔐 [WWebJS] Transición post-QR detectada desde /login/ -> Re-inyectando sesión...');
            setTimeout(() => {
              this.inject().catch((e) => console.warn('⚠️ [WWebJS post-login inject]:', e.message));
            }, 500);
          });

          await this.pupPage.evaluate(async () => {
            const registrationInfo = await window.require('WAWebSignalStoreApi').waSignalStore.getRegistrationInfo();
            const noiseKeyPair = await window.require('WAWebUserPrefsInfoStore').waNoiseInfo.get();
            const staticKeyB64 = window.require('WABase64').encodeB64(noiseKeyPair.staticKeyPair.pubKey);
            const identityKeyB64 = window.require('WABase64').encodeB64(registrationInfo.identityKeyPair.pubKey);
            const advSecretKey = await window.require('WAWebUserPrefsMultiDevice').getADVSecretKey();
            const platform = window.require('WAWebCompanionRegClientUtils').DEVICE_PLATFORM;
            const getQR = (ref) =>
              ref + ',' + staticKeyB64 + ',' + identityKeyB64 + ',' + advSecretKey + ',' + platform;

            const onRefChange = (_, ref) => {
              if (ref == null) {
                try {
                  window.require?.('WAWebLoginLaunchSocketUtils')?.refreshLoginQR?.();
                } catch (e) {}
                return;
              }
              window.onQRChangedEvent(getQR(ref));
            };

            const conn = window.require('WAWebConnModel').Conn;
            if (conn.ref) {
              window.onQRChangedEvent(getQR(conn.ref));
            } else {
              try {
                window.require?.('WAWebLoginLaunchSocketUtils')?.refreshLoginQR?.();
              } catch (e) {}
            }
            if (window._wwjsQrRefHandler) {
              try { conn.off('change:ref', window._wwjsQrRefHandler); } catch (e) {}
            }
            window._wwjsQrRefHandler = onRefChange;
            conn.on('change:ref', onRefChange);

            const sock = window.require?.('WAWebSocketModel')?.Socket;
            if (sock && typeof sock.on === 'function') {
              sock.on('change:hasSynced', () => {
                conn.off('change:ref', onRefChange);
              });
            } else {
              if (window._wwjsLoginWatcher) clearInterval(window._wwjsLoginWatcher);
              window._wwjsLoginWatcher = setInterval(() => {
                const s = window.require?.('WAWebSocketModel')?.Socket;
                const isReg = window.require?.('WAWebUserPrefsMultiDevice')?.isRegistered?.();
                if (s || isReg) {
                  clearInterval(window._wwjsLoginWatcher);
                  window._wwjsLoginWatcher = null;
                  try { conn.off('change:ref', onRefChange); } catch (e) {}
                  if (typeof window.onLoginRouteAuthenticated === 'function') {
                    window.onLoginRouteAuthenticated();
                  }
                }
              }, 1000);
            }
          });
        }
      }

      await exposeFunctionIfAbsent(this.pupPage, 'onAuthAppStateChangedEvent', async (state) => {
        if (state == 'UNPAIRED_IDLE' && !(pairWithPhoneNumber && pairWithPhoneNumber.phoneNumber)) {
          await this.pupPage.evaluate(() => {
            try {
              window.require?.('WAWebCmd')?.Cmd?.refreshQR?.();
              window.require?.('WAWebLoginLaunchSocketUtils')?.refreshLoginQR?.();
            } catch (e) {}
          });
        }
      });

      await exposeFunctionIfAbsent(this.pupPage, 'onAppStateHasSyncedEvent', async () => {
        const authEventPayload = await this.authStrategy.getAuthEventPayload();
        this.emit(Events.AUTHENTICATED, authEventPayload);

        const injected = await this.pupPage.evaluate(async () => {
          return typeof window.WWebJS !== 'undefined';
        });

        if (!injected) {
          if (this.options.webVersionCache && this.options.webVersionCache.type === 'local' && this.currentIndexHtml) {
            const { type: webCacheType, ...webCacheOptions } = this.options.webVersionCache;
            const webCache = WebCacheFactory.createWebCache(webCacheType, webCacheOptions);
            await webCache.persist(this.currentIndexHtml, version);
          }

          await this.pupPage.evaluate(LoadUtils);
          await pollEvaluate(() => typeof window.WWebJS !== 'undefined', 30000).catch(() => {
            throw 'ready timeout';
          });

          this.info = new ClientInfo(
            this,
            await this.pupPage.evaluate(() => {
              return {
                ...window.require('WAWebConnModel').Conn.serialize(),
                wid:
                  window.require('WAWebUserPrefsMeUser').getMaybeMePnUser() ||
                  window.require('WAWebUserPrefsMeUser').getMaybeMeLidUser(),
              };
            }),
          );

          this.interface = new InterfaceController(this);
          await this.attachEventListeners();
        }
        this.emit(Events.READY);
        this.authStrategy.afterAuthReady();
      });

      let lastPercent = null;
      await exposeFunctionIfAbsent(this.pupPage, 'onOfflineProgressUpdateEvent', async (percent) => {
        if (lastPercent !== percent) {
          lastPercent = percent;
          this.emit(Events.LOADING_SCREEN, percent, 'WhatsApp');
        }
      });

      await exposeFunctionIfAbsent(this.pupPage, 'onLogoutEvent', async () => {
        this.lastLoggedOut = true;
        await this.pupPage.waitForNavigation({ waitUntil: 'load', timeout: 5000 }).catch((_) => _);
      });

      await this.pupPage.evaluate(() => {
        const Socket = window.require?.('WAWebSocketModel')?.Socket;
        const Cmd = window.require?.('WAWebCmd')?.Cmd;
        if (!Socket || !Cmd) return;

        const listeners = [
          [Socket, 'change:state', (_AppState, state) => { window.onAuthAppStateChangedEvent(state); }],
          [Socket, 'change:hasSynced', () => { window.onAppStateHasSyncedEvent(); }],
          [
            Cmd,
            'offline_progress_update_from_bridge',
            () => {
              window.onOfflineProgressUpdateEvent(
                window.require('WAWebOfflineHandler').OfflineMessageHandler.getOfflineDeliveryProgress(),
              );
            },
          ],
          [Cmd, 'logout', async () => { await window.onLogoutEvent(); }],
          [Cmd, 'logout_from_bridge', async () => { await window.onLogoutEvent(); }],
        ];

        if (window._wwjsListeners) {
          for (const [obj, event, handler] of window._wwjsListeners) {
            try { obj.off(event, handler); } catch (e) {}
          }
        }
        for (const [obj, event, handler] of listeners) {
          obj.on(event, handler);
        }
        window._wwjsListeners = listeners;

        const storeInjected = typeof window.WWebJS !== 'undefined';
        if (Socket.hasSynced === true && !storeInjected) {
          window.onAppStateHasSyncedEvent();
        }
      });
    } catch (err) {
      if (abort.signal.aborted) return;
      const errMsg = String(err && err.message ? err.message : err);
      if (errMsg.includes('Execution context was destroyed') || errMsg.includes('Cannot find context')) {
        console.log('🔄 [WWebJS] Redirección de ruta detectada durante inject(), reintentando en 1.5s...');
        await new Promise((r) => setTimeout(r, 1500));
        if (!abort.signal.aborted) return this.inject();
        return;
      }
      throw err;
    } finally {
      if (this._injectAbort === abort) {
        this._injectAbort = null;
      }
    }
  };
  console.log('🛡️ [WWebJS Patch] Soporte activo para ruta standalone /login/ de WhatsApp Web 2.3000+');
} catch (patchErr) {
  console.warn('⚠️ Aviso cargando monkey-patch de Client.prototype.inject:', patchErr.message);
}

// Importar servicios
const phoneValidator = require('./services/phoneValidator');
const WhatsAppChecker = require('./services/whatsappChecker');
const StatsTracker = require('./services/statsTracker');
// ✅ NUEVO: Profile Manager
const ProfileManager = require('./services/profileManager');

// ✅ NUEVOS SERVICIOS INTEGRADOS
const AITextGenerator = require('./services/aiTextGenerator');
const IntelligentRateLimiter = require('./services/rateLimiter');
const HumanBehaviorSimulator = require('./services/humanBehavior');
const ResponseAnalyzer = require('./services/responseAnalyzer');
const StealthBrowserManager = require('./services/stealthBrowser');
const Scheduler = require('./services/scheduler');
const WarmupManager = require('./services/warmupManager');

function formatPhoneClean(phone) {
  if (!phone) return '';
  let clean = String(phone).replace('@c.us', '').replace('@lid', '').replace(/\D/g, '');
  if (clean.startsWith('549')) {
    if (clean.length === 13) {
      return `+54 9 ${clean.substring(3, 5)} ${clean.substring(5, 9)}-${clean.substring(9)}`;
    }
    return `+54 9 ${clean.substring(3)}`;
  } else if (clean.startsWith('54')) {
    return `+54 ${clean.substring(2)}`;
  }
  return `+${clean}`;
}

class WhatsAppBot {
  constructor() {
    this.client = null;
    this.isReady = false;
    this.isStarted = false; // Flag para saber si Puppeteer ya inició
    this.isInitializing = false; // Guard anti-concurrencia para evitar doble Chromium
    this.isAuthenticated = false; // Guard entre 'authenticated' y 'ready'
    this.initStartedAt = 0; // Timestamp de inicio de initializeWhatsApp
    this.isProcessing = false; // Flag para evitar procesamiento simultáneo
    this.isSendingMessages = false; // Flag para evitar envío simultáneo de mensajes
    this.backendUrl = process.env.BACKEND_URL || 'http://localhost:3001';
    this.interval = parseInt(process.env.BOT_INTERVAL) || 300000; // 5 minutos default
    this.messageDelay = parseInt(process.env.MESSAGE_SEQUENCE_DELAY) || 45000; // 45 segundos default
    this.slackWebhook = process.env.SLACK_WEBHOOK_URL;
    this.whatsappChecker = null;
    this.lastNoLeadsLog = null; // Para controlar logs de "no hay leads"

    // 🔑 MULTI-BOT: Identificador único de esta instancia
    const currentDir = path.basename(__dirname);
    const defaultInstanceId = (currentDir === 'bot' || currentDir === 'bot_1') ? 'bot_1' : currentDir;
    this.instanceId = process.env.BOT_INSTANCE_ID || defaultInstanceId;
    this.lastQr = null; // Almacena el último QR generado
    this.connectedNumber = null; // Se llena cuando WhatsApp conecta
    this.lastMessageTimestamps = new Map(); // ⏱️ Tiempos de envío para detectar auto-replies
    console.log(`🤖 Instancia de bot INICIADA: ${this.instanceId} (Directorio: ${currentDir})`);

    // Sistema para detectar leads atascados
    this.stuckLeads = new Map(); // Almacena leads que se están procesando repetidamente
    this.lastProcessedLead = null; // Último lead procesado
    this.consecutiveAttempts = 0; // Contador de intentos consecutivos

    // Sistema de demo dental
    this.demoSessions = new Map(); // Almacena sesiones activas de demo

    // Sistema de estadísticas
    this.statsTracker = new StatsTracker();

    // ⚙️ CONFIGURACIÓN REMOTA
    this.config = {
      delays: { min: 45, max: 90 },
      humanBehavior: { typingSpeed: 1, readingSpeed: 1 },
      ai: { model: 'gemini-1.5-flash', enabled: true },
      sequences: { maxMessagesPerDay: 200, coolOffPeriod: 15 }
    };

    // ✅ NUEVOS SERVICIOS INTEGRADOS (Inicialización segura)
    this.aiGenerator = {
      generatePersonalizedSequence: async () => [],
      generateBotSalesPitch: async () => null,
      detectAutoReply: async () => false,
      checkHealth: async () => false,
      initialize: async () => { }
    };
    this.rateLimiter = null; // Se inicializa después
    this.behaviorSimulator = new HumanBehaviorSimulator();
    this.responseAnalyzer = new ResponseAnalyzer();
    this.scheduler = new Scheduler(this.config); // Inicializar scheduler
    this.stealthBrowser = null; // Se inicializa antes de puppeteer
    this.warmupManager = new WarmupManager(this);

    // 📡 Conexión Real-time con el Servidor
    this.socket = io(this.backendUrl.replace('/api', ''));
    global.botSocket = this.socket;
    this.setupSocketHandlers();

    // Cargar configuración inicial
    this.fetchRemoteConfig();

    // Secuencia de mensajes con variaciones para evitar spam
    this.messageSequences = [
      // MENSAJES ACTIVOS 

      // Mensaje 1 - Saludo con nombre del negocio
      [
        "Hola, soy Juan Cruz de Nexte Marketing. Estuve viendo su negocio {businessName} y me pareció muy interesante",
        "¡Hola! Soy Juan Cruz, de Nexte Marketing 👋 Estuve revisando {businessName} y quería contactarte",
        "Hola! Te saludo, soy Juan Cruz de Nexte Marketing. Estuve viendo {businessName} y me llamó la atención",
        "¡Buen día! Soy Juan Cruz, de Nexte Marketing 😊 Estuve revisando {businessName} y quería saludarte",
        "Hola! Un placer, soy Juan Cruz de Nexte Marketing. Estuve viendo {businessName} y me pareció interesante proponerte un servicio"
      ],
      // Mensaje 2 - Presentación
      [
        "Desde 2015 hasta hoy hemos ayudado a clínicas de salud, fábricas de acero y tiendas de carteras en cinco países. Creamos anuncios que atraen a la persona indicada, páginas ligeras que cargan rápido y mensajes automáticos que confirman turnos o pedidos mientras dormís. Todo se resume en un tablero claro con el número de nuevas citas y ventas cada semana.",

        "Diez años de práctica nos enseñaron que cada negocio necesita su propia receta. Por eso equipamos a centros estéticos, vendedores de paneles solares y cursos online con publicidad sencilla, webs explicativas y chats que filtran preguntas en segundos. El resultado: más agendas llenas, más carritos cerrados y menos tiempo perdido.",

        "Nuestro recorrido 2015‑2025 pasa por cinco países y muchos rubros: kinesiología, muebles de acero a medida, moda y ONG educativas. Trabajamos con la misma fórmula: atraer, explicar y acompañar al cliente. Te mostramos los avances en gráficos fáciles de leer y afinamos la inversión para no gastar de más.",

        "Arrancamos ayudando a un consultorio. Diez años después apoyamos a laboratorios, talleres metalúrgicos y tiendas de CBD. Combinamos anuncios en buscadores y redes con webs claras y recordatorios por WhatsApp que hacen volver a los clientes cada seis meses.",

        "En 2015 éramos un estudio chico; hoy somos un equipo completo que opera en Argentina, Chile, Paraguay, Estados Unidos y Colombia. Hemos lanzado campañas para clínicas de rehabilitación, venta de mesas industriales y programas de formación online. Cada peso se controla con reportes simples para que veas dónde rinde.",

        "Durante esta década vimos cómo una buena página y un mensaje a tiempo pueden cambiar un negocio. Lo aplicamos tanto a spas estéticos como a fábricas de metal ligero y proyectos de real estate. Nuestro sistema avisa al instante cuántas consultas nuevas llegaron y qué anuncio las trajo.",

        "Trabajamos con marcas de bienestar, jugueterías inclusivas y proveedores de energía solar. Montamos anuncios que salen primeros, textos que responden dudas y robots de chat que reservan turnos sin intervención humana. Así, el dueño se dedica a atender mientras la máquina genera demanda.",

        "Del 2015 al 2025 convertimos aprendizajes en soluciones prácticas. Creamos webs rápidas para tiendas online, campañas directas para instituciones de salud y correos que recuerdan revisiones periódicas. Todo con un lenguaje claro y pasos fáciles de seguir.",

        "Nuestra experiencia abarca desde la sala de espera de un consultorio hasta la línea de montaje de una fábrica. En cada caso ajustamos la publicidad, el sitio web y la atención automática para que más personas pidan turno o realicen una compra. Los resultados quedan anotados en números grandes y fáciles de entender.",

        "Con diez años de trabajo, entendemos tanto las necesidades de un nutricionista como las de un fabricante de acero inoxidable. Unimos publicidad efectiva, páginas sencillas y mensajes automáticos que nutren la relación con el cliente. Así el crecimiento se ve y se siente en el día a día."
      ],
      // Mensaje 3 - Promo Web Express (más claro)
      [
        "🚀 Te ofrecemos un sitio web completo por $150.000: incluye diseño personalizado, dominio .com, hosting por 1 año y adaptado a tu marca. Si no tenés marca, te la diseñamos. Todo en 2 días!",
        "💻 Sitio web completo por $150.000: diseño personalizado, dominio .com, hosting por 1 año y adaptado a tu marca, aparecerá en Google. Si no tenés marca, te la creamos. Listo en 2 días!",
        "⚡ Sitio web completo por $150.000: diseño personalizado, dominio .com, hosting por 1 año y adaptado a tu marca, aparecerá en Google. Si no tenés marca, te la diseñamos. En 2 días!",
        "🎯 Sitio web completo por $150.000: diseño personalizado, dominio .com, hosting por 1 año y adaptado a tu marca, aparecerá en Google. Si no tenés marca, te la creamos. Listo en 2 días!",
        "🌟 Sitio web completo por $150.000: diseño personalizado, dominio .com, hosting por 1 año y adaptado a tu marca, aparecerá en Google. Si no tenés marca, te la diseñamos. En 2 días!"
      ],
      // Mensaje 4 - Plan Web Premium (más claro)
      [
        "💎 Para negocios que quieren destacar: sitio web premium por $500.000 con diseño exclusivo, animaciones avanzadas y optimizado para Google. Incluye branding completo.",
        "🏆 Para negocios que quieren destacar: sitio web premium por $500.000 con diseño exclusivo, animaciones avanzadas y optimizado para Google. Incluye branding completo.",
        "⭐ Para negocios que quieren destacar: sitio web premium por $500.000 con diseño exclusivo, animaciones avanzadas y optimizado para Google. Incluye branding completo.",
        "✨ Para negocios que quieren destacar: sitio web premium por $500.000 con diseño exclusivo, animaciones avanzadas y optimizado para Google. Incluye branding completo.",
        "💎 Para negocios que quieren destacar: sitio web premium por $500.000 con diseño exclusivo, animaciones avanzadas y optimizado para Google. Incluye branding completo."
      ],
      // Mensaje 5 - Servicios (más claro)
      [
        `También hacemos: publicidad en Google para que te encuentren, manejo de redes sociales, bots de WhatsApp automáticos y todo lo que necesites para digitalizar tu negocio. **Preparamos un Pack 360° exclusivo para odontólogos**: página web, dominio .com o .ar, Google Ads para aparecer primero, chatbot dental, recordatorios automáticos y más. Es una plataforma hecha a medida, cómoda, flexible y con acompañamiento personalizado para optimizar resultados (CRO). Convierte consultas en pacientes y mide cada peso invertido. Si preferís, también podemos hacerte una cotización gratuita y personalizada según lo que necesites.`,
        `Tenemos **un Pack 360° pensado para odontólogos** que incluye todo: página web, dominio .com o .com.ar, Google Ads para aparecer primero, chatbot dental, recordatorios automáticos y más. Es una plataforma hecha a medida, cómoda, flexible y con acompañamiento personalizado para que optimices cada peso invertido (CRO). Si preferís, también podemos hacerte una cotización gratuita y personalizada según lo que necesites.`,
        `Ofrecemos **un pack integral 360° para odontólogos**: web, dominio .com o .com.ar, Google Ads para aparecer primero, chatbot dental, recordatorios automáticos y mucho más. Todo hecho a medida, cómodo, flexible y con acompañamiento personalizado para mejorar tus resultados (CRO). Si tu clínica necesita algo diferente, te hacemos una cotización gratuita y a medida para digitalizar tu negocio.`,
        `Además ofrecemos: publicidad en Google para que te encuentren, manejo de redes sociales, bots de WhatsApp automáticos y todo lo que necesites para digitalizar tu negocio. **Nuestro Pack 360° para odontólogos** incluye web, dominio .com o .ar, Google Ads para aparecer primero, chatbot dental, recordatorios automáticos y más. Es una plataforma hecha a medida, cómoda, flexible y con acompañamiento personalizado (CRO). Si querés, te cotizamos gratis lo que necesites.`,
        `También brindamos: publicidad en Google para que te encuentren, manejo de redes sociales, bots de WhatsApp automáticos y todo lo que necesites para digitalizar tu negocio. **El Pack 360° para odontólogos** incluye web, dominio .com o .ar, Google Ads para aparecer primero, chatbot dental, recordatorios automáticos y más. Todo hecho a medida, cómodo, flexible y con acompañamiento personalizado (CRO). Si preferís, te hacemos una cotización gratuita y a medida.`,
        `Además trabajamos en: publicidad en Google para que te encuentren, manejo de redes sociales, bots de WhatsApp automáticos y todo lo que necesites para digitalizar tu negocio. **Nuestro Pack 360° exclusivo para odontólogos** incluye web, dominio .com o .ar, Google Ads para aparecer primero, chatbot dental, recordatorios automáticos y más. Es una plataforma hecha a medida, cómoda, flexible y con acompañamiento personalizado (CRO). Si querés, te cotizamos gratis lo que necesites.`,
        `También ofrecemos: publicidad en Google para que te encuentren, manejo de redes sociales, bots de WhatsApp automáticos y todo lo que necesites para digitalizar tu negocio. **El Pack 360° para odontólogos** incluye web, dominio .com o .ar, Google Ads para aparecer primero, chatbot dental, recordatorios automáticos y más. Todo hecho a medida, cómodo, flexible y con acompañamiento personalizado (CRO). Si preferís, te hacemos una cotización gratuita y a medida.`
      ],
      // Mensaje 6 - Servicios específicos (más humano)
      [
        "Te cuento que podemos hacer publicidad para que aparezcas en Google, manejo de redes sociales, bots de WhatsApp que te respondan todo automáticamente y la promo de 150.000 por un sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te hacemos el branding también.",
        "Mirá, podemos hacer publicidad para que te encuentren en Google, manejo de redes sociales, bots de WhatsApp que contesten automáticamente y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te diseñamos todo.",
        "Te comento que hacemos publicidad para Google, manejo de redes sociales, bots de WhatsApp automáticos y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te hacemos el branding.",
        "Podemos hacer publicidad para que aparezcas en Google, manejo de redes sociales, bots de WhatsApp que contesten solos y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te diseñamos todo.",
        "Te cuento que hacemos publicidad para Google, manejo de redes sociales, bots de WhatsApp automáticos y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te hacemos el branding también.",
        "Mirá, podemos hacer publicidad para que te encuentren en Google, manejo de redes sociales, bots de WhatsApp que te respondan todo automáticamente y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te diseñamos todo.",
        "Te comento que hacemos publicidad para que aparezcas en Google, manejo de redes sociales, bots de WhatsApp automáticos y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te hacemos el branding.",
        "Podemos hacer publicidad para Google, manejo de redes sociales, bots de WhatsApp que contesten solos y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te diseñamos todo.",
        "Te cuento que hacemos publicidad para que te encuentren en Google, manejo de redes sociales, bots de WhatsApp que te respondan todo automáticamente y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te hacemos el branding también.",
        "Mirá, podemos hacer publicidad para que aparezcas en Google, manejo de redes sociales, bots de WhatsApp automáticos y la promo de 150.000 por sitio web completo adaptado a tu marca con las últimas tecnologías. Si no tenés marca, te diseñamos todo."
      ],
      // Mensaje 7 - CTA
      [
        "Visitá https://nextemarketing.com para ver ejemplos.",
        "Visitá https://nextemarketing.com para ver ejemplos.",
        "Visitá https://nextemarketing.com para ver ejemplos.",
        "Visitá https://nextemarketing.com para ver ejemplos.",
        "Visitá https://nextemarketing.com para ver ejemplos."
      ],

      // Mensaje 8 - Cierre
      [
        "Cualquier consulta, estoy disponible",
        "Cualquier pregunta, estoy disponible",
        "Cualquier duda, estoy disponible",
        "Cualquier consulta, estoy disponible",
        "Cualquier pregunta, estoy disponible"
      ]

    ];





    this.init();
  }

  /**
   * 📝 LOG CENTRALIZADO (Terminal + Dashboard + BD)
   */
  log(message, level = 'info', details = null, leadId = null) {
    const timestamp = new Date().toISOString();
    const prefix = level === 'info' ? 'ℹ️' : (level === 'warn' ? '⚠️' : '❌');

    // Log local
    originalConsoleLog(`[${this.instanceId}] ${prefix} ${message}`);

    // Emitir al dashboard en tiempo real
    if (this.socket && this.socket.connected) {
      this.socket.emit('bot_log', {
        instanceId: this.instanceId,
        level,
        message,
        timestamp
      });
    }

    // Persistir en backend con instanceId
    axios.post(`${this.backendUrl}/logs`, {
      instanceId: this.instanceId,
      level,
      component: 'bot',
      message,
      details,
      leadId
    }).catch(() => {});
  }

  /**
   * ⚙️ Obtener configuración desde el CRM
   */
  async fetchRemoteConfig() {
    try {
      this.log('Consultando configuración centralizada...');
      const res = await axios.get(`${this.backendUrl}/bot/config`);
      if (res.data.success && res.data.config) {
        this.config = { ...this.config, ...res.data.config };
        this.scheduler.updateConfig(this.config); // Actualizar scheduler
        this.log('Configuración remota aplicada correctamente.');

        // Aplicar a los servicios que la necesiten
        if (this.rateLimiter) {
          this.rateLimiter.maxDailyLeads = this.config.sequences?.maxMessagesPerDay || 200;
        }
      }
    } catch (e) {
      this.log(`No se pudo cargar configuración remota: ${e.message}`, 'warn');
    }
  }

  setupSocketHandlers() {
    this.socket.on('connect', () => {
      this.log('Conectado al servidor central (Socket.io)');
      this.socket.emit('identify', { type: 'bot', instanceId: this.instanceId });
    });

    this.socket.on('bot_config_updated', (newConfig) => {
      this.config = { ...this.config, ...newConfig };
      this.scheduler.updateConfig(this.config); // Actualizar scheduler real-time
      this.log('🔄 Configuración actualizada en tiempo real desde el CRM');
    });

    this.socket.on('bot_command', async (data) => {
      const { command, payload } = data;
      this.log(`📥 [${this.instanceId}] Comando recibido: ${command}`);

      if (command === 'start_bot' || command === 'generate_qr') {
        this.log(`🚀 [${this.instanceId}] Solicitud para generar QR / conectar sesión (${command})...`);
        
        if (this.isReady && this.connectedNumber) {
          this.log(`✅ [${this.instanceId}] Ya conectado como +${this.connectedNumber}`);
          this.socket.emit('bot_ready', { instanceId: this.instanceId, wid: this.connectedNumber });
          return;
        }

        if (this.isAuthenticated) {
          this.log(`🔐 [${this.instanceId}] Ya autenticado (cargando chats de WhatsApp), ignorando comando duplicado ${command}...`);
          this.socket.emit('bot_authenticated', { instanceId: this.instanceId });
          return;
        }

        if (this.lastQr) {
          this.log(`📱 [${this.instanceId}] Re-emitiendo QR disponible sin reiniciar Chromium...`);
          this.socket.emit('bot_qr', { instanceId: this.instanceId, qr: this.lastQr });
          axios.post(`${this.backendUrl}/bot/qr`, { instanceId: this.instanceId, qr: this.lastQr }).catch(() => {});
          return;
        }

        // Guard anti-concurrencia: si Chromium ya está levantando (menos de 90s), NO destruirlo ni lanzar otro
        if (this.isInitializing && (Date.now() - (this.initStartedAt || 0) < 90000)) {
          this.log(`⏳ [${this.instanceId}] Chromium ya está iniciando (hace ${Math.round((Date.now() - this.initStartedAt) / 1000)}s). Ignorando ${command} duplicado.`);
          return;
        }

        // Si el cliente ya existe pero quedó colgado (>90s sin QR ni auth), destruir y matar zombies antes de recrear
        if (this.client) {
          this.log(`🔄 [${this.instanceId}] Limpiando cliente Puppeteer previo antes de iniciar...`);
          try { await this.client.destroy(); } catch (e) {}
          this.client = null;
          this.isStarted = false;
          this.isInitializing = false;
        }

        await this.initializeWhatsApp();
      } else if (command === 'stop_bot') {
        this.log('🛑 Deteniendo bot por comando remoto...', 'warn');
        if (this.client) {
          try { await this.client.destroy(); } catch (e) {}
        }
        process.exit(0);
      } else if (command === 'send_whatsapp_message') {
        await this.handleManualReply(payload);
      }
    });

    this.socket.on('templates_updated', (data) => {
      this.log(`🔄 Plantillas actualizadas desde el CRM: ${data.category}`);
      if (this.aiGenerator && this.aiGenerator.templateGenerator) {
        this.aiGenerator.templateGenerator.fetchTemplates();
      }
    });

    this.socket.on('disconnect', () => {
      this.log('🔌 Desconectado del servidor central', 'warn');
    });
  }

  async handleManualReply(payload) {
    const { phone, message } = payload;
    if (!phone || !message) return;
    try {
      if (!this.client || !this.isReady) {
        console.warn('⚠️ No se puede enviar mensaje manual: WhatsApp no está conectado.');
        return;
      }
      const cleanDigits = phone.replace(/\D/g, '');
      const formattedDigits = typeof formatForWhatsApp === 'function' ? formatForWhatsApp(cleanDigits) : `${cleanDigits}@c.us`;
      const whatsappId = phone.includes('@')
        ? phone
        : (formattedDigits.includes('@') ? formattedDigits : `${formattedDigits}@c.us`);

      console.log(`📤 Enviando respuesta manual desde CRM a ${whatsappId}...`);

      // Si el bot estaba en medio de una secuencia en frío a este lead, abortarla porque intervino el humano
      if (this.currentlyProcessingLead && this.currentlyProcessingLead.phone.replace(/\D/g, '').endsWith(cleanDigits.slice(-8))) {
        this.abortCurrentSequence = true;
        this.currentlyProcessingLead.stopSending = true;
      }

      const sentMsg = await this.client.sendMessage(whatsappId, message);
      console.log('✅ Mensaje manual enviado por WhatsApp.');

      // Nota: el evento message_create también persiste los mensajes fromMe, pero aseguramos registro con whatsappMessageId para deduplicar
      const sentMsgId = sentMsg?.id?._serialized || `manual_${Date.now()}`;
      try {
        await axios.post(`${this.backendUrl}/messages`, {
          phone: cleanDigits,
          content: message,
          fromMe: true,
          status: 'sent',
          sentAt: new Date(),
          whatsappMessageId: sentMsgId,
          instanceId: this.instanceId,
          sentFromNumber: this.connectedNumber,
          type: 'manual_crm'
        });
      } catch (dbError) {
        console.error('⚠️ Error guardando mensaje manual en DB:', dbError.message);
      }
    } catch (error) {
      console.error('❌ Error enviando respuesta manual:', error.message);
    }
  }

  async init() {
    if (process.env.AUTO_START === 'true') {
      this.log('🚀 AUTO_START detectado. Iniciando automáticamente...');
      await this.initializeWhatsApp();
    } else {
      this.log(`Bot en espera de comando 'start_bot' desde el CRM...`);
      // Ya no llamamos a initializeWhatsApp aquí automáticamente
    }
  }

  async initializeWhatsApp() {
    if (this.isInitializing && (Date.now() - (this.initStartedAt || 0) < 90000)) {
      console.log(`⏳ [${this.instanceId}] initializeWhatsApp() ya en ejecución, evitando segundo proceso Chromium.`);
      return;
    }
    this.isInitializing = true;
    this.initStartedAt = Date.now();
    this.isAuthenticated = false;
    this.isStarted = true;
    console.log('🤖 Iniciando WhatsApp Bot...');

    // Crear cliente de WhatsApp
    console.log('📦 Configurando cliente WhatsApp...');

    const sessionsDir = path.join(__dirname, 'sessions');

    if (!fs.existsSync(sessionsDir)) {
      fs.mkdirSync(sessionsDir, { recursive: true });
      console.log(`📁 Carpeta de sesiones creada en ${sessionsDir}`);
    }

    // ✅ CONFIGURACIÓN PUPPETEER ESTABILIZADA
    // Se han eliminado flags experimentales que causaban crashes
    const stealthPuppeteerConfig = {
      headless: process.env.HEADLESS === 'false' ? false : true,
      executablePath: process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
      bypassCSP: true, // 🛡️ FIX CRÍTICO: Evita "Execution context was destroyed"
      ignoreHTTPSErrors: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--no-zygote',
        '--disable-gpu',
        '--disable-extensions',
        '--disable-web-security'
      ],
      defaultViewport: null,
      timeout: 60000
    };

    // 🌐 SOPORTE PARA PROXY (Anti-Ban VPS)
    if (process.env.PROXY_SERVER) {
      stealthPuppeteerConfig.args.push(`--proxy-server=${process.env.PROXY_SERVER}`);
      console.log(`🛡️ Usando Proxy: ${process.env.PROXY_SERVER}`);
    }

    // 🧹 LIMPIEZA AUTOMÁTICA DE ZOMBIES Y BLOQUEOS (Profile Auto-Cleanup)
    try {
      if (ProfileManager) {
        if (typeof ProfileManager.killZombieChrome === 'function') {
          ProfileManager.killZombieChrome(this.instanceId);
        }
        if (typeof ProfileManager.cleanProfileLocks === 'function') {
          ProfileManager.cleanProfileLocks(sessionsDir, this.instanceId);
        }
      }
    } catch (e) {
      console.warn('⚠️ Error cleaning profile locks:', e.message);
    }

    this.client = new Client({
      authStrategy: new LocalAuth({
        clientId: this.instanceId,
        dataPath: sessionsDir
      }),
      authTimeoutMs: 300000, // ⏳ 5 minutos (VPS Lenta)
      webVersionCache: { type: 'none' },
      puppeteer: {
        ...stealthPuppeteerConfig,
        args: [
          ...stealthPuppeteerConfig.args
        ]
      }
    });
    console.log('✅ Cliente configurado con Stealth Mode (single LocalAuth user-data-dir).');

    // Eventos del cliente
    this.client.on('qr', (qr) => {
      if (this.isReady || this.isAuthenticated) {
        console.log(`⚠️ [${this.instanceId}] QR ignorado porque la sesión ya está autenticada/lista.`);
        return;
      }
      this.isInitializing = false;
      console.log(`📱 [${this.instanceId}] Nuevo código QR generado y enviado al dashboard.`);

      // Guardar último QR recibido
      this.lastQr = qr;

      // Enviar QR al servidor central (para VPS Dashboard)
      this.socket.emit('bot_qr', { instanceId: this.instanceId, qr });

      axios.post(`${this.backendUrl}/bot/qr`, {
        instanceId: this.instanceId,
        qr: qr
      }).catch(err => console.error('Error enviando QR al servidor:', err.message));
    });

    this.client.on('loading_screen', (percent, message) => {
      this.isInitializing = false;
      console.log(`⏳ [${this.instanceId}] Cargando WhatsApp: ${percent}% - ${message}`);
    });

    this.client.on('state_changed', (state) => {
      console.log(`📶 [${this.instanceId}] Estado de WhatsApp: ${state}`);
    });

    this.client.on('authenticated', () => {
      console.log(`🔐 [${this.instanceId}] ¡QR escaneado y WhatsApp autenticado! Cargando sesión...`);
      this.isInitializing = false;
      this.isAuthenticated = true;
      this.lastQr = null;
      this.socket.emit('bot_authenticated', { instanceId: this.instanceId });
    });

    this.client.on('ready', async () => {
      console.log(`✅ [${this.instanceId}] WhatsApp Bot listo!`);
      this.isInitializing = false;
      this.isAuthenticated = true;
      this.isReady = true;
      this.lastQr = null;

      // 🛡️ GUARD: Prevenir inicializaciones duplicadas por re-auth
      if (this._leadProcessingStarted) {
        console.log(`⚠️ [${this.instanceId}] ready event duplicado IGNORADO - procesamiento ya iniciado`);
        this.isReady = true;
        return;
      }

      // 🔑 MULTI-BOT: Capturar número conectado
      try {
        const info = await this.client.info;
        this.connectedNumber = info.wid.user;
        console.log(`📱 Número conectado: +${this.connectedNumber} (Instancia: ${this.instanceId})`);
      } catch (e) {
        console.log(`⚠️ No se pudo obtener número conectado: ${e.message}`);
      }

      // 🛡️ VERIFICACIÓN DE IDENTIDAD
      const savedWidPath = path.join(__dirname, '.bot_identity');
      if (fs.existsSync(savedWidPath)) {
        const savedWid = fs.readFileSync(savedWidPath, 'utf8');
        if (savedWid !== this.connectedNumber) {
          console.warn('⚠️ ¡ALERTA DE SEGURIDAD! El número de esta instancia ha cambiado.');
          console.warn(`Anterior: ${savedWid} -> Actual: ${this.connectedNumber}`);
          // Aquí podrías cerrar sesión si quieres ser estricto
        }
      } else {
        fs.writeFileSync(savedWidPath, this.connectedNumber);
      }

      // Notificar al servidor real-time
      this.socket.emit('bot_ready', { instanceId: this.instanceId, wid: this.connectedNumber });

      // 🔄 Sincronizar mensajes perdidos mientras el bot estuvo apagado
      await this.syncOfflineMessages();

      // Inicializar servicios
      this.whatsappChecker = new WhatsAppChecker(this.client, this.messageSequences);

      // ✅ INICIALIZAR NUEVOS SERVICIOS
      console.log('🤖 Inicializando AI Text Generator...');
      this.aiGenerator = new AITextGenerator();

      console.log('⏱️ Inicializando Rate Limiter...');
      this.rateLimiter = new IntelligentRateLimiter(this.instanceId);

      console.log('👤 Human Behavior Simulator: ACTIVO');
      console.log('📊 Response Analyzer: ACTIVO');
      console.log('🔒 Stealth Browser: ACTIVO');

      // Verificar API key de OpenAI / Gemini
      const hasAiKey = process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY;
      if (!hasAiKey) {
        console.error('❌ OPENAI_API_KEY o GEMINI_API_KEY no configurada en .env');
        console.error('⚠️ Los mensajes usarán fallback inteligente');
      } else {
        const provider = process.env.OPENAI_API_KEY ? 'OpenAI ChatGPT (gpt-4o-mini)' : 'Gemini AI';
        console.log(`✅ ${provider} configurada correctamente`);
      }

      // Mostrar información inicial de la cola
      await this.checkServices();

      // 🔔 NOTIFICAR AL ADMIN QUE EL BOT ESTÁ OPERATIVO CON MENÚ DE COMANDOS
      const adminTarget = '5491126642674@c.us';
      const welcomeMsg = `✅ *¡BOT OPERATIVO Y LISTO!* 🚀\n\n📱 *Instancia:* ${this.instanceId}\n📞 *Número Conectado:* ${formatPhoneClean(this.connectedNumber)}\n⏰ *Hora:* ${new Date().toLocaleTimeString('es-AR')}\n\n🤖 *COMANDOS DISPONIBLES EN ESTE CHAT:*\n• Escribí *#test* o *!test* o *prueba* en este chat para enviarte una secuencia de prueba de 4 mensajes generados con ChatGPT (simulando un negocio scrapeado de Google Maps).\n• Escribí *#estado* o *!estado* para consultar el estado de la cola de leads.`;

      try {
        await this.client.sendMessage(adminTarget, welcomeMsg);
        console.log(`📲 [READY] Notificación de Bot Operativo enviada exitosamente a ${adminTarget}`);
      } catch (adminErr) {
        console.warn(`⚠️ No se pudo enviar notificación al admin ${adminTarget}:`, adminErr.message);
      }

      console.log(`\n🚀 === BOT INICIADO CON SERVICIOS INTEGRADOS ===`);
      console.log(`📊 Verificando estado de la cola...`);
      console.log(`🤖 AI Text Generator: ${hasAiKey ? 'ACTIVO (' + (process.env.OPENAI_API_KEY ? 'ChatGPT' : 'Gemini') + ')' : 'FALLBACK'}`);
      console.log(`🛡️ Modo Respuestas Automáticas: ${process.env.AUTO_REPLY_ENABLED === 'true' ? 'ACTIVADO' : 'DESACTIVADO (MODO SOLO ENVÍO - Respuestas 100% Humanas en CRM)'}`);

      // ✅ KEEP-ALIVE: Evitar desconexión por inactividad
      if (this._keepAliveInterval) clearInterval(this._keepAliveInterval);
      this._keepAliveInterval = setInterval(async () => {
        if (this.isReady) {
          await this.emitMetrics();
        }
      }, 5 * 60 * 1000);

      // 🛡️ Solo iniciar procesamiento UNA VEZ
      this._leadProcessingStarted = true;
      this.startLeadProcessing();

      // Iniciar manager de calentamiento
      if (this.warmupManager) {
        this.warmupManager.start().catch(err => console.error('Error starting warmupManager:', err));
      }

      // 🏷️ Sincronizar etiquetas de WhatsApp con el backend (15s tras iniciar y cada 15 min)
      setTimeout(() => {
        this.syncTagsWithBackend().catch(err => console.error('Error en syncTagsWithBackend inicial:', err));
      }, 15000);

      if (this._tagSyncCron) this._tagSyncCron.stop();
      this._tagSyncCron = cron.schedule('*/15 * * * *', () => {
        if (this.isReady) {
          this.syncTagsWithBackend().catch(err => console.error('Error en cron syncTagsWithBackend:', err));
        }
      });

      // Emitir métricas iniciales
      this.emitMetrics().catch(err => console.error('Error emitting initial metrics:', err));
    });

    this.client.on('auth_failure', (msg) => {
      console.error('❌ Error de autenticación:', msg);
      this.isInitializing = false;
      this.isAuthenticated = false;
      this.isReady = false;
      this.lastQr = null;
    });

    this.client.on('change_state', (state) => {
      console.log(`🔄 [${this.instanceId}] Cambio de estado WhatsApp Web: ${state}`);
      if (['CONFLICT', 'UNPAIRED', 'UNPAIRED_IDLE', 'TIMEOUT'].includes(state)) {
        this.log(`⚠️ Estado WhatsApp degradado: ${state}`, 'warn');
      }
    });

    this.client.on('disconnected', async (reason) => {
      console.log('🔌 WhatsApp desconectado:', reason);
      this.isReady = false;
      this.isAuthenticated = false;
      this.isInitializing = false;
      this.lastQr = null;
      this.connectedNumber = null;

      if (this.socket && this.socket.connected) {
        this.socket.emit('bot_disconnected', this.instanceId);
        this.socket.emit('bot_disconnection', { instanceId: this.instanceId, reason });
      }

      if (reason === 'LOGOUT') {
        console.log('🛑 LOGOUT detectado. Cerrando navegador y limpiando sesión invalidada para permitir nuevo QR limpio.');
        try {
          if (this.client) await this.client.destroy();
        } catch (e) {}
        this.client = null;
        this.isStarted = false;
        try {
          if (ProfileManager && typeof ProfileManager.killZombieChrome === 'function') {
            ProfileManager.killZombieChrome(this.instanceId);
          }
          const sessionFolder = path.join(sessionsDir, `session-${this.instanceId}`);
          if (fs.existsSync(sessionFolder)) {
            fs.rmSync(sessionFolder, { recursive: true, force: true });
            console.log(`🧹 Carpeta de sesión invalidada eliminada: ${sessionFolder}`);
          }
        } catch (cleanErr) {
          console.warn('⚠️ Aviso limpiando sesión tras LOGOUT:', cleanErr.message);
        }
      }
    });

    // Manejar mensajes entrantes (registrados ANTES de initialize para no perder eventos iniciales)
    this.client.on('message', async (message) => {
      // Notificar al dashboard en tiempo real
      this.socket.emit('new_whatsapp_message', {
        instanceId: this.instanceId,
        from: message.from,
        to: message.to,
        body: message.body,
        timestamp: message.timestamp * 1000
      });

      // 1. Filtrar si es un mensaje de calentamiento (warm-up)
      if (this.warmupManager) {
        const isWarmup = await this.warmupManager.handleIncomingMessage(message);
        if (isWarmup) return; // Detener flujo para no procesarlo como lead real!
      }

      await this.saveMessageToBackend(message);
      await this.handleIncomingMessage(message);
    });

    // Eventos de tracking de mensajes
    this.client.on('message_ack', async (message, ack) => {
      console.log(`📱 ACK recibido para mensaje: ${ack}`);
      // Aquí podrías actualizar el estado del mensaje en el JSON
      // ack: 1 = enviado, 2 = entregado, 3 = leído
    });

    this.client.on('message_create', async (message) => {
      // Solo notificar si es un mensaje enviado por MÍ (desde el bot o el celular)
      if (message.fromMe) {
        this.socket.emit('new_whatsapp_message', {
          instanceId: this.instanceId,
          from: 'me',
          to: message.to,
          body: message.body,
          timestamp: message.timestamp * 1000
        });

        // Persistir también los mensajes enviados (incluyendo manuales desde el celular)
        await this.saveMessageToBackend(message);
      }
    });

    // Iniciar realmente el cliente (única llamada después de registrar todos los listeners)
    console.log(`🚀 [${this.instanceId}] Fin de configuración de eventos. Llamando a initialize()...`);
    try {
      await this.initialize();
    } catch (err) {
      console.error('❌ Error fatal en init():', err);
    }
  }

  /**
   * 🔄 Sincronizar mensajes recibidos mientras el bot estaba offline
   */
  async syncOfflineMessages() {
    console.log('🔄 Sincronizando mensajes recientes...');
    try {
      const chats = await this.client.getChats();
      let totalSynced = 0;

      // Solo revisar los 20 chats más recientes para no saturar
      const recentChats = chats.slice(0, 20);

      for (const chat of recentChats) {
        // Ignorar grupos si los hay
        if (chat.isGroup) continue;

        // Buscar mensajes de las últimas 24 horas
        const messages = await chat.fetchMessages({ limit: 10 });

        for (const msg of messages) {
          // Ignorar estados o mensajes de sistema si aplica
          if (msg.type === 'chat' || msg.type === 'image' || msg.type === 'video') {
            try {
              const phone = msg.fromMe ? msg.to.split('@')[0] : msg.from.split('@')[0];

              // Solo sincronizar si es un número válido (no system messages)
              if (!phone || phone.length < 5) continue;

              // Enviar al backend con dirección real (fromMe y status correctos)
              await axios.post(`${this.backendUrl}/messages`, {
                leadId: "000000000000000000000000",
                leadName: chat.name || phone,
                phone: phone,
                messageNumber: 0,
                content: msg.body || `[Mensaje tipo: ${msg.type}]`,
                fromMe: Boolean(msg.fromMe),
                type: msg.fromMe ? 'manual_outbound' : 'respuesta_cliente',
                status: msg.fromMe ? 'sent' : 'received',
                sentAt: new Date(msg.timestamp * 1000),
                whatsappMessageId: msg.id._serialized,
                instanceId: this.instanceId,
                sentFromNumber: this.connectedNumber,
                onlyExistingLead: true,
                metadata: {
                  synced: true,
                  fromMe: Boolean(msg.fromMe)
                }
              }).then(res => {
                if (res.data.success && !res.data.isDuplicate) totalSynced++;
              }).catch(() => {});

            } catch (err) {
              // Ignorar errores individuales
            }
          }
        }
      }
      console.log(`✅ Sincronización completada. ${totalSynced} mensajes nuevos recuperados.`);
    } catch (error) {
      console.warn('⚠️ Error durante la sincronización:', error.message);
    }
  }

  /**
   * Verificar servicios antes de iniciar
   */
  async checkServices() {
    console.log('🩺 Verificando salud de servicios (Gemini API)...');
    try {
      const isHealthy = await this.aiGenerator.checkHealth();
      if (!isHealthy) {
        // Gemini no responde, pero tenemos plantillas inteligentes
        console.log('⚠️ Gemini API no disponible - usando plantillas inteligentes');
        console.log('🎯 SmartTemplateGenerator: ACTIVO (sin costos de API)');
        return true; // Continuar con plantillas
      }
      console.log('✅ Gemini API funcionando correctamente.');
      return true;
    } catch (error) {
      // No abortar - tenemos fallback de plantillas
      console.log('⚠️ Gemini API con errores: ' + error.message);
      console.log('🎯 Usando SmartTemplateGenerator como fallback (sin costos de API)');
      return true; // Continuar con plantillas
    }
  }

  /**
   * Iniciar el bot
   */
  async initialize() {
    console.log('🚀 Inicializando cliente WhatsApp...');
    try {
      await this.client.initialize();
      console.log('✅ initialize() resuelto');
    } catch (error) {
      this.isInitializing = false;
      this.isStarted = false;
      console.error('❌ Error inicializando WhatsApp:', error);
    }
  }

  startLeadProcessing() {
    console.log('[SMART LOOP] 🚀 Iniciando ciclo de procesamiento inteligente...');

    // Función de ciclo inteligente (reemplaza a scheduleNextProcessing)
    const smartLoop = async () => {
      // 1. Evitar superposición
      if (this.isProcessing) {
        console.log('[SMART LOOP] ⏳ Ya existe proceso activo. Reintentando en 30s...');
        this.processingTimer = setTimeout(smartLoop, 30000);
        return;
      }

      // 2. Verificar Rate Limit ANTES de procesar
      // Esto nos permite dormir el tiempo EXACTO si estamos limitados
      try {
        const rateStatus = await this.rateLimiter.canSendNow();

        if (!rateStatus.allowed) {
          const now = Date.now();
          let waitTime = 3600000; // Default 1 hora (para daily limit o fallo)
          let reason = rateStatus.reason || 'unknown';

          if (rateStatus.nextAvailable) {
            const targetTime = new Date(rateStatus.nextAvailable).getTime();
            waitTime = Math.max(0, targetTime - now);
            // Agregar jitter humano (10-30 seg) para no ser robótico al despertar
            waitTime += (Math.random() * 20000) + 10000;
            reason = 'outside_business_hours';
          } else if (rateStatus.reason === 'daily_limit_reached') {
            // Si alcanzamos límite diario, checkear cada 1 hora por si resetean manual
            waitTime = 60 * 60 * 1000;
          }

          // Log detallado
          const waitMin = (waitTime / 60000).toFixed(1);
          console.log(`[SMART LOOP] ⏸️ Rate Limit (${reason}). Durmiendo ${waitMin} min hasta próxima ventana.`);

          this.processingTimer = setTimeout(smartLoop, waitTime);
          return;
        }

        // 3. Ejecutar procesamiento (Rate Limit OK)
        const cycleResult = await this.processNextLead();

        // 4. Calcular próximo ciclo (Smart Delay con pausas humanas o polling corto si no había leads)
        let nextDelay;
        if (cycleResult && cycleResult.processed && this.rateLimiter && typeof this.rateLimiter.getSmartDelay === 'function') {
          nextDelay = this.rateLimiter.getSmartDelay();
        } else {
          // Si la cola estaba vacía o se saltó el lead, chequear más rápido (60s a 105s)
          nextDelay = Math.floor(60000 + Math.random() * 45000);
        }

        console.log(`[SMART LOOP] ✅ Ciclo finalizado. Próximo chequeo en ${(nextDelay / 60000).toFixed(1)} min`);
        this.processingTimer = setTimeout(smartLoop, nextDelay);
        return;

      } catch (e) {
        console.error('[SMART LOOP] ❌ Error crítico en ciclo:', e);

        // 🔥 Si la sesión murió, intentar reiniciar WhatsApp automáticamente
        if (e.message && e.message.includes('SESSION_DEAD')) {
          console.error('[SMART LOOP] 🔄 Sesión muerta detectada. Intentando reiniciar WhatsApp...');
          try {
            await this.client.destroy();
            console.log('[SMART LOOP] 🔧 Cliente destruido. Reinicializando en 30 segundos...');
            await new Promise(r => setTimeout(r, 30000));
            await this.client.initialize();
            console.log('[SMART LOOP] ✅ Cliente reinicializado. Esperando ready...');
          } catch (restartErr) {
            console.error('[SMART LOOP] ❌ Error reiniciando:', restartErr.message);
            console.error('[SMART LOOP] ⏸️ El bot necesita reinicio manual (pm2 restart)');
          }
        }
      }

      const fallbackDelay = Math.floor(90000 + Math.random() * 60000);
      console.log(`[SMART LOOP] ✅ Ciclo recuperado. Próximo chequeo en ${(fallbackDelay / 60000).toFixed(1)} min`);
      this.processingTimer = setTimeout(smartLoop, fallbackDelay);
    };

    // Iniciar primer ciclo
    this.isReady = true;
    // Pequeño delay inicial aleatorio (2-10s) para desincronizar bots al inicio
    setTimeout(smartLoop, Math.random() * 8000 + 2000);
  }

  async processNextLead() {
    // 0. VERIFICAR SCHEDULER (Horarios y Pausas)
    const scheduleCheck = this.scheduler.shouldRun();
    if (!scheduleCheck.shouldRun) {
      console.log(`⏸️ Scheduler: Pausado (${scheduleCheck.reason}) - Saltando ciclo.`);
      return;
    }

    // Evitar procesamiento simultáneo
    if (this.isProcessing) {
      console.log('⏳ Ya hay un lead siendo procesado, saltando...');
      return;
    }

    if (!this.isReady) {
      this.log('⚠️ WhatsApp no está listo, saltando procesamiento', 'warn');
      return;
    }

    // ✅ VERIFICAR RATE LIMITING
    const canSend = await this.rateLimiter.canSendNow();
    if (!canSend.allowed) {
      console.log(`⏸️ Rate limit alcanzado: ${canSend.reason}`);
      console.log(`⏰ Próximo envío disponible: ${canSend.nextAvailable || 'pronto'}`);
      console.log(`📊 Stats hoy: ${canSend.todayStats?.leads || 0} leads, ${canSend.todayStats?.messages || 0} mensajes`);
      return;
    }

    this.isProcessing = true; // Marcar como procesando

    try {
      // Obtener siguiente lead del backend con LOCKING 🔒
      const response = await axios.get(`${this.backendUrl}/next`, {
        params: { instanceId: this.instanceId } // 🔑 Solicitar lead asignado a MÍ
      });

      if (response.data.success && response.data.lead) {
        const lead = response.data.lead;
        const queueInfo = response.data.queue || { pending: 0, total: 0 };

        // Detectar si el mismo lead se está procesando repetidamente
        if (this.lastProcessedLead && this.lastProcessedLead.phone === lead.phone) {
          this.consecutiveAttempts++;
          console.log(`⚠️ Lead ${lead.name} procesado ${this.consecutiveAttempts} veces consecutivas`);

          if (this.consecutiveAttempts >= 3) {
            console.log(`🚨 Lead ${lead.name} detectado como atascado - forzando paso al siguiente`);
            this.stuckLeads.set(lead.phone, Date.now());
            this.whatsappChecker.clearNumberFromCache(lead.phone);
            await this.updateLeadStatus(lead.id, 'contacted', lead.name);
            this.consecutiveAttempts = 0;
            this.lastProcessedLead = null;

            // Pasar inmediatamente al siguiente
            setTimeout(() => {
              if (!this.isProcessing) {
                this.processNextLead();
              }
            }, 15000);
            this.isProcessing = false; // FIX: liberar flag antes del return del stuck lead
            return;
          }
        } else {
          this.consecutiveAttempts = 0;
        }

        this.lastProcessedLead = lead;

        // Mostrar información detallada de la cola
        console.log(`\n📞 === PROCESANDO NUEVO LEAD ===`);
        console.log(`🎯 Lead asignado: ${lead.name} (${lead.phone})`);

        // 🔄 Sincronizar historial antes de empezar la secuencia
        const whatsappFormat = lead.phone.includes('@c.us') ? lead.phone : `${lead.phone.replace(/\D/g, '')}@c.us`;
        await this.syncLeadHistory(whatsappFormat, lead.name);

        console.log(`👤 Lead: ${lead.name}`);
        console.log(`📱 Teléfono: ${lead.phone}`);
        console.log(`🏢 Negocio: ${lead.businessName || 'N/A'}`);
        console.log(`📍 Ubicación: ${lead.location || 'N/A'}`);
        console.log(`🔍 Palabra clave: ${lead.keyword || 'N/A'}`);
        console.log(`📊 ESTADO DE LA COLA:`);
        console.log(`   • Pendientes: ${queueInfo.pending} leads`);
        console.log(`   • Total en sistema: ${queueInfo.total} leads`);
        console.log(`   • Progreso: ${queueInfo.total > 0 ? Math.round(((queueInfo.total - queueInfo.pending) / queueInfo.total) * 100) : 0}% completado`);
        console.log(`⏱️ Tiempo estimado restante: ${queueInfo.pending > 0 ? Math.round(queueInfo.pending * 2) : 0} minutos`);
        console.log(`=====================================\n`);

        // Trackear lead procesado
        this.statsTracker.trackLead(lead, 'processing', { queueInfo });

        // Enviar secuencia de mensajes
        const result = await this.sendMessageSequence(lead);

        // Liberar el flag después de completar
        this.isProcessing = false;

        // Si el lead no fue procesado exitosamente (WhatsApp inválido, no entregado, etc.), 
        // no aplicar delay y pasar inmediatamente al siguiente
        if (result && !result.success) {
          console.log(`⚡ Lead ${lead.name} no procesado exitosamente (${result.reason}) - pasando inmediatamente al siguiente`);

          // 🔥 CIRCUIT BREAKER: Si detectamos SESSION_DEAD, parar el loop y NO quemar contador del lead
          if (result.reason === 'session_dead') {
            this.lastProcessedLead = null;
            this.consecutiveAttempts = 0;
            this.consecutiveSessionDeadCount = (this.consecutiveSessionDeadCount || 0) + 1;
            console.error(`🔥 SESSION_DEAD consecutivo #${this.consecutiveSessionDeadCount}`);

            if (this.consecutiveSessionDeadCount >= 3) {
              console.error(`🛑🛑🛑 CIRCUIT BREAKER: ${this.consecutiveSessionDeadCount} SESSION_DEAD consecutivos. Reinicio limpio automático vía PM2...`);
              this.log(`🛑 Circuit breaker activado: ${this.consecutiveSessionDeadCount} SESSION_DEAD. Auto-recuperando instancia...`, 'error');

              this.isProcessing = false;
              this.isReady = false;
              if (this.processingTimer) {
                clearTimeout(this.processingTimer);
                this.processingTimer = null;
              }

              try {
                await this.client.destroy().catch(() => {});
              } catch (_) {}
              try {
                if (this.profileManager && this.profileManager.cleanProfile) {
                  await this.profileManager.cleanProfile(this.instanceId);
                }
              } catch (_) {}

              // Salir limpiamente para que PM2 levante un proceso Node + Chromium 100% fresco sin SingletonLock
              console.log('🔄 Saliendo con código 1 para auto-recuperación limpia en PM2 (sesión preservada)...');
              setTimeout(() => process.exit(1), 1500);
              return;
            }

            const sessionDeadDelay = 30000;
            console.log(`🧊 SESSION_DEAD: Esperando ${sessionDeadDelay / 1000}s antes de reintentar...`);
            setTimeout(() => {
              if (!this.isProcessing) {
                this.processNextLead();
              }
            }, sessionDeadDelay);
            return;
          }

          // Reset counter si el error no es SESSION_DEAD
          this.consecutiveSessionDeadCount = 0;

          // Si el número está atascado, limpiarlo del cache
          if (result.reason === 'already_contacted' || result.reason === 'existing_conversation') {
            console.log(`🧹 Limpiando número ${lead.phone} del cache por estar atascado`);
            this.whatsappChecker.clearNumberFromCache(lead.phone);
          }

          // Programar el siguiente procesamiento con un delay seguro "Cool-off"
          const coolOffDelay = Math.floor(Math.random() * (15000 - 10000 + 1)) + 10000;
          console.log(`🧊 Aplicando Cool-off de ${(coolOffDelay / 1000).toFixed(1)}s antes del siguiente lead...`);

          setTimeout(() => {
            if (!this.isProcessing) {
              this.processNextLead();
            }
          }, coolOffDelay);
          return;
        }

        // Reset counter on success
        this.consecutiveSessionDeadCount = 0;
        return { processed: true };

      } else {
        this.isProcessing = false; // Liberar el flag
        // Solo loggear si no hay leads cada cierto tiempo para evitar spam
        const now = Date.now();
        if (!this.lastNoLeadsLog || now - this.lastNoLeadsLog > 60000) { // 1 minuto
          const queueInfo = response.data.queue || { pending: 0, total: 0 };
          console.log(`\n😴 === NO HAY LEADS DISPONIBLES ===`);
          console.log(`📊 Estado de la cola:`);
          console.log(`   • Pendientes: ${queueInfo.pending} leads`);
          console.log(`   • Total en sistema: ${queueInfo.total} leads`);
          console.log(`   • Progreso: ${queueInfo.total > 0 ? Math.round(((queueInfo.total - queueInfo.pending) / queueInfo.total) * 100) : 0}% completado`);
          console.log(`⏱️ Esperando nuevos leads...`);
          console.log(`=====================================\n`);
          this.lastNoLeadsLog = now;
        }
        return { processed: false };
      }

    } catch (error) {
      this.isProcessing = false; // Liberar el flag en caso de error

      // Manejo específico para errores de conexión (Backend caído)
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || (error.response && error.response.status === 404)) {
        console.log(`\n⚠️ No se puede conectar al Backend (${this.backendUrl}).`);
        console.log(`   Probablemente el servidor de leads no esté corriendo.`);
        console.log(`⏳ Reintentando en 60 segundos...`);

        // Retry silencioso
        setTimeout(() => {
          if (!this.isProcessing) {
            this.processNextLead();
          }
        }, 60000);
        return;
      }

      console.error('❌ Error procesando lead:', error.message);
      // Reintentar en 60s tras error desconocido para no detener el bot
      setTimeout(() => {
        if (!this.isProcessing) {
          this.processNextLead();
        }
      }, 60000);
    }
  }

  // Función para obtener mensaje aleatorio de una secuencia
  getRandomMessage(messageIndex, businessName = '') {
    const variations = this.messageSequences[messageIndex];
    const randomIndex = Math.floor(Math.random() * variations.length);
    let message = variations[randomIndex];

    // Solo reemplazar {businessName} en el primer mensaje (índice 0)
    if (businessName && messageIndex === 0) {
      message = message.replace(/{businessName}/g, businessName);
    }

    return message;
  }

  // Función para obtener mensaje de servicios (cuando el usuario lo solicita)
  getServicesMessage() {
    const servicesMessages = [
      "¡Perfecto! Te cuento todos nuestros servicios:\n\n1️⃣ Landing Page \"Convierte-YA\" - Página enfocada 100% en la acción (WhatsApp, compra o turno). Carga en < 2s y trae copy testeado A/B.\n\n2️⃣ Google Ads + Tracking - Campañas lanzadas en 24h + dashboard con costo-por-lead en tiempo real.\n\n3️⃣ Sitio web completo – Promo $150.000 - Diseño a medida, dominio .com, hosting 1 año. Entrega en 48h con SEO básico y botón de WhatsApp.\n\n4️⃣ Bot de WhatsApp - Automatiza FAQs, agenda y califica leads aunque sea domingo 2 a.m.\n\n5️⃣ SEO Local / Google My Business - Aparecés primero en Maps. Optimizamos ficha, fotos, palabras clave y reseñas para más llamadas sin pagar anuncios.\n\n6️⃣ Publicidad en Redes Sociales (Meta / TikTok / LinkedIn) - Llegá a públicos fríos y calientes. Segmentamos intereses + remarketing, creatividades que detienen el scroll y dashboard con ROI transparente.\n\n7️⃣ AI-Copy & Creatives - IA entrena con tu tono, genera copys/reels/anuncios en minutos y los testea A/B automáticamente.\n\n8️⃣ AI Chatbot de Soporte 24/7 - Chatbot entrenado con tu web + FAQ: reduce carga humana y aumenta satisfacción. Hecho a medida para cada negocio con soporte todos los días.\n\n9️⃣ Social Media Growth - Calendario + diseños + copys que venden sin parecer spam. Incluye reels con IA.\n\n🔟 Branding Express - Logo, paleta, tipografía y mini-manual. Ideal si hoy tu marca es un \"collage\" de colores.\n\n1️⃣1️⃣ Embudo \"Siempre-Venta\" - Secuencias WhatsApp/email/SMS + retargeting para que quien visitó vuelva y compre. Todo medido en pesos generados.\n\n1️⃣2️⃣ Pack de Analítica & CRO - Heatmaps, grabaciones y tests iterativos para exprimir cada visita.\n\n1️⃣3️⃣ Meta Ads Re-marketing Avanzado - Campañas dinámicas que muestran exactamente lo que el usuario vio y no compró.\n\nTambién ofrecemos cotización personalizada 1-a-1 para acompañarte en todo el proceso digital (vamos a estar disponibles para cualquier duda, consulta, creación de todo lo necesario, correcciones, todo para que el negocio funcione).\n\nEstos son solo algunos de nuestros servicios. En nuestra web https://nextemarketing.com tenés todos los servicios disponibles y toda nuestra trayectoria con casos de éxito.\n\n¿Cuál te interesa más?"
    ];

    const randomIndex = Math.floor(Math.random() * servicesMessages.length);
    return servicesMessages[randomIndex];
  }

  // Función para obtener delay aleatorio más humano
  getRandomDelay() {
    // 70% de probabilidad: delay normal (15-25 segundos)
    // 20% de probabilidad: delay corto (8-15 segundos) 
    // 10% de probabilidad: delay largo (25-40 segundos)
    const random = Math.random();

    if (random < 0.7) {
      // Delay normal (15-25 segundos)
      return Math.floor(Math.random() * (25000 - 15000 + 1)) + 15000;
    } else if (random < 0.9) {
      // Delay corto (8-15 segundos)
      return Math.floor(Math.random() * (15000 - 8000 + 1)) + 8000;
    } else {
      // Delay largo (25-40 segundos)
      return Math.floor(Math.random() * (40000 - 25000 + 1)) + 25000;
    }
  }

  // Función para simular comportamiento humano (escribiendo...)
  async simulateTyping(chatId) {
    try {
      // Simular que está escribiendo
      await this.client.sendStateTyping(chatId);

      // Esperar un tiempo aleatorio como si estuviera escribiendo
      // 60% de probabilidad: escritura normal (2-4 segundos)
      // 30% de probabilidad: escritura rápida (1-2 segundos)
      // 10% de probabilidad: escritura lenta (4-6 segundos)
      const random = Math.random();
      let typingTime;

      if (random < 0.6) {
        // Escritura normal (2-4 segundos)
        typingTime = Math.floor(Math.random() * (4000 - 2000 + 1)) + 2000;
      } else if (random < 0.9) {
        // Escritura rápida (1-2 segundos)
        typingTime = Math.floor(Math.random() * (2000 - 1000 + 1)) + 1000;
      } else {
        // Escritura lenta (4-6 segundos)
        typingTime = Math.floor(Math.random() * (6000 - 4000 + 1)) + 4000;
      }

      await this.sleep(typingTime);

      // Detener el indicador de escritura
      await this.client.sendStateTyping(chatId, false);
    } catch (error) {
      // Si falla, continuar sin problemas
      console.log('⚠️ No se pudo simular escritura');
    }
  }

  // ✅ NUEVA VERSIÓN CON IA, QUICKVERIFY Y HUMAN BEHAVIOR
  async sendMessageSequence(lead) {
    console.log(`\n🔍 === INICIANDO SECUENCIA PARA: ${lead.name} ===`);
    try {
      // Verificar teléfono
      console.log(`   1️⃣ Verificando existencia de teléfono...`);
      if (!lead.phone) {
        this.log(`⚠️ Lead ${lead.name} no tiene teléfono`, 'warn', null, lead.id);
        await this.updateLeadStatus(lead.id, 'not_interested', lead.name);
        return { success: false, reason: 'no_phone' };
      }

      // Validar y formatear número
      console.log(`   2️⃣ Validando formato de número: ${lead.phone}...`);
      const phoneValidation = await this.validateAndFormatPhone(lead.phone);
      if (!phoneValidation.valid) {
        console.log(`      ❌ Número inválido.`);
        this.log(`⚠️ Número inválido: ${lead.phone}`, 'warn', null, lead.id);
        await this.updateLeadStatus(lead.id, 'not_interested', lead.name);
        return { success: false, reason: 'invalid_phone' };
      }

      const phoneNumber = phoneValidation.formatted;
      const whatsappFormat = phoneValidation.whatsappFormat;
      console.log(`      ✅ Formato válido: ${phoneNumber} (${whatsappFormat})`);

      // 🏷️ 2.1️⃣ Verificación de etiquetas previas en Base de Datos
      const dbTags = (lead.tags && Array.isArray(lead.tags) && lead.tags.length > 0) ? lead.tags : [];
      const dbLabels = (lead.labels && Array.isArray(lead.labels) && lead.labels.length > 0) ? lead.labels : [];
      if (dbTags.length > 0 || dbLabels.length > 0 || lead.botPaused === true) {
        const activeTags = dbTags.length > 0 ? dbTags : dbLabels;
        console.log(`   🏷️ [OMITIDO POR ETIQUETAS EN BD] Lead "${lead.name}" (${phoneNumber}) ya tiene etiquetas/pausa en BD: [${activeTags.join(', ')}]. NO se enviará mensaje.`);
        this.log(`🏷️ Lead ${lead.name} omitido por etiquetas en BD: [${activeTags.join(', ')}]`, 'info', null, lead.id);
        this.statsTracker.trackLead(lead, 'existing_conversation', { method: 'db_labels_check' });
        await this.updateLeadStatus(lead.id, 'contacted', lead.name, {
          botPaused: true,
          manualIntervention: true,
          notes: `Omitido por etiquetas en BD: [${activeTags.join(', ')}]`
        });
        return { success: false, reason: 'already_labeled_in_db', labels: activeTags };
      }

      // 🏷️ 2.2️⃣ Verificación de Etiquetas directamente en WhatsApp Web (WhatsApp Business Labels)
      console.log(`   2.5️⃣ Verificando si el contacto tiene etiquetas en WhatsApp...`);
      const waLabelCheck = await this.checkContactWhatsAppLabels(whatsappFormat);
      if (waLabelCheck.hasLabels && waLabelCheck.labels.length > 0) {
        console.log(`   🏷️ [OMITIDO POR ETIQUETAS EN WHATSAPP] Lead "${lead.name}" (${phoneNumber}) tiene etiquetas activas en WhatsApp: [${waLabelCheck.labels.join(', ')}]. NO SE ENVIARÁ NINGÚN MENSAJE.`);
        this.log(`🏷️ Lead ${lead.name} (${phoneNumber}) omitido por etiquetas en WhatsApp: [${waLabelCheck.labels.join(', ')}]`, 'info', null, lead.id);

        let targetStatus = 'contacted';
        if (waLabelCheck.labels.some(l => l.toLowerCase().includes('interesad'))) targetStatus = 'interested';
        else if (waLabelCheck.labels.some(l => l.toLowerCase().includes('no interesa'))) targetStatus = 'not_interested';
        else if (waLabelCheck.labels.some(l => l.toLowerCase().includes('vendido') || l.toLowerCase().includes('cliente'))) targetStatus = 'completed';

        this.statsTracker.trackLead(lead, 'existing_conversation', { method: 'whatsapp_labels_check' });
        await this.updateLeadStatus(lead.id, targetStatus, lead.name, {
          tags: waLabelCheck.labels,
          labels: waLabelCheck.labels,
          botPaused: true,
          manualIntervention: true,
          notes: `Etiquetas detectadas en WhatsApp: [${waLabelCheck.labels.join(', ')}] - Mensajes cancelados automáticamente.`
        });

        if (this.whatsappChecker) {
          this.whatsappChecker.clearNumberFromCache(phoneNumber);
        }

        return { success: false, reason: 'has_whatsapp_labels', labels: waLabelCheck.labels };
      }

      // ✅ VERIFICACIÓN RÁPIDA CON quickVerify() (NO envía mensajes)
      console.log(`   3️⃣ Ejecutando QuickVerify en WhatsApp...`);
      const quickCheck = await this.whatsappChecker.quickVerify(whatsappFormat);
      console.log(`      ℹ️ Resultado QuickVerify:`, JSON.stringify(quickCheck));

      if (!quickCheck.valid) {
        // 🔥 DETECCIÓN DE SESIÓN/COMMS MUERTA: No marcar leads como inválidos si el browser o socket comms cayó
        if (quickCheck.method === 'session_dead') {
          console.error(`      🔥 SESIÓN/COMMS MUERTA detectada en QuickVerify. Devolviendo lead a 'pending' sin quemarlo.`);
          console.error(`      🔥 Error: ${quickCheck.error}`);
          this.log(`🔥 Sesión/Comms caído detectado en QuickVerify (${quickCheck.error}). Auto-recuperando...`, 'error');
          throw new Error(`SESSION_DEAD: ${quickCheck.error}`);
        }
        // 🛡️ ERROR TRANSITORIO DE VERIFICACIÓN (timeouts/red): Devolver lead a 'pending' sin marcar manual_review
        if (quickCheck.method === 'quick_error_retry') {
          console.warn(`      ⚠️ Error transitorio en QuickVerify (${quickCheck.error}). Devolviendo lead ${lead.name} a 'pending'.`);
          await this.updateLeadStatus(lead._id || lead.id, 'pending', lead.name);
          this.lastProcessedLead = null;
          this.consecutiveAttempts = 0;
          return { success: false, reason: 'quick_error_retry' };
        }
        // 🛡️ FIX FALSOS NEGATIVOS: isRegisteredUser es poco confiable con WhatsApp Business.
        // Paso 1: Revisar últimos 100 mensajes del chat para ver si ya le enviamos algo.
        console.log(`      ⚠️ QuickVerify negativo (${quickCheck.method}). Revisando historial de chat...`);
        let hasExistingMessages = false;
        try {
          const existingChat = await this.client.getChatById(whatsappFormat);
          if (existingChat) {
            const chatMessages = await existingChat.fetchMessages({ limit: 100 });
            const sentByUs = chatMessages.filter(m => m.fromMe);
            if (sentByUs.length > 0) {
              hasExistingMessages = true;
              console.log(`      ✅ FALSO NEGATIVO: Encontrados ${sentByUs.length} mensajes enviados por nosotros.`);
              console.log(`      ℹ️ QuickVerify dijo no_registered pero YA le enviamos mensajes.`);
              console.log(`      ⚠️ Marcando como 'contacted' para no re-enviar.`);
              this.statsTracker.trackLead(lead, 'existing_conversation', { method: 'history_check' });
              await this.updateLeadStatus(lead.id, 'contacted', lead.name);
              return { success: false, reason: 'already_contacted_history' };
            } else {
              console.log(`      ℹ️ Chat existe pero sin mensajes nuestros. Posible falso negativo.`);
            }
          }
        } catch (chatError) {
          console.log(`      ⚠️ No se pudo obtener historial: ${chatError.message}`);
        }

        // Paso 2: Si no hay historial, marcar como check_failed para reintentar después.
        if (!hasExistingMessages) {
          console.log(`      ❌ Sin historial de mensajes. Marcando como manual_review para verificación.`);
          this.log(`⚠️ ${phoneNumber} quickVerify negativo sin historial — manual_review`, 'warn', null, lead.id);
          this.statsTracker.trackLead(lead, 'invalid', { method: 'quick_verify_no_history' });
          await this.updateLeadStatus(lead.id, 'manual_review', lead.name); // Changed from check_failed
          return { success: false, reason: 'quick_verify_failed_manual_review' };
        }
      }

      if (quickCheck.hasConversation) {
        console.log(`      ⚠️ Conversación previa detectada. Saltando.`);
        this.log(`⚠️ Conversación previa detectada con ${phoneNumber}`, 'warn', null, lead.id);
        this.statsTracker.trackLead(lead, 'existing_conversation', { method: 'quick_verify' });
        await this.updateLeadStatus(lead.id, 'contacted', lead.name);
        return { success: false, reason: 'already_contacted' };
      }

      console.log(`      ✅ WhatsApp válido y sin conversación previa.`);

      // ✅ GENERAR 4 MENSAJES CON IA
      console.log(`   4️⃣ Solicitando mensajes a Gemini AI...`);
      const messages = await this.aiGenerator.generatePersonalizedSequence(lead);

      console.log(`      ✅ IA generó ${messages.length} mensajes.`);
      messages.forEach((m, i) => console.log(`         📝 Msg ${i + 1}: "${m.substring(0, 40)}..."`));

      // ✅ DOBLE CHECK DE SEGURIDAD CONTRA SERVIDOR (EVITAR DUPLICADOS Y ETIQUETAS)
      console.log(`   4.5️⃣ Ejecutando DOBLE-CHECK de seguridad contra BD...`);
      try {
        const safetyCheck = await axios.get(`${this.backendUrl}/lead/check-messages`, {
          params: { phone: lead.phone }
        });

        if (!safetyCheck.data.safeToSend) {
          console.log(`      🛑 SEGURIDAD: Abortando envío a ${lead.name} -> Razón: ${safetyCheck.data.reason}`);
          await this.updateLeadStatus(lead.id, 'contacted', lead.name);
          return { success: false, reason: safetyCheck.data.reason || 'already_contacted' };
        }
        console.log(`      ✅ Seguridad OK: Lead limpio en base de datos.`);
      } catch (err) {
        console.log(`      ⚠️ Error en safety check (asumiendo seguro para no bloquear): ${err.message}`);
      }

      // ✅ ENVIAR SECUENCIA CON HUMAN BEHAVIOR
      console.log(`   5️⃣ Iniciando envío secuencial con simulación humana...`);
      // 🔧 FIX BUG-4: Reset flag de abort al INICIO de cada secuencia (evita leak entre leads)
      this.abortCurrentSequence = false;
      // 🛡️ FIX: Trackear el lead actual en memoria para detectar respuestas sin depender de HTTP
      this.currentlyProcessingLead = {
        phone: phoneNumber,
        whatsappFormat: whatsappFormat,
        lead: lead,
        stopSending: false,
        respondedAt: null,
        autoReplyCount: 0  // 🔧 FIX BUG-2: Contar auto-replies para tolerar múltiples
      };
      let msg1SentAt = null;
      let actualMessagesSent = 0;
      let sequenceAbortedByReply = false;

      for (let i = 0; i < messages.length; i++) {
        let message = messages[i];
        console.log(`      --- Procesando Mensaje ${i + 1}/${messages.length} ---`);

        // 0. VERIFICAR SI SE DEBE ABORTAR LA SECUENCIA (rechazo o etiqueta detectada)
        if (this.abortCurrentSequence) {
          console.log(`      ⛔ SECUENCIA ABORTADA - Rechazo o etiqueta detectada del lead`);
          this.abortCurrentSequence = false;
          sequenceAbortedByReply = true;
          break;
        }

        // 0.1 VERIFICAR SI EL LEAD RESPONDIÓ (detectado in-memory)
        if (this.currentlyProcessingLead && this.currentlyProcessingLead.stopSending) {
          console.log(`      🛑 SECUENCIA CORTADA — Cliente respondió durante el envío`);
          console.log(`      📨 Respondió a las: ${this.currentlyProcessingLead.respondedAt}`);
          sequenceAbortedByReply = true;
          break;
        }

        // 1. VALIDACIÓN DE MENSAJE VACÍO O INCORRECTO (CRÍTICO)
        if (!message || typeof message !== 'string' || message.trim().length === 0) {
          console.error(`      ❌ ERROR CRÍTICO: Intentando enviar mensaje vacío en índice ${i}. Saltando...`);
          continue;
        }

        try {
          // Simular tiempo de lectura (solo del mensaje anterior si existe)
          if (i > 0) {
            const readingTime = this.behaviorSimulator.getReadingTime(messages[i - 1]);
            console.log(`      📖 Simulando lectura de respuesta previa (${(readingTime / 1000).toFixed(1)}s)...`);
            await this.sleep(readingTime);
          }

          // Re-verificar si respondió durante la lectura
          if (this.abortCurrentSequence || (this.currentlyProcessingLead && this.currentlyProcessingLead.stopSending)) {
            console.log(`      🛑 SECUENCIA CORTADA antes de escribir Msg ${i + 1} (respuesta en vivo detectada)`);
            sequenceAbortedByReply = true;
            break;
          }

          // Simular typing con velocidad realista
          const typingTime = this.behaviorSimulator.getTypingTime(message);
          console.log(`      ⌨️  Escribiendo... (duración calculada: ${(typingTime / 1000).toFixed(1)}s)`);

          // Mostrar indicador "escribiendo..." en WhatsApp (modo seguro)
          try {
            if (this.client.sendStateTyping) {
              await this.client.sendStateTyping(whatsappFormat).catch(() => {});
              await this.sleep(typingTime);
              if (this.client.sendStateTyping) {
                await this.client.sendStateTyping(whatsappFormat, false).catch(() => {});
              }
            } else {
              await this.sleep(Math.min(typingTime, 2000));
            }
          } catch (typingError) {
            await this.sleep(Math.min(typingTime, 2000));
          }

          // Enviar mensaje (ejecución limpia de 1 solo intento para evitar duplicados)
          console.log(`      📤 Enviando a API de WhatsApp...`);
          let sentMessage;
          try {
            if (!this.client || !this.client.info) {
              console.warn('⚠️ Cliente desconectado detectado antes de enviar. Abortando.');
              return { success: false, reason: 'client_disconnected' };
            }
            sentMessage = await this.client.sendMessage(whatsappFormat, message);
          } catch (sendError) {
            console.warn(`      ⚠️ Error en envío (${sendError.message}). Reintentando 1 vez en 2s...`);
            await this.sleep(2000);
            try {
              sentMessage = await this.client.sendMessage(whatsappFormat, message);
            } catch (retryErr) {
              console.error(`      ❌ Error fatal enviando mensaje ${i + 1}: ${retryErr.message}`);
              if (actualMessagesSent === 0 && this.whatsappChecker && typeof this.whatsappChecker.isFatalSessionError === 'function' && this.whatsappChecker.isFatalSessionError(retryErr)) {
                throw new Error(`SESSION_DEAD: ${retryErr.message}`);
              }
              throw retryErr;
            }
          }

          actualMessagesSent++;

          // Grabar cuando enviamos el primer mensaje
          if (i === 0) {
            msg1SentAt = Date.now();
            if (this.currentlyProcessingLead) {
              this.currentlyProcessingLead._msg1SentAt = msg1SentAt;
            }
          }
          this.lastMessageTimestamps.set(whatsappFormat, Date.now());
          const sentMsgId = (sentMessage && sentMessage.id) ? (sentMessage.id._serialized || sentMessage.id.id || String(sentMessage.id)) : `msg_${Date.now()}`;
          console.log(`      ✅ Mensaje ENVIADO (ID: ${sentMsgId})`);

          // Guardar en BD con metadata de IA
          try {
            console.log(`      💾 Guardando en base de datos...`);
            await axios.post(`${this.backendUrl}/messages`, {
              leadId: lead.id,
              leadName: lead.name,
              phone: lead.phone,
              messageNumber: i + 1,
              content: message,
              fromMe: true,
              type: 'oferta_servicio',
              status: 'sent',
              sentAt: new Date(),
              whatsappMessageId: sentMsgId,
              sentFromNumber: this.connectedNumber,
              instanceId: this.instanceId,
              metadata: {
                fromMe: true,
                generatedByAI: true,
                model: 'gemini-2.0-flash',
                promoType: i === 2 ? 'promo_2025' : 'engagement',
                humanBehavior: {
                  typingTime: typingTime,
                  readingTime: i > 0 ? this.behaviorSimulator.getReadingTime(messages[i - 1]) : 0
                }
              }
            });
            console.log(`      ✅ Guardado OK.`);
          } catch (error) {
            console.error('      ⚠️ Error guardando mensaje en BD:', error.message);
          }

          // Delay entre mensajes con rate limiter
          if (i < messages.length - 1) {
            const delay = this.rateLimiter.getMessageDelay();
            console.log(`      ⏱️  Esperando delay humano: ${(delay / 1000).toFixed(1)}s ...`);
            await this.sleep(delay);
          }

        } catch (error) {
          console.error(`      ❌ Error fatal enviando mensaje ${i + 1}:`, error.stack || error);
          // Si falla el primer mensaje (saludo), lanzar al catch externo para no mandar Msg 2 sin saludo
          if (i === 0) {
            throw error;
          }
          // Si falla un mensaje posterior, cortar secuencia limpia en vez de mandar mensajes desordenados
          console.log(`      ⛔ Cortando resto de la secuencia tras fallo en mensaje ${i + 1}.`);
          break;
        }
      }

      // ✅ REGISTRAR EN RATE LIMITER (solo si se envió al menos 1 mensaje)
      console.log(`   6️⃣ Finalizando y actualizando estadísticas...`);
      if (actualMessagesSent > 0) {
        await this.rateLimiter.recordLead(lead.id, actualMessagesSent, true);
        this.statsTracker.trackLead(lead, 'contacted', { messagesSent: actualMessagesSent, method: 'ai_generated' });
      }

      // Solo marcar como 'contacted' si la secuencia NO fue abortada por respuesta o etiqueta en vivo
      // (Si respondió en vivo, handleIncomingMessage ya lo marcó como interested / not_interested / manual_review)
      if (!sequenceAbortedByReply && actualMessagesSent > 0) {
        await this.updateLeadStatus(lead.id, 'contacted', lead.name, {
          templateVariantUsed: messages.templateVariantUsed
        });
        console.log(`   ✅ SECUENCIA COMPLETADA EXITOSAMENTE para ${lead.name} (${actualMessagesSent} msgs)`);
      } else if (sequenceAbortedByReply) {
        console.log(`   🛡️ Secuencia interrumpida por respuesta/etiqueta en vivo de ${lead.name}. Estado preservado.`);
      }

      // Emitir métricas actualizadas
      await this.emitMetrics();

      // 🛡️ FIX: Limpiar tracking in-memory del lead actual
      this.currentlyProcessingLead = null;
      this.abortCurrentSequence = false;

      // 🔧 FIX BUG-6: Mostrar stats del rate limiter con propiedades correctas
      const stats = await this.rateLimiter.getStats();
      console.log(`   📊 Progreso Diario: ${stats.leadsProcessed || 0} leads | ${stats.messagesSent || 0} mensajes`);

      return { success: actualMessagesSent > 0, messagesSent: actualMessagesSent };

    } catch (error) {
      this.log(`❌ Error en secuencia: ${error.message}`, 'error', null, lead.id);
      console.error(`   ❌ ERROR CRÍTICO EN SECUENCIA:`, error.stack || error);
      console.error('❌ Error crítico en secuencia de mensajes:', error.message);

      // 🛡️ SESSION_DEAD: NO contar como reintento del lead
      const isSessionDead = error.message && error.message.includes('SESSION_DEAD');

      if (isSessionDead) {
        console.log(`   🔥 SESSION_DEAD: No se cuenta como fallo del lead ${lead.name}`);
        if (lead && (lead._id || lead.id)) {
          await this.updateLeadStatus(lead._id || lead.id, 'pending', lead.name);
        }
        return { success: false, reason: 'session_dead', error: error.message };
      }

      // 🔄 SMART RETRY: Reintentar errores transitorios con límite de 3 intentos
      if (lead && (lead._id || lead.id)) {
        const retryCount = (lead.retryCount || 0) + 1;
        if (retryCount >= 3) {
          console.log(`   ⛔ Lead ${lead.name} falló ${retryCount} veces — descartado definitivamente`);
          await this.updateLeadStatus(lead._id || lead.id, 'failed', lead.name);
          try {
            await axios.put(`${this.backendUrl}/lead/${lead._id || lead.id}`, {
              notes: `Failed after ${retryCount} retries: ${error.message}`
            });
          } catch (e) { /* silenciar */ }
        } else {
          console.log(`   🔄 Reintento ${retryCount}/3 para ${lead.name} — vuelve a la cola`);
          await this.updateLeadStatus(lead._id || lead.id, 'pending', lead.name);
          try {
            await axios.put(`${this.backendUrl}/lead/${lead._id || lead.id}`, {
              retryCount: retryCount
            });
          } catch (e) { /* silenciar */ }
        }
      }

      return { success: false, reason: 'internal_error', error: error.message };
    }
  }

  /**
   * Enviar secuencia completa (mensajes 1-8)
   */
  async sendFullSequence(lead, whatsappFormat) {
    this.log(`📱 Enviando secuencia completa de ${this.messageSequences.length} mensajes a ${lead.name}`, 'info', null, lead.id);
    this.log(`🎲 Usando variaciones aleatorias para evitar spam`, 'info', null, lead.id);

    // Enviar secuencia de mensajes con variaciones
    for (let i = 0; i < this.messageSequences.length; i++) {
      const message = this.getRandomMessage(i, lead.name);

      try {
        const messageId = Date.now().toString() + '_' + i;

        // Guardar mensaje en base de datos
        const messageData = {
          leadId: lead.id,
          leadName: lead.name,
          phone: lead.phone,
          messageNumber: i + 1,
          content: message,
          fromMe: true,
          variation: message,
          type: 'oferta_servicio',
          status: 'sent',
          sentAt: new Date(),
          delay: i > 0 ? this.getRandomDelay() : 0,
          typingTime: 2000,
          whatsappMessageId: messageId,
          botInstance: 'main',
          sessionId: this.client.info?.wid?.user || '',
          metadata: {
            fromMe: true,
            messageIndex: i,
            totalMessages: this.messageSequences.length,
            whatsappVerified: true,
            envioAutomatico: true,
            scrapingData: {
              keyword: lead.keyword || '',
              location: lead.location || '',
              searchQuery: `${lead.keyword || ''} ${lead.location || ''}`.trim(),
              scrapedAt: lead.createdAt || new Date()
            }
          }
        };

        // Guardar en base de datos
        try {
          await axios.post(`${this.backendUrl}/messages`, messageData);
        } catch (error) {
          console.error('Error guardando mensaje en BD:', error.message);
        }

        // Simular que está escribiendo
        await this.simulateTyping(whatsappFormat);

        const sentMessage = await this.client.sendMessage(whatsappFormat, message);
        this.log(`✅ Mensaje ${i + 1} enviado a ${lead.name}`, 'success', null, lead.id);

        // Trackear mensaje enviado
        this.statsTracker.trackMessage(messageData);

        // Esperar delay aleatorio entre mensajes
        if (i < this.messageSequences.length - 1) {
          const randomDelay = this.getRandomDelay();
          this.log(`⏱️ Esperando ${randomDelay / 1000}s antes del siguiente mensaje...`, 'info', null, lead.id);
          await this.sleep(randomDelay);
        }

      } catch (error) {
        console.error(`❌ Error enviando mensaje ${i + 1} a ${lead.name}:`, error.message);
        break;
      }
    }

    // Marcar como contactado
    await this.updateLeadStatus(lead.id, 'contacted', lead.name);
    this.log(`✅ Secuencia completa finalizada para ${lead.name}`, 'success', null, lead.id);

    // Mostrar progreso de la cola
    try {
      const queueResponse = await axios.get(`${this.backendUrl}/next`);
      if (queueResponse.data.queue) {
        const queueInfo = queueResponse.data.queue;
        console.log(`\n📊 === PROGRESO DE LA COLA ===`);
        console.log(`✅ Lead completado: ${lead.name}`);
        console.log(`📈 Estado actual:`);
        console.log(`   • Pendientes: ${queueInfo.pending} leads`);
        console.log(`   • Total en sistema: ${queueInfo.total} leads`);
        console.log(`   • Progreso: ${queueInfo.total > 0 ? Math.round(((queueInfo.total - queueInfo.pending) / queueInfo.total) * 100) : 0}% completado`);
        console.log(`⏱️ Tiempo estimado restante: ${queueInfo.pending > 0 ? Math.round(queueInfo.pending * 2) : 0} minutos`);
        console.log(`=====================================\n`);
      }
    } catch (error) {
      // Silenciar errores de consulta de cola
    }
  }

  /**
   * Enviar secuencia restante (mensajes 3-8 después de verificación)
   */
  async sendRemainingSequence(lead, whatsappFormat, startIndex = 2) {
    // Evitar envío simultáneo de mensajes
    if (this.isSendingMessages) {
      this.log(`⚠️ Ya se están enviando mensajes a ${lead.name} - saltando`, 'warn', null, lead.id);
      return;
    }

    this.isSendingMessages = true; // Marcar como enviando

    try {
      this.log(`📱 Enviando secuencia restante (mensajes ${startIndex + 1}-${this.messageSequences.length}) a ${lead.name}`, 'info', null, lead.id);

      // Verificar mensajes ya enviados en el chat
      const sentMessages = await this.getSentMessagesFromChat(whatsappFormat);
      this.log(`🔍 Mensajes encontrados en chat: ${sentMessages.length}`, 'info', null, lead.id);

      // VERIFICACIÓN PREVIA: Revisar todos los mensajes que se van a enviar
      const messagesToSend = [];

      // IMPORTANTE: También verificar el mensaje 2 (índice 1) si startIndex es 2
      // porque puede haber sido enviado por WhatsAppChecker
      const checkStartIndex = startIndex === 2 ? 1 : startIndex;

      for (let i = checkStartIndex; i < this.messageSequences.length; i++) {
        // Verificar si este mensaje ya fue enviado
        if (await this.isMessageAlreadySent(i, sentMessages)) {
          this.log(`⏭️ Mensaje ${i + 1} (índice ${i}) ya fue enviado - saltando`, 'info', null, lead.id);
          continue;
        }

        // Solo agregar mensajes que están en el rango que queremos enviar (startIndex en adelante)
        if (i >= startIndex) {
          // Agregar a la lista de mensajes a enviar
          const message = this.getRandomMessage(i, lead.name);
          messagesToSend.push({
            index: i,
            message: message,
            messageNumber: i + 1
          });
        }
      }

      this.log(`📋 Mensajes a enviar: ${messagesToSend.length} de ${this.messageSequences.length - startIndex}`, 'info', null, lead.id);

      // 6. Verificar si quedan leads para aplicar "Cool-off" largo
      const pendingLeads = await this.rateLimiter.getPendingCount();
      if (pendingLeads > 0) {
        // Lógica anterior que usaba this.leads fallaba
      }
      // Si no hay mensajes para enviar, terminar
      if (messagesToSend.length === 0) {
        this.log(`✅ No hay mensajes nuevos para enviar a ${lead.name}`, 'info', null, lead.id);
        return;
      }

      // Enviar mensajes restantes de la secuencia
      for (let i = 0; i < messagesToSend.length; i++) {
        const { index, message, messageNumber } = messagesToSend[i];

        this.log(`📝 Enviando mensaje ${messageNumber} (índice ${index}): ${message.substring(0, 100)}...`, 'info', null, lead.id);

        // Verificar que el mensaje sea el correcto
        if (index === 2 && !message.includes('$150.000')) {
          this.log(`⚠️ ERROR: Mensaje 3 (índice 2) no contiene $150.000: ${message.substring(0, 50)}...`, 'error', null, lead.id);
        }
        if (index === 3 && !message.includes('$500.000')) {
          this.log(`⚠️ ERROR: Mensaje 4 (índice 3) no contiene $500.000: ${message.substring(0, 50)}...`, 'error', null, lead.id);
        }

        // AGREGAR DELAY INICIAL ANTES DEL PRIMER MENSAJE
        if (i === 0) {
          const initialDelay = this.getRandomDelay();
          this.log(`⏱️ Delay inicial de ${initialDelay / 1000}s antes del primer mensaje...`, 'info', null, lead.id);
          await this.sleep(initialDelay);
        }

        try {
          const messageId = Date.now().toString() + '_' + index;

          // Guardar mensaje en base de datos
          const messageData = {
            leadId: lead.id,
            leadName: lead.name,
            phone: lead.phone,
            messageNumber: messageNumber,
            content: message,
            fromMe: true,
            variation: message,
            type: 'oferta_servicio',
            status: 'sent',
            sentAt: new Date(),
            delay: this.getRandomDelay(), // SIEMPRE agregar delay, incluso al primer mensaje
            typingTime: 2000,
            whatsappMessageId: messageId,
            botInstance: 'main',
            sessionId: this.client.info?.wid?.user || '',
            metadata: {
              fromMe: true,
              messageIndex: index,
              totalMessages: this.messageSequences.length,
              whatsappVerified: true,
              envioAutomatico: true,
              verificationSession: true,
              scrapingData: {
                keyword: lead.keyword || '',
                location: lead.location || '',
                searchQuery: `${lead.keyword || ''} ${lead.location || ''}`.trim(),
                scrapedAt: lead.createdAt || new Date()
              }
            }
          };

          // Guardar en base de datos
          try {
            await axios.post(`${this.backendUrl}/messages`, messageData);
          } catch (error) {
            console.error('Error guardando mensaje en BD:', error.message);
          }

          // Simular que está escribiendo
          await this.simulateTyping(whatsappFormat);

          const sentMessage = await this.client.sendMessage(whatsappFormat, message);
          this.log(`✅ Mensaje ${messageNumber} enviado a ${lead.name}`, 'success', null, lead.id);

          // Esperar delay aleatorio entre mensajes (SIEMPRE, incluso después del primer mensaje)
          if (i < messagesToSend.length - 1) {
            const randomDelay = this.getRandomDelay();
            this.log(`⏱️ Esperando ${randomDelay / 1000}s antes del siguiente mensaje...`, 'info', null, lead.id);
            await this.sleep(randomDelay);
          }

        } catch (error) {
          console.error(`❌ Error enviando mensaje ${messageNumber} a ${lead.name}:`, error.message);
          break;
        }
      }

      // Marcar como contactado y que se enviaron mensajes 3-8
      await this.updateLeadStatus(lead.id, 'contacted', lead.name);

      // Marcar que se enviaron los mensajes 3-8 para evitar duplicados
      try {
        await axios.put(`${this.backendUrl}/lead/${lead.id}/status`, {
          messages3to8Sent: true
        });
      } catch (error) {
        console.error('Error marcando mensajes 3-8 como enviados:', error.message);
      }

      this.log(`✅ Secuencia restante finalizada para ${lead.name}`, 'success', null, lead.id);

      // Mostrar progreso de la cola
      try {
        const queueResponse = await axios.get(`${this.backendUrl}/next`);
        if (queueResponse.data.queue) {
          const queueInfo = queueResponse.data.queue;
          console.log(`\n📊 === PROGRESO DE LA COLA ===`);
          console.log(`✅ Lead completado: ${lead.name}`);
          console.log(`📈 Estado actual:`);
          console.log(`   • Pendientes: ${queueInfo.pending} leads`);
          console.log(`   • Total en sistema: ${queueInfo.total} leads`);
          console.log(`   • Progreso: ${queueInfo.total > 0 ? Math.round(((queueInfo.total - queueInfo.pending) / queueInfo.total) * 100) : 0}% completado`);
          console.log(`⏱️ Tiempo estimado restante: ${queueInfo.pending > 0 ? Math.round(queueInfo.pending * 2) : 0} minutos`);
          console.log(`=====================================\n`);
        }
      } catch (error) {
        // Silenciar errores de consulta de cola
      }

    } finally {
      this.isSendingMessages = false; // Liberar la bandera
    }
  }

  /**
   * Detección rápida de auto-replies de WhatsApp Business
   * No depende de Gemini — usa patrones de texto comunes
   */
  isQuickAutoReply(messageBody) {
    if (!messageBody) return false;
    const lower = messageBody.toLowerCase();

    // 1. Palabras clave de bots / auto-respuestas / otros asistentes virtuales
    const autoReplyKeywords = [
      'gracias por comunicarte', 'gracias por contactarnos', 'gracias por contactar a', 'gracias por escribirnos',
      '¿cómo podemos ayudarte', 'como podemos ayudarte', 'en que podemos ayudarte',
      'bienvenido', 'bienvenida',
      'menú', 'menu', 'opción', 'opcion', 'marcar',
      'horario de atención', 'horario de atencion', 'nuestro horario es de',
      'respuesta automática', 'respuesta automatica',
      'autorespuesta', 'auto-respuesta',
      'asistente virtual', 'chatbot',
      'fuera del horario', 'fuera de horario',
      'en breve te respondemos', 'en breve nos comunicamos', 'en breve responderé', 'a la brevedad será respondido',
      'mensaje fue recibido', 'hemos recibido tu mensaje',
      'te responderemos', 'nos pondremos en contacto', 'apenas podamos vamos a responder',
      'seleccione una opción', 'selecciona una opcion',
      'elige una opción', 'elija una opcion',
      'recuerde que debemos', 'agendado',
      'por este canal solo gestionamos', 'este canal es exclusivo para consultas y turnos',
      'en este chat solo ayudamos con info sobre', 'los turnos se reservan solo con seña previa',
      'voy a acompañarte durante la atención', 'begin:vcard', '[archivo:'
    ];
    if (autoReplyKeywords.some(kw => lower.includes(kw))) return true;

    // 2. Estructura de menú: múltiples signos de interrogación (3+)
    const questionMarks = (messageBody.match(/\?/g) || []).length;
    if (questionMarks >= 3) return true;

    // 3. Emojis numerados (1️⃣, 2️⃣, etc.) — típico de menús de bot
    const numberedEmojis = (messageBody.match(/[0-9]️⃣/g) || []).length;
    if (numberedEmojis >= 2) return true;

    // 4. Mensaje excesivamente largo (>300 chars) que llega instantáneamente
    if (messageBody.length > 300) {
      const lastSentTime = this.lastMessageTimestamps?.get(
        this.currentlyProcessingLead?.whatsappFormat
      );
      if (lastSentTime && (Date.now() - lastSentTime) < 5000) {
        return true;
      }
    }

    return false;
  }

  async handleIncomingMessage(message) {
    try {
      // 1. IGNORAR MENSAJES PROPIOS (CRÍTICO)
      if (message.fromMe) {
        return;
      }

      // 2. IGNORAR MENSAJES VACÍOS O DE SISTEMA (CRÍTICO)
      // Esto evita errores de IA con strings vacíos
      if (!message.body || message.body.trim() === '') {
        // console.log(`[${new Date().toISOString()}] ⚠️ Mensaje vacío ignorado de ${message.from}`); // Reducir ruido
        return;
      }

      // 3. IGNORAR GRUPOS Y ESTADOS
      if (message.from.endsWith('@g.us') || message.from === 'status@broadcast') {
        // console.log(`[${new Date().toISOString()}] ⚠️ Mensaje de grupo o estado ignorado: ${message.from}`);
        return;
      }

      let contactNumber = message.from;
      const messageBody = message.body;

      // Resolver @lid (WhatsApp Business ID) al número real antes de filtrar (sin asumir que es el lead actual)
      if (contactNumber.includes('@lid')) {
        try {
          const contact = await message.getContact().catch(() => null);
          if (contact && contact.number) {
            contactNumber = `${contact.number.replace(/\D/g, '')}@c.us`;
          }
        } catch (e) {
          // Si falla getContact, /lead/is-campaign-lead resolverá el @lid contra el historial de mensajes en BD
        }
      }

      console.log(`📨 Mensaje recibido de ${contactNumber}: "${messageBody}"`);

      // 👑 COMANDOS DE ADMIN (#test, !test, prueba, #estado, !estado)
      const cleanContactPhone = contactNumber.replace('@c.us', '').replace(/\D/g, '');
      const trimmedBody = messageBody.trim().toLowerCase();

      // 🛡️ SEGURIDAD: Solo el administrador puede ejecutar comandos
      const isAdmin = cleanContactPhone.endsWith('1126642674') || cleanContactPhone.endsWith('5491126642674');
      const isTestCommand = trimmedBody.startsWith('#test') || trimmedBody.startsWith('!test') || trimmedBody === 'prueba';
      const isStatusCommand = trimmedBody.startsWith('#estado') || trimmedBody.startsWith('!estado') || trimmedBody === 'estado';

      if (isAdmin && (isTestCommand || isStatusCommand)) {
        if (isTestCommand) {
          console.log(`👑 [ADMIN COMMAND] Ejecutando comando de prueba IA solicitado por ${contactNumber}...`);
          await this.client.sendMessage(contactNumber, '🧪 *[PRUEBA IA EN PROCESO]*\nGenerando negocio simulado de Google Maps y redactando 4 mensajes con ChatGPT...');

          // Generar lead simulado aleatorio con auditoría de código web
          const mockLeads = [
            {
              name: 'Clínica Odontológica Recoleta',
              category: 'Consultorio odontológico',
              rating: 4.9,
              reviewCount: 84,
              location: 'Recoleta, CABA',
              website: 'https://odontorecoleta-ejemplo.com.ar',
              webAudit: {
                cms: 'WordPress',
                hasGA4: false,
                hasMetaPixel: false,
                hasWhatsAppWidget: true,
                insights: [
                  'Sitio desarrollado en WordPress',
                  'Sin Google Analytics 4 (No miden tráfico de búsqueda)',
                  'Sin Píxel de Meta/Facebook (No hacen remarketing en Instagram/FB)'
                ]
              }
            },
            {
              name: 'Estética & Kinesiología Palermo',
              category: 'Centro de estética y kinesiología',
              rating: 4.7,
              reviewCount: 42,
              location: 'Palermo, CABA',
              website: 'https://esteticapalermo-ejemplo.com',
              webAudit: {
                cms: 'Wix',
                hasGA4: true,
                hasMetaPixel: false,
                hasWhatsAppWidget: false,
                insights: [
                  'Sitio desarrollado en Wix',
                  'Sin botón flotante de WhatsApp directo en la web',
                  'Sin Píxel de Meta/Facebook para campañas'
                ]
              }
            },
            {
              name: 'Parrilla & Cervecería El Ombú',
              category: 'Restaurante y Parrilla',
              rating: 4.6,
              reviewCount: 156,
              location: 'Belgrano, CABA',
              website: 'http://elomburestaurante.com.ar',
              webAudit: {
                cms: 'Tiendanube',
                hasGA4: false,
                hasMetaPixel: false,
                hasWhatsAppWidget: true,
                insights: [
                  'Sitio desarrollado en Tiendanube',
                  'Sin Google Analytics 4',
                  'Sin Píxel de Meta instalado'
                ]
              }
            }
          ];
          const mockLead = mockLeads[Math.floor(Math.random() * mockLeads.length)];
          mockLead.phone = cleanContactPhone;

          if (this.aiGenerator) {
            const sequence = await this.aiGenerator.generatePersonalizedSequence(mockLead);
            for (let i = 0; i < sequence.length; i++) {
              await new Promise(r => setTimeout(r, 3000));
              await this.client.sendMessage(contactNumber, `📩 *[MENSAJE DE PRUEBA ${i + 1}/4 - ${mockLead.name}]*\n\n${sequence[i]}`);
            }
            await this.client.sendMessage(contactNumber, '🎉 *[PRUEBA FINALIZADA]* La secuencia de 4 mensajes de ChatGPT ha sido entregada.');
          }
          return;
        }

        if (isStatusCommand) {
          try {
            const qRes = await axios.get(`${this.backendUrl}/next`);
            const qInfo = qRes.data.queue || {};
            await this.client.sendMessage(contactNumber, `📊 *[ESTADO DE LA FLOTA]*\n\n• Instancia: ${this.instanceId}\n• Pendientes en cola: ${qInfo.pending || 0}\n• Total acumulado: ${qInfo.total || 0}`);
          } catch (err) {
            await this.client.sendMessage(contactNumber, `📊 Instancia: ${this.instanceId} activa.`);
          }
          return;
        }
      }

      // 🛡️ REGLA FUNDAMENTAL DE SEGURIDAD: VERIFICAR SI EL NÚMERO PERTENECE A UN LEAD CONTACTADO POR LA CAMPAÑA
      const cleanIncomingPhone = cleanContactPhone;
      let isCampaignLead = false;
      let isCurrentProcessingLead = false;

      // 1. Verificar si es el lead actualmente en procesamiento in-memory
      if (this.currentlyProcessingLead) {
        const currentPhone = this.currentlyProcessingLead.phone.replace(/\D/g, '');
        if (cleanIncomingPhone.length >= 8 && currentPhone.length >= 8 &&
            (cleanIncomingPhone === currentPhone || cleanIncomingPhone.endsWith(currentPhone.slice(-8)) || currentPhone.endsWith(cleanIncomingPhone.slice(-8)))) {
          isCampaignLead = true;
          isCurrentProcessingLead = true;
        }
      }

      // 2. Si no es el lead in-memory, consultar en BD con endpoint estricto si existe en Leads y recibió mensaje saliente
      if (!isCampaignLead) {
        try {
          const checkRes = await axios.get(`${this.backendUrl}/lead/is-campaign-lead`, {
            params: { phone: cleanIncomingPhone }
          });
          if (checkRes.data && checkRes.data.isCampaignLead === true) {
            isCampaignLead = true;
            if (checkRes.data.resolvedPhone) {
              contactNumber = `${checkRes.data.resolvedPhone}@c.us`;
              if (this.currentlyProcessingLead) {
                const currentPhone = this.currentlyProcessingLead.phone.replace(/\D/g, '');
                const resolvedClean = String(checkRes.data.resolvedPhone).replace(/\D/g, '');
                if (resolvedClean.length >= 8 && currentPhone.length >= 8 &&
                    (resolvedClean === currentPhone || resolvedClean.endsWith(currentPhone.slice(-8)) || currentPhone.endsWith(resolvedClean.slice(-8)))) {
                  isCurrentProcessingLead = true;
                }
              }
            }
          }
        } catch (err) {
          // Si falla la consulta, por seguridad NO consideramos que sea de la campaña
          isCampaignLead = false;
        }
      }

      // 🛑 SI NO ES UN LEAD DE LA CAMPAÑA AL QUE SE LE ENVIÓ MENSAJES -> IGNORAR COMPLETAMENTE
      if (!isCampaignLead) {
        console.log(`👤 [IGNORADO REGLA DE CAMPAÑA] Mensaje de ${contactNumber} (${cleanIncomingPhone}) no pertenece a un lead contactado por la campaña. Se omite respuesta.`);
        return;
      }

      // 🏷️ REGLA FUNDAMENTAL: CONTROL DE ETIQUETAS, PAUSA Y OPERADOR HUMANO (CRM & WhatsApp)
      // "A los que están etiquetados que no le responda, fijate de hacer un sistema utilizando la parte de chat para que se pueda manejar desde ahí"
      let isLabeledOrPaused = false;
      let labelReason = '';

      // A) Comprobar etiquetas en WhatsApp Web directamente
      try {
        if (this.client) {
          const waChat = await message.getChat().catch(() => null);
          if (waChat) {
            if (waChat.labels && Array.isArray(waChat.labels) && waChat.labels.length > 0) {
              isLabeledOrPaused = true;
              labelReason = `WhatsApp Label (${waChat.labels.length} etiquetas)`;
            } else if (typeof waChat.getLabels === 'function') {
              const waLabels = await waChat.getLabels().catch(() => []);
              if (waLabels && waLabels.length > 0) {
                isLabeledOrPaused = true;
                labelReason = `WhatsApp Label (${waLabels.map(l => l.name || l.id).join(', ')})`;
              }
            }
          }
        }
      } catch (waLabelErr) {
        // Silenciar
      }

      // B) Comprobar estado en CRM (MongoDB)
      let incomingLeadFromDb = null;
      try {
        const leadDbCheck = await axios.get(`${this.backendUrl}/lead/by-phone/${encodeURIComponent(contactNumber)}`).catch(() => null);
        if (leadDbCheck && leadDbCheck.data && leadDbCheck.data.lead) {
          const leadData = leadDbCheck.data.lead;
          incomingLeadFromDb = leadData;
          if (leadData.botPaused === true) {
            isLabeledOrPaused = true;
            labelReason = 'IA pausada manualmente desde el CRM';
          } else if (leadData.manualIntervention === true) {
            isLabeledOrPaused = true;
            labelReason = 'Intervención manual humana detectada';
          } else if (leadData.tags && Array.isArray(leadData.tags) && leadData.tags.length > 0) {
            isLabeledOrPaused = true;
            labelReason = `Etiqueta CRM: [${leadData.tags.join(', ')}]`;
          } else if (leadData.labels && Array.isArray(leadData.labels) && leadData.labels.length > 0) {
            isLabeledOrPaused = true;
            labelReason = `Etiqueta CRM: [${leadData.labels.join(', ')}]`;
          }
        }
      } catch (dbLabelErr) {
        // Silenciar
      }

      // 🛑 SI ESTÁ ETIQUETADO O PAUSADO -> NO RESPONDER CON IA
      if (isLabeledOrPaused) {
        console.log(`🏷️ [IGNORADO POR ETIQUETA / PAUSA] Contacto ${contactNumber} tiene regla activa: "${labelReason}". La IA NO responderá automáticamente.`);
        // SOLO abortar la secuencia en curso si el contacto etiquetado ES el mismo lead que estamos procesando ahora
        if (isCurrentProcessingLead) {
          this.abortCurrentSequence = true;
          if (this.currentlyProcessingLead) {
            this.currentlyProcessingLead.stopSending = true;
          }
        }
        return;
      }

      // 🛡️ FIX: Detectar respuesta del lead ACTUALMENTE en procesamiento (in-memory)
      if (this.currentlyProcessingLead && !this.currentlyProcessingLead.stopSending) {
        let resolvedNumber = contactNumber;
        if (contactNumber.includes('@lid')) {
          try {
            const contact = await message.getContact().catch(() => null);
            if (contact && contact.number) {
              resolvedNumber = contact.number + '@c.us';
            } else if (this.currentlyProcessingLead) {
              resolvedNumber = this.currentlyProcessingLead.phone;
            }
          } catch (e) {
            if (this.currentlyProcessingLead) resolvedNumber = this.currentlyProcessingLead.phone;
          }
        }
        const cleanIncoming = resolvedNumber.replace('@c.us', '').replace(/\D/g, '');
        const cleanCurrent = this.currentlyProcessingLead.phone.replace(/\D/g, '');
        if (cleanIncoming === cleanCurrent || cleanIncoming.endsWith(cleanCurrent) || cleanCurrent.endsWith(cleanIncoming)) {
          // 🤖 Verificar si es auto-reply ANTES de abortar la secuencia
          const isAutoReply = this.isQuickAutoReply(messageBody);

          // 🔧 FIX BUG-2: También detectar auto-reply por TIEMPO (respuesta < 15s después de nuestro primer mensaje)
          const timeSinceMsg1 = this.currentlyProcessingLead._msg1SentAt
            ? (Date.now() - this.currentlyProcessingLead._msg1SentAt) / 1000
            : 999;
          const isTimeBased = timeSinceMsg1 < 15;

          if (isAutoReply || isTimeBased) {
            this.currentlyProcessingLead.autoReplyCount = (this.currentlyProcessingLead.autoReplyCount || 0) + 1;
            console.log(`🤖 AUTO-REPLY #${this.currentlyProcessingLead.autoReplyCount} detectado del lead actual (${this.currentlyProcessingLead.lead.name}) — IGNORANDO, secuencia continúa`);
            console.log(`   📨 Contenido: "${messageBody.substring(0, 80)}..."`);
            console.log(`   📨 Detección: pattern=${isAutoReply}, tiempo=${timeSinceMsg1.toFixed(1)}s (umbral: 15s)`);
            // Guardar info para que la secuencia lo reconozca
            this.currentlyProcessingLead.autoReplyDetected = true;
            this.currentlyProcessingLead.autoReplyContent = messageBody;
            // NO abortar — es respuesta automática de WhatsApp Business, no humana
            return; // 🔧 FIX: Retornar aquí para no seguir procesando como respuesta normal
          } else {
            console.log(`🛑 RESPUESTA REAL DETECTADA del lead actual (${this.currentlyProcessingLead.lead.name})!`);
            console.log(`   📞 Número entrante: ${contactNumber} → resuelto: ${resolvedNumber}`);
            console.log(`   📞 Lead actual: ${this.currentlyProcessingLead.phone}`);
            console.log(`   ⏱️ Tiempo desde msg1: ${timeSinceMsg1.toFixed(1)}s (auto-replies previos: ${this.currentlyProcessingLead.autoReplyCount || 0})`);
            this.currentlyProcessingLead.stopSending = true;
            this.currentlyProcessingLead.respondedAt = new Date().toISOString();
            this.abortCurrentSequence = true;
          }
        }
      }

      // 🤖 Si ya detectamos que es auto-reply, no pasar por análisis
      if (this.isQuickAutoReply(messageBody)) {
        console.log(`🤖 Auto-reply ignorado en análisis: "${messageBody.substring(0, 60)}..."`);
        return;
      }

      // ✅ ANALIZAR RESPUESTA CON IA CONSOLIDADA (ChatGPT: filtra otros bots y estudia No Interesados reales)
      const activeLeadObj = (isCurrentProcessingLead ? this.currentlyProcessingLead?.lead : null) || incomingLeadFromDb;
      const leadName = activeLeadObj?.name || 'Cliente';
      const leadCategory = activeLeadObj?.category || 'General';

      // Calcular cuántos segundos tardó en responder después de nuestro mensaje saliente
      let responseDelaySeconds = null;
      if (isCurrentProcessingLead && this.currentlyProcessingLead?._msg1SentAt) {
        responseDelaySeconds = Math.max(0, Math.round((Date.now() - this.currentlyProcessingLead._msg1SentAt) / 1000));
      } else if (activeLeadObj?.lastMessageAt || activeLeadObj?.lastContactAt) {
        const refDate = new Date(activeLeadObj.lastMessageAt || activeLeadObj.lastContactAt).getTime();
        if (!isNaN(refDate) && refDate > 0) {
          responseDelaySeconds = Math.max(0, Math.round((Date.now() - refDate) / 1000));
        }
      }
      const messagesSentCount = activeLeadObj?.messagesSent || (isCurrentProcessingLead ? 1 : 4);

      const analysis = await this.responseAnalyzer.analyzeIncomingMessage(messageBody, leadName, leadCategory, {
        responseDelaySeconds,
        messagesSentCount
      });
      console.log(`🤖 [ANALIZADOR IA] Intención: ${analysis.intent.toUpperCase()} | Humano: ${analysis.isHumanReply !== false} (${(analysis.confidence * 100).toFixed(0)}%) - Razón: ${analysis.reason}`);

      // 🛑 SI CHATGPT DETECTA QUE ES AUTO-RESPUESTA DE WHATSAPP O DE OTRO BOT -> IGNORAR (No es respuesta humana posterior)
      if (analysis.isAutomatedOrOtherBot || analysis.intent === 'auto_reply' || analysis.intent === 'other_bot' || analysis.isHumanReply === false) {
        console.log(`🤖 [IGNORADO POR SER AUTO-RESPUESTA / OTRO BOT] "${leadName}" respondió con mensaje automatizado (${analysis.intent}): "${messageBody.slice(0, 80)}..." — No se marca como interesado ni no interesado.`);
        return;
      }

      // Abortar secuencia saliente SOLO si el usuario humano real que respondió es el lead actualmente en envío
      if (isCurrentProcessingLead) {
        this.abortCurrentSequence = true;
        if (this.currentlyProcessingLead) {
          this.currentlyProcessingLead.stopSending = true;
          this.currentlyProcessingLead.respondedAt = new Date().toISOString();
        }
      }

      // 1. Actualizar estado en base de datos en base al análisis de intención y estudio de No Interesados
      let backendStatus = 'interested';
      if (analysis.intent === 'rejection') {
        backendStatus = 'not_interested';
        console.log(`🧠 [ESTUDIO CHATGPT NO INTERESADO] "${leadName}" (${leadCategory}) | Categoría: ${analysis.rejectionCategory} | Delay: ${responseDelaySeconds !== null ? responseDelaySeconds + 's' : 'posterior'}`);
        console.log(`   📌 Diagnóstico: ${analysis.rejectionStudy || analysis.reason}`);
        if (analysis.improvementTip) {
          console.log(`   💡 Mejora sugerida: ${analysis.improvementTip}`);
        }
      } else if (analysis.intent === 'anger' || (analysis.angerScore && analysis.angerScore >= 6)) {
        backendStatus = 'discarded';
      } else if (analysis.intent === 'neutral') {
        backendStatus = 'manual_review';
      }

      // Resolver número limpio de teléfono
      let cleanPhoneNum = contactNumber.replace('@c.us', '').replace(/\D/g, '');

      try {
        await axios.put(`${this.backendUrl}/lead/by-phone/${encodeURIComponent(contactNumber)}`, {
          status: backendStatus,
          whatsappResponse: messageBody,
          rejectionReason: (analysis.intent === 'rejection' || analysis.intent === 'anger') ? analysis.reason : undefined,
          rejectionCategory: analysis.rejectionCategory || undefined,
          rejectionStudy: analysis.rejectionStudy || undefined,
          rejectionImprovementTip: analysis.improvementTip || undefined,
          responseDelaySeconds: responseDelaySeconds !== null ? responseDelaySeconds : undefined,
          isHumanDelayedReply: true,
          respondedAtMessageNumber: messagesSentCount,
          respondedToTemplate: true,
          aiIntent: analysis.intent,
          aiConfidence: analysis.confidence,
          aiReason: analysis.reason,
          angerScore: analysis.angerScore,
          interestScore: analysis.interestScore
        });
        console.log(`💾 Estado del Lead en CRM actualizado a: ${backendStatus} (Enojo: ${analysis.angerScore}/10, Interés: ${analysis.interestScore}/10)`);
      } catch (error) {
        console.error('Error actualizando lead status:', error.message);
      }

      // 🔔 NOTIFICAR VÍA WHATSAPP A 5491126642674 SI EL LEAD MOSTRÓ INTERÉS
      if (backendStatus === 'interested' || analysis.intent === 'interest' || analysis.intent === 'question' || (analysis.interestScore && analysis.interestScore >= 5)) {
        const alertTarget = '5491126642674@c.us';
        const alertMsg = `🚨 *¡NUEVO LEAD INTERESADO DETECTADO!* 🚀\n\n🏢 *Negocio:* ${leadName}\n📂 *Rubro:* ${leadCategory}\n📞 *Teléfono:* ${formatPhoneClean(cleanPhoneNum)}\n💬 *Mensaje:* "${messageBody}"\n\n📌 *Estado en CRM:* Interesado (Asesor notificado)`;
        
        try {
          if (this.client && this.client.info) {
            await this.client.sendMessage(alertTarget, alertMsg);
            console.log(`📲 [ALERTA] Notificación de cliente interesado enviada a ${alertTarget}`);
          }
        } catch (alertErr) {
          console.error(`⚠️ Error enviando alerta a ${alertTarget}:`, alertErr.message);
        }
      }

      // 🛑 MODO SOLO ENVÍO (D-35): DESACTIVAR TODAS LAS RESPUESTAS AUTOMÁTICAS
      // El bot NO responde a nadie automáticamente para evitar errores.
      // Toda respuesta a un lead es gestionada exclusivamente por un operador humano desde el CRM.
      const isAutoReplyEnabled = process.env.AUTO_REPLY_ENABLED === 'true';
      if (!isAutoReplyEnabled) {
        console.log(`🛑 [MODO SOLO ENVÍO ACTIVO] Mensaje de ${contactNumber} registrado en CRM (Estado: ${backendStatus}). NO se envía respuesta automática.`);
        return;
      }

      // 2. Responder si es necesario y hay una respuesta generada
      if (analysis.shouldRespond && analysis.reply) {
        const replyDelay = 5000 + Math.random() * 8000; // Delay humano de 5-13 segundos
        console.log(`⏳ Programando respuesta inteligente en ${(replyDelay/1000).toFixed(1)}s...`);
        setTimeout(async () => {
          try {
            await this.client.sendMessage(contactNumber, analysis.reply);
            console.log(`✅ Respuesta IA enviada a ${contactNumber}: "${analysis.reply}"`);

            // Guardar el mensaje enviado en la base de datos
            await axios.post(`${this.backendUrl}/messages`, {
              phone: cleanPhoneNum,
              content: analysis.reply,
              fromMe: true,
              timestamp: new Date(),
              instanceId: this.instanceId,
              type: 'text',
              metadata: {
                aiIntent: analysis.intent,
                angerScore: analysis.angerScore,
                interestScore: analysis.interestScore
              }
            }).catch(e => console.error('Error guardando mensaje en DB:', e.message));

          } catch (error) {
            console.error(`Error enviando respuesta inteligente:`, error.message);
          }
        }, replyDelay);
      }

      const phoneNumber = message.from; // Re-declare or use contactNumber consistently
      // console.log(`[${new Date().toISOString()}] 📨 Mensaje recibido de ${phoneNumber}: ${message.body}`); // This line is now redundant due to the new console.log above

      // 🎭 DEMO DENTAL - Verificar activación de demo
      if (this.checkDemoActivation(message)) {
        console.log(`[${new Date().toISOString()}] 🎭 Activando demo dental para ${phoneNumber}`);
        this.activateDemo(phoneNumber);

        // Enviar mensaje inicial de la demo
        const demoResponse = "🎭 **[DEMO ACTIVADA]**\n\n¡Hola! Soy el asistente virtual de Clínica Dental Recoleta 🦷\n\n¿Sos paciente ya de nuestra clínica o sos nuevo?\n\n💡 **Enviar \"Desactivar demo\" para desactivar**";

        try {
          await this.simulateTyping(phoneNumber);
          await this.client.sendMessage(phoneNumber, demoResponse);
          console.log(`[${new Date().toISOString()}] 🎭 Demo dental iniciado para ${phoneNumber}`);
        } catch (error) {
          console.error('❌ Error enviando mensaje inicial de demo:', error.message);
        }
        return;
      }

      // 🎭 DEMO DENTAL - Verificar si hay demo activa
      if (this.isDemoActivated(phoneNumber)) {
        console.log(`[${new Date().toISOString()}] 🎭 Procesando demo dental para ${phoneNumber}`);

        // Verificar si quiere desactivar la demo
        if (message.body.toLowerCase().includes('desactivar demo')) {
          this.deactivateDemo(phoneNumber);
          const deactivateResponse = "🎭 **Demo desactivada**\n\n¡Gracias por probar la demo! El sistema ha vuelto al funcionamiento normal.";
          try {
            await this.simulateTyping(phoneNumber);
            await this.client.sendMessage(phoneNumber, deactivateResponse);
            console.log(`[${new Date().toISOString()}] 🎭 Demo dental desactivada manualmente para ${phoneNumber}`);
          } catch (error) {
            console.error('❌ Error enviando mensaje de desactivación:', error.message);
          }
          return;
        }

        const demoResult = this.getDemoResponse(phoneNumber, message.body);
        if (demoResult && demoResult.response) {
          try {
            await this.simulateTyping(phoneNumber);
            await this.client.sendMessage(phoneNumber, demoResult.response);
            console.log(`[${new Date().toISOString()}] 🎭 Respuesta de demo enviada a ${phoneNumber}`);

            // Si la demo terminó, desactivar
            if (!demoResult.shouldContinue) {
              this.deactivateDemo(phoneNumber);
            }
          } catch (error) {
            console.error('❌ Error enviando respuesta de demo:', error.message);
          }
        }
        return; // No procesar como lead normal si está en demo
      }

      // 🔍 FLUJO NORMAL - Buscar lead asociado a este número
      const lead = await this.findLeadByPhone(phoneNumber);

      if (!lead) {
        console.log(`[${new Date().toISOString()}] ⚠️ No se encontró lead para ${phoneNumber} - IGNORANDO MENSAJE`);
        return; // No responder a números que no son leads
      }

      // Verificar que el lead esté en estado 'contacted' (ya le enviamos mensajes)
      if (lead.status !== 'contacted') {
        console.log(`[${new Date().toISOString()}] ⚠️ Lead ${lead.name} no está en estado 'contacted' - IGNORANDO MENSAJE`);
        return;
      }

      // 🎯 VERIFICAR SI ES RESPUESTA A SESIÓN DE VERIFICACIÓN
      const sessionConfirmation = this.whatsappChecker.confirmSession(phoneNumber);
      if (sessionConfirmation.success) {
        console.log(`[${new Date().toLocaleTimeString()}] ✅ Sesión de verificación confirmada para ${phoneNumber}`);
        return;
      }

      // 🔍 DEBUG: Loggear timestamp y mensaje
      console.log(`[${new Date().toLocaleTimeString()}] 📨 Mensaje de ${phoneNumber}: "${message.body.substring(0, 50)}..."`);

      // 🤖 DETECTAR AUTO-REPLY (Tiempo < 10s O Patrón de texto)
      const lastMsgTime = this.lastMessageTimestamps.get(phoneNumber);
      const timeDiff = lastMsgTime ? Date.now() - lastMsgTime : 999999;
      const isFastReply = timeDiff < 10000; // 10 segundos

      const autoReplyCheck = this.responseAnalyzer.isAutoResponse(message.body);

      // LOG DE DIAGNÓSTICO
      console.log(`   🔍 Auto-Reply Debug:
         - Último msg enviado: ${lastMsgTime ? new Date(lastMsgTime).toLocaleTimeString() : 'N/A'}
         - Tiempo transcurrido: ${(timeDiff / 1000).toFixed(1)}s (Umbral: 10s)
         - ¿Es veloz?: ${isFastReply ? 'SÍ' : 'NO'}
         - ¿Es patrón texto?: ${autoReplyCheck.isAutoResponse ? 'SÍ' : 'NO'} (${autoReplyCheck.reason || '-'})`);

      if (isFastReply || autoReplyCheck.isAutoResponse) {
        console.log(`[${new Date().toLocaleTimeString()}] 🤖 AUTO-RESPUESTA DETECTADA. Enviando pitch de bot...`);
        console.log(`   Razón: ${isFastReply ? `Respuesta rápida (${(timeDiff / 1000).toFixed(1)}s)` : 'Patrón de texto'}`);

        // Seleccionar mensaje de venta de bot de las plantillas avanzadas
        if (this.aiGenerator && this.aiGenerator.templateGenerator && this.aiGenerator.templateGenerator.respuestasBotAutomatico) {
          const botPitch = this.aiGenerator.templateGenerator.random(this.aiGenerator.templateGenerator.respuestasBotAutomatico);

          // Añadir delay humano antes de responder al bot
          await new Promise(resolve => setTimeout(resolve, 8000 + Math.random() * 5000));

          await this.client.sendMessage(message.from, botPitch);
          console.log(`📤 Enviado pitch de bot a ${phoneNumber}: "${botPitch}"`);
        }

        return; // Detener flujo para evitar loops
      }

      // 🛑 VERIFICAR SI ES RESPUESTA HUMANA DURANTE SECUENCIA
      const humanResponse = await this.whatsappChecker.handleUserResponse(phoneNumber, message, lead, phoneNumber);
      if (humanResponse && humanResponse.action === 'stop_sequence') {
        console.log(`🛑 Respuesta humana detectada - cortando secuencia automática para ${phoneNumber}`);

        // Trackear respuesta humana
        this.statsTracker.trackResponse(phoneNumber, 'human', message.body, humanResponse.responseTime);

        // Analizar la respuesta para determinar siguiente acción
        const response = this.analyzeResponse(message);
        if (response.type === 'interested' || response.type === 'services_request' ||
          response.type === 'not_interested' || response.type === 'neutral') {
          await this.sendAutoResponse(message, response);
        }

        return;
      }

      // Analizar respuesta del lead
      const response = this.analyzeResponse(message);

      // Actualizar lead con la respuesta
      await this.updateLeadResponse(lead.id, response, lead.name);

      // Enviar respuesta automática para diferentes tipos de respuestas
      if (response.type === 'interested' || response.type === 'services_request' ||
        response.type === 'not_interested' || response.type === 'neutral') {
        await this.sendAutoResponse(message, response);
      }

      // Notificar a Slack si está configurado
      if (this.slackWebhook) {
        await this.notifySlack(lead, response);
      }

    } catch (error) {
      console.error('❌ Error procesando mensaje entrante:', error.message);
    }
  }

  async findLeadByPhone(phoneNumber) {
    try {
      // 🛠️ FIX: Manejo de IDs de WhatsApp Business (@lid)
      if (phoneNumber.includes('@lid')) {
        console.log(`🔍 Detectado ID de WhatsApp Business (LID): ${phoneNumber}. Intentando resolver número real...`);
        try {
          const chat = await this.client.getChatById(phoneNumber);
          if (chat) {
            const contact = await chat.getContact();
            if (contact && contact.number) {
              console.log(`✅ LID resuelto a número: ${contact.number}`);
              phoneNumber = contact.number + '@c.us'; // Usar el número real estándar
            }
          }
        } catch (err) {
          console.warn(`⚠️ No se pudo resolver LID ${phoneNumber}:`, err.message);
          // Intentar continuar con el LID original por si acaso está guardado así (raro)
        }
      }

      // Limpiar número de teléfono (quitar @c.us y caracteres no numéricos)
      const cleanPhone = phoneNumber.replace('@c.us', '').replace(/\D/g, '');

      console.log(`🔍 Buscando lead para número: ${phoneNumber} (limpio: ${cleanPhone})`);

      // Buscar en el backend con diferentes formatos
      const searchQueries = [
        cleanPhone, // Número limpio
        cleanPhone.replace(/^549/, ''), // Sin prefijo 549
        cleanPhone.replace(/^54/, ''), // Sin prefijo 54
        phoneNumber.replace('@c.us', '') // Número original sin @c.us
      ];

      for (const query of searchQueries) {
        if (query.length < 8) continue; // Saltar números muy cortos

        // console.log(`🔍 Intentando búsqueda con: ${query}`);

        try {
          const response = await axios.get(`${this.backendUrl}/leads?search=${query}&limit=10`);

          if (response.data.success && response.data.leads.length > 0) {
            console.log(`✅ Lead encontrado: ${response.data.leads[0].name} (tel: ${response.data.leads[0].phone})`);
            return response.data.leads[0];
          }
        } catch (error) {
          // Silenciar errores de búsqueda repetitivos
          // console.log(`❌ Error en búsqueda con ${query}:`, error.message);
        }
      }

      console.log(`❌ No se encontró lead para ${phoneNumber}`);
      return null;

    } catch (error) {
      console.error('❌ Error buscando lead por teléfono:', error.message);
      return null;
    }
  }

  // 🔧 FIX BUG-3: Reordenado para detectar RECHAZO antes que INTERÉS
  analyzeResponse(message) {
    const body = message.body.toLowerCase();

    // ─── PASO 0: Detectar NEGACIÓN + palabras positivas (PRIORIDAD MÁXIMA) ───
    if (body.match(/\bno\b.*\b(interesa|interesado|interesados|quiero|queremos|necesito|necesitamos)\b/)) {
      return {
        type: 'not_interested',
        confidence: 0.95,
        keywords: ['negación + positivo'],
        message: body
      };
    }

    // ─── PASO 1: Verificar si contiene palabras clave de no interés ───
    const notInterestedKeywords = [
      'no me interesa', 'no estoy interesado', 'no gracias',
      'no quiero', 'no necesito', 'no estoy buscando',
      'no por ahora', 'no por el momento',
      'no tengo tiempo', 'no tengo presupuesto', 'no tengo dinero',
      'ya cuento', 'ya tengo', 'ya tengo proveedor', 'ya tengo alguien',
      'no estoy necesitando', 'no lo necesito', 'no lo requiero',
      'gracias pero no', 'gracias pero ya tengo',
      'no tengo interés', 'ya estoy cubierto', 'no estamos buscando'
    ];

    for (const keyword of notInterestedKeywords) {
      if (body.includes(keyword)) {
        return {
          type: 'not_interested',
          confidence: 0.8,
          keywords: [keyword],
          message: body
        };
      }
    }

    // ─── PASO 2: Verificar si pide servicios (prioridad alta) ───
    const servicesKeywords = [
      'servicios', 'servicio', 'qué hacen', 'que hacen', 'qué ofrecen', 'que ofrecen',
      'qué tienen', 'que tienen', 'qué más', 'que más', 'más servicios',
      'catálogo', 'catalogo', 'lista', 'todos los servicios',
      'cuáles son', 'cuales son', 'qué servicios', 'que servicios',
      'más info', 'mas info', 'más información', 'mas informacion',
      'detalles', 'más detalles', 'mas detalles',
      'qué incluye', 'que incluye', 'qué incluyen', 'que incluyen',
      'pack', 'paquete', 'oferta', 'ofertas', 'promoción', 'promocion'
    ];

    for (const keyword of servicesKeywords) {
      if (body.includes(keyword)) {
        return {
          type: 'services_request',
          confidence: 0.9,
          keywords: [keyword],
          message: body
        };
      }
    }

    // ─── PASO 3: Verificar si contiene palabras clave de interés ───
    const interestedKeywords = [
      'me interesa', 'cuéntame más',
      'precio', 'costos', 'cuánto cuesta', 'presupuesto', 'cotización',
      'sí', 'perfecto', 'genial', 'excelente',
      'cuando', 'cuándo', 'dónde', 'donde', 'cómo', 'como',
      'contacto', 'llamar', 'llamada', 'reunión', 'cita'
    ];

    for (const keyword of interestedKeywords) {
      if (body.includes(keyword)) {
        return {
          type: 'interested',
          confidence: 0.8,
          keywords: [keyword],
          message: body
        };
      }
    }

    // ─── PASO 4: Verificar si contiene palabras neutrales ───
    const neutralKeywords = [
      'gracias', 'grasias', 'gracia', 'ok', 'okay', 'perfecto',
      'entendido', 'claro', 'vale', 'bueno', 'bien'
    ];

    for (const keyword of neutralKeywords) {
      if (body.includes(keyword)) {
        return {
          type: 'neutral',
          confidence: 0.6,
          keywords: [keyword],
          message: body
        };
      }
    }

    // Si no coincide con ningún patrón, considerar como neutral
    return {
      type: 'neutral',
      confidence: 0.3,
      keywords: [],
      message: body
    };
  }

  // DEMO DENTAL - Sistema independiente
  isDemoActivated(phoneNumber) {
    return this.demoSessions.has(phoneNumber);
  }

  activateDemo(phoneNumber) {
    this.demoSessions.set(phoneNumber, {
      step: 0,
      data: {
        isPatient: null,
        specialty: null,
        contactSource: null,
        name: null,
        phone: null
      },
      startTime: Date.now()
    });
    console.log(`🎭 Demo dental activado para ${phoneNumber}`);
  }

  deactivateDemo(phoneNumber) {
    this.demoSessions.delete(phoneNumber);
    console.log(`🎭 Demo dental desactivado para ${phoneNumber}`);
  }

  getDemoResponse(phoneNumber, userMessage) {
    const session = this.demoSessions.get(phoneNumber);
    if (!session) return null;

    const message = userMessage.toLowerCase();
    let response = '';
    let shouldContinue = true;

    switch (session.step) {
      case 0: // Pregunta si es paciente
        if (message.includes('sí') || message.includes('si') || message.includes('paciente') || message.includes('cliente')) {
          session.data.isPatient = true;
          response = "¡Perfecto! ¿Para qué especialidad necesitás el turno?\n\n🦷 Ortodoncia\n🦷 Implantes\n🦷 Endodoncia\n🦷 Periodoncia\n🦷 Odontología general\n🦷 Blanqueamiento";
          session.step = 1;
        } else if (message.includes('no') || message.includes('nuevo')) {
          session.data.isPatient = false;
          response = "¡Bienvenido! ¿Para qué especialidad te gustaría consultar?\n\n🦷 Ortodoncia\n🦷 Implantes\n🦷 Endodoncia\n🦷 Periodoncia\n🦷 Odontología general\n🦷 Blanqueamiento";
          session.step = 1;
        } else {
          response = "No entendí bien. ¿Sos paciente ya de nuestra clínica o sos nuevo? Respondé con 'sí' o 'no' por favor.";
        }
        break;

      case 1: // Pregunta especialidad
        if (message.includes('ortodoncia') || message.includes('brackets') || message.includes('frenillos')) {
          session.data.specialty = 'ortodoncia';
          response = "Excelente elección. ¿A través de quién te contactaste con nosotros?\n\n📱 Instagram\n📱 Facebook\n📱 Google\n📱 Recomendación\n📱 Otro";
          session.step = 2;
        } else if (message.includes('implante') || message.includes('implantes')) {
          session.data.specialty = 'implantes';
          response = "Muy buena opción. ¿A través de quién te contactaste con nosotros?\n\n📱 Instagram\n📱 Facebook\n📱 Google\n📱 Recomendación\n📱 Otro";
          session.step = 2;
        } else if (message.includes('endodoncia') || message.includes('conducto')) {
          session.data.specialty = 'endodoncia';
          response = "Perfecto. ¿A través de quién te contactaste con nosotros?\n\n📱 Instagram\n📱 Facebook\n📱 Google\n📱 Recomendación\n📱 Otro";
          session.step = 2;
        } else if (message.includes('periodoncia') || message.includes('encía')) {
          session.data.specialty = 'periodoncia';
          response = "Muy bien. ¿A través de quién te contactaste con nosotros?\n\n📱 Instagram\n📱 Facebook\n📱 Google\n📱 Recomendación\n📱 Otro";
          session.step = 2;
        } else if (message.includes('general') || message.includes('limpieza') || message.includes('caries')) {
          session.data.specialty = 'general';
          response = "Excelente. ¿A través de quién te contactaste con nosotros?\n\n📱 Instagram\n📱 Facebook\n📱 Google\n📱 Recomendación\n📱 Otro";
          session.step = 2;
        } else if (message.includes('blanqueamiento') || message.includes('blanqueo')) {
          session.data.specialty = 'blanqueamiento';
          response = "Perfecto. ¿A través de quién te contactaste con nosotros?\n\n📱 Instagram\n📱 Facebook\n📱 Google\n📱 Recomendación\n📱 Otro";
          session.step = 2;
        } else {
          response = "No entendí la especialidad. Por favor elegí una:\n\n🦷 Ortodoncia\n🦷 Implantes\n🦷 Endodoncia\n🦷 Periodoncia\n🦷 Odontología general\n🦷 Blanqueamiento";
        }
        break;

      case 2: // Pregunta fuente de contacto
        if (message.includes('instagram') || message.includes('ig')) {
          session.data.contactSource = 'instagram';
          response = "¡Gracias! Ahora necesito algunos datos para agendar tu turno:\n\n¿Cuál es tu nombre completo?";
          session.step = 3;
        } else if (message.includes('facebook') || message.includes('fb')) {
          session.data.contactSource = 'facebook';
          response = "¡Gracias! Ahora necesito algunos datos para agendar tu turno:\n\n¿Cuál es tu nombre completo?";
          session.step = 3;
        } else if (message.includes('google') || message.includes('maps')) {
          session.data.contactSource = 'google';
          response = "¡Gracias! Ahora necesito algunos datos para agendar tu turno:\n\n¿Cuál es tu nombre completo?";
          session.step = 3;
        } else if (message.includes('recomendación') || message.includes('recomendacion') || message.includes('amigo')) {
          session.data.contactSource = 'recomendacion';
          response = "¡Gracias! Ahora necesito algunos datos para agendar tu turno:\n\n¿Cuál es tu nombre completo?";
          session.step = 3;
        } else {
          session.data.contactSource = 'otro';
          response = "¡Gracias! Ahora necesito algunos datos para agendar tu turno:\n\n¿Cuál es tu nombre completo?";
          session.step = 3;
        }
        break;

      case 3: // Pregunta nombre
        if (message.length > 2) {
          session.data.name = userMessage; // Guardar nombre original
          response = `¡Perfecto ${session.data.name}! ¿Cuál es tu número de teléfono para confirmar el turno?`;
          session.step = 4;
        } else {
          response = "Por favor, escribí tu nombre completo para poder agendar tu turno correctamente.";
        }
        break;

      case 4: // Pregunta teléfono
        if (message.includes('11') || message.includes('15') || message.length >= 8) {
          session.data.phone = userMessage;
          response = `¡Excelente ${session.data.name}! Te cuento nuestros horarios y precios:\n\n🕐 **Horarios de atención:**\nLunes a Viernes: 9:00 - 18:00\nSábados: 9:00 - 13:00\n\n💰 **Precios aproximados:**\n🦷 Ortodoncia: desde $150.000\n🦷 Implantes: desde $300.000\n🦷 Endodoncia: desde $80.000\n🦷 Periodoncia: desde $60.000\n🦷 Limpieza: $15.000\n🦷 Blanqueamiento: $25.000\n\n📍 **Ubicación:** Av. Santa Fe 1234, Recoleta\n\n¿Te gustaría agendar tu turno para esta semana?`;
          session.step = 5;
        } else {
          response = "Por favor, escribí tu número de teléfono completo para poder contactarte.";
        }
        break;

      case 5: // Confirmación final
        if (message.includes('sí') || message.includes('si') || message.includes('agendar') || message.includes('turno')) {
          response = `¡Perfecto ${session.data.name}! 🎉\n\nTu turno está confirmado para ${session.data.specialty}.\n\n📅 **Próximos turnos disponibles:**\nMartes 18/7: 10:00, 14:00, 16:00\nMiércoles 19/7: 9:00, 11:00, 15:00\nJueves 20/7: 10:00, 13:00, 17:00\n\n¿Cuál horario te queda mejor?`;
          session.step = 6;
        } else if (message.includes('no') || message.includes('después') || message.includes('despues')) {
          response = "No hay problema. Te guardamos la información y cuando quieras agendar nos escribís. ¡Gracias por tu interés! 😊";
          this.deactivateDemo(phoneNumber);
          shouldContinue = false;
        } else {
          response = "No entendí bien. ¿Te gustaría agendar tu turno para esta semana? Respondé con 'sí' o 'no' por favor.";
        }
        break;

      case 6: // Selección de horario
        if (message.includes('10') || message.includes('martes')) {
          response = `¡Excelente elección! Tu turno está confirmado para el **Martes 18/7 a las 10:00**.\n\n📋 **Recordá traer:**\n• DNI\n• Obra social (si tenés)\n• Estudios previos (si tenés)\n\n📍 **Dirección:** Av. Santa Fe 1234, Recoleta\n🚇 **Subte:** Línea D - Estación Callao\n\n¿Necesitás que te envíe la ubicación por Maps?`;
          this.deactivateDemo(phoneNumber);
          shouldContinue = false;
        } else if (message.includes('14') || message.includes('16')) {
          response = `¡Perfecto! Tu turno está confirmado para el **Martes 18/7 a las ${message.includes('14') ? '14:00' : '16:00'}**.\n\n📋 **Recordá traer:**\n• DNI\n• Obra social (si tenés)\n• Estudios previos (si tenés)\n\n📍 **Dirección:** Av. Santa Fe 1234, Recoleta\n🚇 **Subte:** Línea D - Estación Callao\n\n¿Necesitás que te envíe la ubicación por Maps?`;
          this.deactivateDemo(phoneNumber);
          shouldContinue = false;
        } else if (message.includes('9') || message.includes('11') || message.includes('15') || message.includes('miércoles') || message.includes('miercoles')) {
          response = `¡Genial! Tu turno está confirmado para el **Miércoles 19/7**.\n\n📋 **Recordá traer:**\n• DNI\n• Obra social (si tenés)\n• Estudios previos (si tenés)\n\n📍 **Dirección:** Av. Santa Fe 1234, Recoleta\n🚇 **Subte:** Línea D - Estación Callao\n\n¿Necesitás que te envíe la ubicación por Maps?`;
          this.deactivateDemo(phoneNumber);
          shouldContinue = false;
        } else if (message.includes('13') || message.includes('17') || message.includes('jueves')) {
          response = `¡Perfecto! Tu turno está confirmado para el **Jueves 20/7**.\n\n📋 **Recordá traer:**\n• DNI\n• Obra social (si tenés)\n• Estudios previos (si tenés)\n\n📍 **Dirección:** Av. Santa Fe 1234, Recoleta\n🚇 **Subte:** Línea D - Estación Callao\n\n¿Necesitás que te envíe la ubicación por Maps?`;
          this.deactivateDemo(phoneNumber);
          shouldContinue = false;
        } else {
          response = "Por favor elegí un horario disponible:\n\nMartes 18/7: 10:00, 14:00, 16:00\nMiércoles 19/7: 9:00, 11:00, 15:00\nJueves 20/7: 10:00, 13:00, 17:00";
        }
        break;

      default:
        response = "Gracias por tu interés. Para más información visitá nuestra web o escribinos nuevamente.";
        this.deactivateDemo(phoneNumber);
        shouldContinue = false;
    }

    return { response, shouldContinue };
  }

  checkDemoActivation(message) {
    const body = message.body.toLowerCase();
    const demoKeywords = [
      'dental recoleta demo',
      'demo dental',
      'recoleta demo',
      'demo recoleta',
      'dental demo',
      'demo odontologia',
      'odontologia demo'
    ];

    for (const keyword of demoKeywords) {
      if (body.includes(keyword)) {
        return true;
      }
    }
    return false;
  }

  async sendAutoResponse(message, response) {
    if (process.env.AUTO_REPLY_ENABLED !== 'true') {
      console.log(`🛑 [MODO SOLO ENVÍO] sendAutoResponse omitido para ${message.from}.`);
      return;
    }

    let autoResponse = '';

    switch (response.type) {
      case 'interested':
        autoResponse = '¡Excelente! 😊 Te envío más información por privado. ¿En qué horario prefieres que te contacte?';
        break;
      case 'services_request':
        // Obtener mensaje de servicios (índice 6 - último mensaje)
        const servicesMessage = this.getServicesMessage();
        autoResponse = servicesMessage;
        break;
      case 'not_interested':
        // Respuestas variadas para "no gracias"
        const notInterestedResponses = [
          'Gracias a usted por su respuesta 😊 ¡Que tenga un excelente día!',
          'Perfecto, gracias por su tiempo. ¡Que tenga un muy buen día! 😊',
          'Entiendo perfectamente. Gracias por su respuesta. ¡Que tenga un excelente día! 😊',
          'Gracias por su tiempo. ¡Que tenga un muy buen día! 😊',
          'Perfecto, gracias por su respuesta. ¡Que tenga un excelente día! 😊',
          'Gracias a usted por su tiempo. ¡Que tenga un muy buen día! 😊',
          'Entiendo, gracias por su respuesta. ¡Que tenga un excelente día! 😊',
          'Perfecto, gracias por su tiempo. ¡Que tenga un muy buen día! 😊'
        ];
        autoResponse = notInterestedResponses[Math.floor(Math.random() * notInterestedResponses.length)];
        break;
      case 'neutral':
        // Respuestas para mensajes neutrales como "gracias"
        const neutralResponses = [
          '¡De nada! 😊 ¡Que tenga un excelente día!',
          '¡Por nada! 😊 ¡Que tenga un muy buen día!',
          '¡Un placer! 😊 ¡Que tenga un excelente día!',
          '¡De nada! 😊 ¡Que tenga un muy buen día!',
          '¡Por nada! 😊 ¡Que tenga un excelente día!',
          '¡Un placer! 😊 ¡Que tenga un muy buen día!'
        ];
        autoResponse = neutralResponses[Math.floor(Math.random() * neutralResponses.length)];
        break;
      default:
        // No enviar respuesta automática para otros tipos
        return;
    }

    try {
      // Simular que está escribiendo
      await this.simulateTyping(message.from);

      // Enviar respuesta
      await this.client.sendMessage(message.from, autoResponse);
      console.log(`📤 Respuesta automática enviada a ${message.from}: ${autoResponse}`);

    } catch (error) {
      console.error('❌ Error enviando respuesta automática:', error.message);
    }
  }

  async updateLeadStatus(leadId, status, leadName = null, extraData = {}) {
    try {
      await axios.put(`${this.backendUrl}/lead/${leadId}/status`, {
        status: status,
        contactedByNumber: this.connectedNumber,
        contactedByInstance: this.instanceId,
        ...extraData
      });
      const displayName = leadName || leadId;
      console.log(`✅ Estado actualizado a '${status}' para lead ${displayName}`);
    } catch (error) {
      console.error(`❌ Error actualizando estado '${status}' para lead:`, error.message);
    }
  }

  async emitMetrics() {
    if (!this.isReady || !this.client) return;
    try {
      // 1. Obtener batería
      let battery = { level: 100, plugged: true };
      try {
        battery = await this.client.getBatteryStatus();
      } catch (err) {
        // Silencioso
      }

      // 2. Obtener cuotas/limites
      let limits = { processed: 0, max: 50 };
      if (this.rateLimiter) {
        const stats = await this.rateLimiter.getStats();
        limits.processed = stats.leadsProcessed || 0;
        limits.max = stats.currentDayLimit || 50;
      }

      // 3. Obtener estado de sueño/espera
      let statusInfo = { sleepMode: false, nextAvailable: null, outsideHours: false };
      if (this.rateLimiter) {
        const now = Date.now();
        const nextAvailable = this.rateLimiter.nextAvailableTime || now;
        statusInfo.nextAvailable = new Date(nextAvailable).toISOString();
        statusInfo.sleepMode = nextAvailable > now;
        statusInfo.outsideHours = this.rateLimiter.outsideBusinessHours || false;
      }

      this.socket.emit('bot_metrics', {
        instanceId: this.instanceId,
        battery,
        limits,
        statusInfo,
        timestamp: new Date().toISOString()
      });
    } catch (e) {
      // Silencioso para no ensuciar consola
    }
  }

  /**
   * 💾 Guardar mensaje en el backend (Persistencia completa)
   */
  async saveMessageToBackend(msg) {
    try {
      if (msg.from === 'status@broadcast' || msg.to === 'status@broadcast') return;
      
      let rawJid = msg.fromMe ? msg.to : msg.from;
      let rawPhone = rawJid ? rawJid.split('@')[0].replace(/\D/g, '') : '';
      if (!rawPhone || rawPhone.length < 5) return;

      let resolvedPhone = rawPhone;
      let resolvedLeadName = null;
      let resolvedLeadId = null;

      // 🛠️ RESOLUCIÓN DE LIDs DE WHATSAPP BUSINESS (@lid o IDs numéricos largos de 14-16 dígitos)
      const isLid = (rawJid && rawJid.includes('@lid')) || (rawPhone.length >= 14 && !rawPhone.startsWith('54'));

      if (isLid) {
        // A) Intentar asociar con el lead actualmente en procesamiento in-memory
        if (this.currentlyProcessingLead) {
          resolvedPhone = this.currentlyProcessingLead.phone.replace(/\D/g, '');
          resolvedLeadName = this.currentlyProcessingLead.name;
          resolvedLeadId = this.currentlyProcessingLead.id;
        }

        // B) Resolver número real vía Puppeteer Contact API
        if (!resolvedLeadName || resolvedPhone === rawPhone) {
          try {
            const contact = await msg.getContact().catch(() => null);
            if (contact && contact.number) {
              resolvedPhone = contact.number.replace(/\D/g, '');
            } else {
              const chat = await msg.getChat().catch(() => null);
              if (chat && chat.getContact) {
                const c = await chat.getContact().catch(() => null);
                if (c && c.number) resolvedPhone = c.number.replace(/\D/g, '');
              }
            }
          } catch (e) {}
        }
      }

      // C) Si aún no tenemos leadName, consultar backend por resolvedPhone
      if (!resolvedLeadName && resolvedPhone) {
        try {
          const leadRes = await axios.get(`${this.backendUrl}/lead/by-phone/${encodeURIComponent(resolvedPhone)}`).catch(() => null);
          if (leadRes && leadRes.data && leadRes.data.lead) {
            resolvedLeadName = leadRes.data.lead.name || leadRes.data.lead.businessName;
            resolvedLeadId = leadRes.data.lead._id;
          }
        } catch (e) {}
      }

      await axios.post(`${this.backendUrl}/messages`, {
        phone: resolvedPhone,
        leadId: resolvedLeadId,
        leadName: resolvedLeadName,
        content: msg.body || `[Archivo: ${msg.type}]`,
        fromMe: msg.fromMe === true,
        direction: msg.fromMe === true ? 'outbound' : 'inbound',
        status: msg.fromMe === true ? 'sent' : 'received',
        type: msg.type || 'text',
        sentAt: new Date(msg.timestamp * 1000),
        whatsappMessageId: msg.id._serialized,
        instanceId: this.instanceId,
        sentFromNumber: this.connectedNumber,
        metadata: {
          fromMe: msg.fromMe === true,
          direction: msg.fromMe === true ? 'outbound' : 'inbound',
          originalJid: rawJid,
          device: msg.deviceType
        }
      });
    } catch (e) {
      // Silencioso para no afectar flujo principal
    }
  }

  /**
   * 🔄 Sincronizar historial de un lead específico
   */
  async syncLeadHistory(whatsappFormat, leadName = '') {
    try {
      console.log(`🔄 Sincronizando historial de ${leadName} (${whatsappFormat})...`);
      const chat = await this.client.getChatById(whatsappFormat);
      if (!chat) return;

      const messages = await chat.fetchMessages({ limit: 20 });
      let syncedCount = 0;

      for (const msg of messages) {
        if (msg.type === 'chat' || msg.type === 'image') {
          try {
            const phone = msg.fromMe ? msg.to.split('@')[0] : msg.from.split('@')[0];
            const res = await axios.post(`${this.backendUrl}/messages`, {
              phone: phone,
              leadName: leadName || phone,
              content: msg.body || `[${msg.type}]`,
              fromMe: msg.fromMe,
              type: msg.type,
              sentAt: new Date(msg.timestamp * 1000),
              whatsappMessageId: msg.id._serialized,
              instanceId: this.instanceId,
              sentFromNumber: this.connectedNumber
            });
            if (res.data.success && !res.data.isDuplicate) syncedCount++;
          } catch (e) { }
        }
      }
      console.log(`✅ Historial sincronizado: ${syncedCount} mensajes nuevos para ${leadName}`);
    } catch (e) {
      console.warn(`⚠️ Error sincronizando historial de ${whatsappFormat}: ${e.message}`);
    }
  }

  async updateLeadResponse(leadId, response, leadName = null) {
    try {
      await axios.put(`${this.backendUrl}/lead/${leadId}/status`, {
        whatsappResponse: response,
        respondedToTemplate: true
      });
      const displayName = leadName || leadId;
      console.log(`✅ Respuesta actualizada para lead ${displayName}: ${response}`);
    } catch (error) {
      console.error('❌ Error actualizando respuesta del lead:', error.message);
    }
  }

  async notifySlack(lead, response) {
    if (!this.slackWebhook) {
      console.log('⚠️ Slack webhook no configurado');
      return;
    }

    try {
      const message = {
        text: '🎉 ¡Nuevo lead interesado!',
        attachments: [{
          color: 'good',
          fields: [
            {
              title: 'Nombre',
              value: lead.name,
              short: true
            },
            {
              title: 'Teléfono',
              value: lead.phone || 'No disponible',
              short: true
            },
            {
              title: 'Categoría',
              value: lead.category || 'No especificada',
              short: true
            },
            {
              title: 'Respuesta',
              value: response.type === 'interested' ? 'Positiva 😊' : 'Neutral',
              short: true
            }
          ],
          footer: 'GMaps Leads Bot',
          ts: Math.floor(Date.now() / 1000)
        }]
      };

      await axios.post(this.slackWebhook, message);
      console.log('✅ Notificación enviada a Slack');

    } catch (error) {
      console.error('❌ Error enviando notificación a Slack:', error.message);
    }
  }

  async validateAndFormatPhone(phone) {
    const validation = phoneValidator.cleanAndFormatArgentinianNumber(phone);
    if (!validation.valid) {
      console.log(`❌ Teléfono inválido: ${phone} - Motivo: ${validation.error}`);
      return { valid: false, formatted: null, whatsappFormat: null, error: validation.error };
    }

    // Crear formato para WhatsApp Web: [numero]@c.us
    const whatsappFormat = `${validation.formatted}@c.us`;

    console.log(`✅ Teléfono validado y formateado: ${validation.formatted}`);
    console.log(`📱 Formato WhatsApp: ${whatsappFormat}`);

    return {
      valid: true,
      formatted: validation.formatted,
      whatsappFormat: whatsappFormat
    };
  }

  /**
   * Verificar sesiones completadas y enviar mensajes 3-8
   */
  async checkCompletedSessions() {
    // Evitar envío simultáneo de mensajes
    if (this.isSendingMessages) {
      console.log(`⚠️ Ya se están enviando mensajes - saltando checkCompletedSessions`);
      return;
    }

    // Evitar ejecución si el bot está procesando leads
    if (this.isProcessing) {
      console.log(`⚠️ Bot está procesando leads - saltando checkCompletedSessions`);
      return;
    }

    try {
      // Obtener todas las sesiones activas del WhatsAppChecker
      const activeSessions = this.whatsappChecker.verificationSessions;

      for (const [sessionId, session] of activeSessions) {
        if (session.status === 'active' && session.bothMessagesDelivered && !session.messages3to8Sent) {
          console.log(`✅ Sesión completa detectada para ${session.phoneNumber} - verificando antes de enviar`);

          // Marcar que se van a enviar los mensajes 3-8 para evitar duplicados
          session.messages3to8Sent = true;

          // Buscar el lead correspondiente
          const response = await axios.get(`${this.backendUrl}/leads?search=${session.phoneNumber}&limit=1`);
          if (response.data.success && response.data.leads.length > 0) {
            const lead = response.data.leads[0];

            // Verificar que el lead no esté ya marcado como contacted y que no se hayan enviado mensajes 3-8
            if (lead.status !== 'contacted' || !lead.messages3to8Sent) {
              // Verificar mensajes ya enviados en el chat antes de enviar
              const sentMessages = await this.getSentMessagesFromChat(`${session.phoneNumber}@c.us`);
              console.log(`🔍 Verificando mensajes ya enviados para ${lead.name}: ${sentMessages.length} mensajes encontrados`);

              // Verificar si ya se enviaron mensajes 3-8 basándose en el contenido del chat
              let messagesAlreadySent = 0;
              let specificMessagesSent = {
                message3: false,
                message4: false,
                message5: false,
                message6: false,
                message7: false,
                message8: false
              };

              for (let i = 2; i < this.messageSequences.length; i++) {
                if (await this.isMessageAlreadySent(i, sentMessages)) {
                  messagesAlreadySent++;
                  specificMessagesSent[`message${i + 1}`] = true;
                }
              }

              console.log(`📊 Mensajes ya enviados: ${messagesAlreadySent}/6`, specificMessagesSent);

              if (messagesAlreadySent >= 3) { // Si ya se enviaron al menos 3 mensajes de la secuencia 3-8
                console.log(`⚠️ Ya se enviaron ${messagesAlreadySent} mensajes de la secuencia 3-8 para ${lead.name} - saltando`);
                // Marcar como enviados en la base de datos
                try {
                  await axios.put(`${this.backendUrl}/lead/${lead.id}/status`, {
                    messages3to8Sent: true
                  });
                } catch (error) {
                  console.error('Error marcando mensajes 3-8 como enviados:', error.message);
                }
              } else {
                console.log(`📤 Enviando ${6 - messagesAlreadySent} mensajes restantes para ${lead.name}`);
                // Enviar mensajes 3-8 - verificará automáticamente cuáles ya fueron enviados
                await this.sendRemainingSequence(lead, `${session.phoneNumber}@c.us`, 2);
                this.statsTracker.trackLead(lead, 'valid', { method: 'verification_session', messagesSent: 8 });
                await this.updateLeadStatus(lead.id, 'contacted', lead.name);

                console.log(`✅ Mensajes 3-8 enviados para ${lead.name}`);
              }
            } else {
              console.log(`⚠️ Lead ${lead.name} ya está marcado como contacted y mensajes 3-8 enviados - saltando`);
            }
          } else {
            console.log(`⚠️ No se encontró lead para ${session.phoneNumber}`);
          }

          // Eliminar sesión después de enviar mensajes
          this.whatsappChecker.verificationSessions.delete(sessionId);
        }
      }
    } catch (error) {
      console.error('❌ Error verificando sesiones completadas:', error.message);
    }
  }

  // Función para verificar si ya existe conversación en WhatsApp
  async checkWhatsAppConversation(phoneNumber) {
    try {
      // Verificar si el número está registrado en WhatsApp
      const isRegistered = await this.client.isRegisteredUser(phoneNumber);
      if (!isRegistered) {
        console.log(`❌ Número ${phoneNumber} no está registrado en WhatsApp`);
        return { hasConversation: false, reason: 'not_registered' };
      }

      // Buscar chat existente
      const chat = await this.client.getChatById(phoneNumber);
      if (!chat) {
        console.log(`✅ No hay conversación previa con ${phoneNumber}`);
        return { hasConversation: false, reason: 'no_conversation' };
      }

      // Verificar si hay mensajes en el chat
      const messages = await chat.fetchMessages({ limit: 1 });
      if (messages.length === 0) {
        console.log(`✅ Chat vacío con ${phoneNumber}`);
        return { hasConversation: false, reason: 'empty_chat' };
      }

      console.log(`⚠️ Ya existe conversación con ${phoneNumber} (${messages.length} mensajes)`);
      return { hasConversation: true, reason: 'existing_conversation', messageCount: messages.length };

    } catch (error) {
      console.log(`❌ Error verificando conversación con ${phoneNumber}: ${error.message}`);
      // En caso de error, asumir que no hay conversación para ser seguro
      return { hasConversation: false, reason: 'error_checking', error: error.message };
    }
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Método para detener el bot
  async stop() {
    console.log('🛑 Deteniendo WhatsApp Bot...');
    if (this.client) {
      try {
        await this.client.destroy();
      } catch (error) {
        console.error('⚠️ Error al cerrar el cliente de WhatsApp:', error.message);
      }
    }
    process.exit(0);
  }

  /**
   * Obtener mensajes ya enviados desde el chat de WhatsApp
   */
  async getSentMessagesFromChat(whatsappFormat) {
    try {
      const chat = await this.client.getChatById(whatsappFormat);
      if (!chat) {
        console.log(`❌ No se pudo obtener chat para ${whatsappFormat}`);
        return [];
      }

      // Obtener los últimos 20 mensajes del chat
      const messages = await chat.fetchMessages({ limit: 20 });

      // Filtrar solo mensajes enviados por nosotros
      const sentMessages = messages.filter(msg => msg.fromMe);

      console.log(`📱 Encontrados ${sentMessages.length} mensajes enviados en el chat`);
      return sentMessages;

    } catch (error) {
      console.error(`❌ Error obteniendo mensajes del chat: ${error.message}`);
      return [];
    }
  }

  /**
   * Verificar si un mensaje específico ya fue enviado comparando con las variaciones
   */
  async isMessageAlreadySent(messageIndex, sentMessages) {
    if (!sentMessages || sentMessages.length === 0) {
      return false;
    }

    // Obtener todas las variaciones del mensaje
    const messageVariations = this.messageSequences[messageIndex];
    if (!messageVariations) {
      return false;
    }

    // Comparar cada mensaje enviado con las variaciones
    for (const sentMessage of sentMessages) {
      const sentContent = sentMessage.body.toLowerCase().trim();

      // DETECCIÓN ESPECÍFICA POR TIPO DE MENSAJE

      // Mensaje 1 (Saludo) - Detectar por palabras clave
      if (messageIndex === 0) {
        if (sentContent.includes('hola') && sentContent.includes('juan cruz') && sentContent.includes('nexte')) {
          console.log(`✅ Mensaje 1 ya enviado (detectado por saludo con Juan Cruz)`);
          return true;
        }
        if (sentContent.includes('buen día') && sentContent.includes('juan cruz') && sentContent.includes('nexte')) {
          console.log(`✅ Mensaje 1 ya enviado (detectado por saludo con Juan Cruz)`);
          return true;
        }
      }

      // Mensaje 2 (Presentación) - Detectar por palabras clave específicas
      if (messageIndex === 1) {
        // Detectar cualquier mensaje que contenga las palabras clave de presentación
        const presentationKeywords = [
          'nexte marketing',
          'llevamos 10 años',
          'tenemos 10 años',
          '2015-2025',
          '2015-2026',
          'potenciando marcas',
          'empresas en 5 países',
          'estudio freelance',
          'boutique de growth',
          'especialistas multidisciplinarios'
        ];

        let keywordMatches = 0;
        for (const keyword of presentationKeywords) {
          if (sentContent.includes(keyword)) {
            keywordMatches++;
          }
        }

        // Si tiene al menos 4 palabras clave de presentación, es el mensaje 2
        if (keywordMatches >= 4) {
          console.log(`✅ Mensaje 2 ya enviado (detectado por ${keywordMatches} palabras clave de presentación)`);
          return true;
        }

        // DETECCIÓN ADICIONAL: Verificar si contiene la estructura típica del mensaje 2
        const hasNexteMarketing = sentContent.includes('nexte marketing');
        const hasYears = sentContent.includes('10 años') || sentContent.includes('2015-2025') || sentContent.includes('2015-2026');
        const hasGrowth = sentContent.includes('growth') || sentContent.includes('especialistas');

        if (hasNexteMarketing && hasYears && hasGrowth) {
          console.log(`✅ Mensaje 2 ya enviado (detectado por estructura típica)`);
          return true;
        }

        // DETECCIÓN POR LONGITUD Y CONTENIDO ESPECÍFICO
        if (sentContent.length > 100 && sentContent.includes('nexte marketing') && sentContent.includes('años')) {
          console.log(`✅ Mensaje 2 ya enviado (detectado por longitud y contenido)`);
          return true;
        }
      }

      // Mensaje 3 (Sitio web $150.000) - Detectar por precio
      if (messageIndex === 2) {
        if (sentContent.includes('$150.000') || sentContent.includes('150.000')) {
          console.log(`✅ Mensaje 3 ya enviado (detectado por precio $150.000)`);
          return true;
        }
        if (sentContent.includes('sitio web completo') && sentContent.includes('diseño personalizado')) {
          console.log(`✅ Mensaje 3 ya enviado (detectado por descripción de sitio web)`);
          return true;
        }
      }

      // Mensaje 4 (Sitio web $500.000) - Detectar por precio
      if (messageIndex === 3) {
        if (sentContent.includes('$500.000') || sentContent.includes('500.000')) {
          console.log(`✅ Mensaje 4 ya enviado (detectado por precio $500.000)`);
          return true;
        }
        if (sentContent.includes('sitio web premium') && sentContent.includes('diseño exclusivo')) {
          console.log(`✅ Mensaje 4 ya enviado (detectado por descripción de sitio premium)`);
          return true;
        }
      }

      // Mensaje 5 (Pack 360°) - Detectar por Pack 360°
      if (messageIndex === 4) {
        if (sentContent.includes('pack 360°') || sentContent.includes('pack 360')) {
          console.log(`✅ Mensaje 5 ya enviado (detectado por Pack 360°)`);
          return true;
        }
        if (sentContent.includes('odontólogos') && sentContent.includes('chatbot dental')) {
          console.log(`✅ Mensaje 5 ya enviado (detectado por servicios odontológicos)`);
          return true;
        }
      }

      // Mensaje 6 (Servicios específicos) - Detectar por servicios
      if (messageIndex === 5) {
        if (sentContent.includes('publicidad para google') || sentContent.includes('manejo de redes sociales')) {
          console.log(`✅ Mensaje 6 ya enviado (detectado por servicios específicos)`);
          return true;
        }
      }

      // Mensaje 7 (Website) - Detectar por URL
      if (messageIndex === 6) {
        if (sentContent.includes('nextemarketing.com') || sentContent.includes('visitá')) {
          console.log(`✅ Mensaje 7 ya enviado (detectado por URL del website)`);
          return true;
        }
      }

      // Mensaje 8 (Cierre) - Detectar por cierre
      if (messageIndex === 7) {
        if (sentContent.includes('cualquier consulta') || sentContent.includes('estoy disponible')) {
          console.log(`✅ Mensaje 8 ya enviado (detectado por mensaje de cierre)`);
          return true;
        }
      }

      // COMPARACIÓN POR SIMILITUD CON VARIACIONES (más estricta)
      for (const variation of messageVariations) {
        const variationContent = variation.toLowerCase().trim();

        // Comparación exacta
        if (sentContent === variationContent) {
          console.log(`✅ Mensaje ${messageIndex + 1} ya enviado (variación exacta encontrada)`);
          return true;
        }

        // Comparación por similitud (más estricta - 85%)
        const similarity = this.calculateSimilarity(sentContent, variationContent);
        if (similarity > 0.85) {
          console.log(`✅ Mensaje ${messageIndex + 1} ya enviado (similitud alta: ${similarity.toFixed(2)})`);
          return true;
        }

        // Comparación por longitud y palabras clave
        const sentWords = sentContent.split(' ').filter(word => word.length > 3);
        const variationWords = variationContent.split(' ').filter(word => word.length > 3);

        let commonWords = 0;
        for (const sentWord of sentWords) {
          if (variationWords.includes(sentWord)) {
            commonWords++;
          }
        }

        const wordSimilarity = commonWords / Math.max(sentWords.length, variationWords.length);
        if (wordSimilarity > 0.7 && sentWords.length > 5) {
          console.log(`✅ Mensaje ${messageIndex + 1} ya enviado (similitud de palabras: ${wordSimilarity.toFixed(2)})`);
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Calcular similitud entre dos strings
   */
  calculateSimilarity(str1, str2) {
    if (str1 === str2) return 1.0;

    const longer = str1.length > str2.length ? str1 : str2;
    const shorter = str1.length > str2.length ? str2 : str1;

    if (longer.length === 0) return 1.0;

    // Calcular distancia de Levenshtein
    const distance = this.levenshteinDistance(longer, shorter);
    return (longer.length - distance) / longer.length;
  }

  /**
   * Calcular distancia de Levenshtein
   */
  levenshteinDistance(str1, str2) {
    const matrix = [];

    for (let i = 0; i <= str2.length; i++) {
      matrix[i] = [i];
    }

    for (let j = 0; j <= str1.length; j++) {
      matrix[0][j] = j;
    }

    for (let i = 1; i <= str2.length; i++) {
      for (let j = 1; j <= str1.length; j++) {
        if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1];
        } else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          );
        }
      }
    }

    return matrix[str2.length][str1.length];
  }

  /**
   * 🏷️ Verificar exhaustivamente si un contacto/chat tiene etiquetas asignadas en WhatsApp Web
   * @param {string} whatsappFormat - Formato de chat de WhatsApp (ej: 54911xxxx@c.us)
   * @returns {Promise<{ hasLabels: boolean, labels: string[] }>}
   */
  async checkContactWhatsAppLabels(whatsappFormat) {
    if (!this.client || !this.isReady) {
      return { hasLabels: false, labels: [] };
    }

    const foundLabels = [];

    // 1. Verificación directa mediante Puppeteer en window.Store (Ultrarrápida y fiable)
    try {
      if (this.client.pupPage) {
        const storeLabels = await this.client.pupPage.evaluate((targetFormat) => {
          try {
            const results = [];
            const rawDigits = targetFormat.replace(/\D/g, '');

            // A) Buscar en window.Store.Label
            if (window.Store && window.Store.Label) {
              const labelModels = window.Store.Label.getModelsArray ? window.Store.Label.getModelsArray() : [];
              for (const lbl of labelModels) {
                const lblName = lbl.name || String(lbl.id);
                if (lbl.labelItemCollection && lbl.labelItemCollection.getModelsArray) {
                  const items = lbl.labelItemCollection.getModelsArray();
                  for (const item of items) {
                    if (item.parentType === 'Chat' && item.parentId) {
                      const pid = String(item.parentId._serialized || item.parentId);
                      const pidDigits = pid.replace(/\D/g, '');
                      if (pid === targetFormat || pidDigits === rawDigits || (rawDigits.length >= 8 && pidDigits.endsWith(rawDigits.slice(-8)))) {
                        if (!results.includes(lblName)) results.push(lblName);
                        break;
                      }
                    }
                  }
                }
              }
            }

            // B) Buscar directamente en window.Store.Chat
            if (window.Store && window.Store.Chat) {
              const chats = window.Store.Chat.getModelsArray ? window.Store.Chat.getModelsArray() : [];
              for (const c of chats) {
                const cId = String(c.id?._serialized || c.id || '');
                const cDigits = cId.replace(/\D/g, '');
                if (cId === targetFormat || cDigits === rawDigits || (rawDigits.length >= 8 && cDigits.endsWith(rawDigits.slice(-8)))) {
                  if (c.labels && Array.isArray(c.labels) && c.labels.length > 0) {
                    for (const lId of c.labels) {
                      const lblObj = window.Store.Label ? window.Store.Label.get(lId) : null;
                      const name = lblObj ? (lblObj.name || String(lblObj.id)) : String(lId);
                      if (!results.includes(name)) results.push(name);
                    }
                  }
                  break;
                }
              }
            }

            return results;
          } catch (e) {
            return [];
          }
        }, whatsappFormat).catch(() => []);

        if (storeLabels && storeLabels.length > 0) {
          storeLabels.forEach(l => { if (!foundLabels.includes(l)) foundLabels.push(l); });
        }
      }
    } catch (storeErr) {
      // Silenciar y continuar al método WWebJS
    }

    // 2. Verificación mediante API de whatsapp-web.js (getChatById)
    try {
      const waChat = await this.client.getChatById(whatsappFormat).catch(() => null);
      if (waChat) {
        if (waChat.labels && Array.isArray(waChat.labels) && waChat.labels.length > 0) {
          try {
            const allLabels = await this.client.getLabels().catch(() => []);
            for (const lId of waChat.labels) {
              const foundLbl = allLabels.find(l => l.id === lId);
              const name = foundLbl ? foundLbl.name : String(lId);
              if (!foundLabels.includes(name)) foundLabels.push(name);
            }
          } catch (lblErr) {
            waChat.labels.forEach(l => {
              const name = String(l);
              if (!foundLabels.includes(name)) foundLabels.push(name);
            });
          }
        } else if (typeof waChat.getLabels === 'function') {
          const waLabels = await waChat.getLabels().catch(() => []);
          if (waLabels && waLabels.length > 0) {
            waLabels.forEach(l => {
              const name = l.name || l.id || String(l);
              if (!foundLabels.includes(name)) foundLabels.push(name);
            });
          }
        }
      }
    } catch (chatErr) {
      // Silenciar
    }

    return {
      hasLabels: foundLabels.length > 0,
      labels: foundLabels
    };
  }

  /**
   * 🏷️ Sincronizar etiquetas de WhatsApp con el CRM
   */
  async syncTagsWithBackend() {
    if (!this.client || !this.isReady) return;

    try {
      this.log('↻ Sincronizando etiquetas de WhatsApp...');
      const chats = await this.client.getChats().catch(() => []);
      if (!chats || chats.length === 0) return;

      let allLabels = [];
      try {
        allLabels = await this.client.getLabels().catch(() => []);
      } catch (e) {
        allLabels = [];
      }

      let syncCount = 0;
      for (const chat of chats) {
        if (chat.labels && Array.isArray(chat.labels) && chat.labels.length > 0) {
          const chatLabels = chat.labels.map(lId => {
            const found = allLabels.find(l => l.id === lId);
            return found ? found.name : String(lId);
          });

          let newStatus = 'contacted';
          if (chatLabels.some(l => l.toLowerCase().includes('interesad'))) newStatus = 'interested';
          else if (chatLabels.some(l => l.toLowerCase().includes('no interesa'))) newStatus = 'not_interested';
          else if (chatLabels.some(l => l.toLowerCase().includes('vendido') || l.toLowerCase().includes('cliente'))) newStatus = 'completed';

          const phoneDigits = (chat.id && chat.id.user) ? chat.id.user : '';
          if (phoneDigits) {
            axios.post(`${this.backendUrl}/api/webhooks/whatsapp-status`, {
              phone: phoneDigits,
              status: newStatus,
              tags: chatLabels,
              labels: chatLabels
            }).catch(() => {
              axios.post(`${this.backendUrl}/webhooks/whatsapp-status`, {
                phone: phoneDigits,
                status: newStatus,
                tags: chatLabels,
                labels: chatLabels
              }).catch(() => {});
            });
            syncCount++;
          }
        }
      }
      if (syncCount > 0) this.log(`✅ Sincronizados ${syncCount} leads desde etiquetas WA`);

    } catch (e) {
      this.log(`⚠️ Error sincronizando etiquetas: ${e.message}`, 'warn');
    }
  }
}

// Manejo de señales para cierre graceful
process.on('SIGTERM', () => {
  console.log('🛑 Recibida señal SIGTERM');
  bot?.stop();
});

process.on('SIGINT', () => {
  console.log('🛑 Recibida señal SIGINT');
  bot?.stop();
});

// Iniciar bot
const bot = new WhatsAppBot(); 
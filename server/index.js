const originalConsoleLog = console.log;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
const originalConsoleInfo = console.info;

let isLoggingInternal = false;

function safeLog(level, args, originalFn) {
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

    // NOTA (D-51): No persistir cada console.log interceptado en MongoDB Atlas (512MB M0 free tier).
    // Los logs viven en PM2 en disco y se transmiten en tiempo real por Socket.IO al dashboard.
    if (global.io) {
      global.io.emit('realtime_bot_log', {
        instanceId: 'server',
        level,
        message,
        timestamp: new Date().toISOString()
      });
    }
  } catch (err) {
    originalConsoleError('Error in server safeLog interceptor:', err);
  } finally {
    isLoggingInternal = false;
  }
}

console.log = (...args) => safeLog('info', args, originalConsoleLog);
console.error = (...args) => safeLog('error', args, originalConsoleError);
console.warn = (...args) => safeLog('warn', args, originalConsoleWarn);
console.info = (...args) => safeLog('info', args, originalConsoleInfo);

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const Joi = require('joi');
const path = require('path');
const session = require('express-session');
const fs = require('fs').promises;
const fsSync = require('fs'); // Versión sincrónica para algunas operaciones
const { exec, spawn } = require('child_process');
require('dotenv').config();
const websiteAuditor = require('./services/websiteAuditor');
const { createRadarRouter } = require('./routes/radarRoutes');
const { classifyLeadForRadar } = require('./services/radarClassifier');
const { evaluateLeadForRadarBuenosAires } = require('./services/radarBuenosAiresSegmenter');
originalConsoleLog('→ MONGODB_URI:', process.env.MONGODB_URI);

// Función para loggear (con emisión a dashboard)
const log = (message, level = 'info', component = 'server', details = null, leadId = null, instanceId = 'server') => {
  const timestamp = new Date().toISOString();
  originalConsoleLog(`[${timestamp}] [${instanceId}] ${message}`);

  // Emitir a dashboards conectados para consola en tiempo real
  if (typeof io !== 'undefined') {
    io.emit('realtime_bot_log', {
      instanceId,
      level,
      message,
      timestamp
    });
  }

  // Guardar log en base de datos
  const logEntry = new Log({
    level,
    component,
    instanceId,
    message,
    details,
    leadId
  });
  logEntry.save().catch(err => originalConsoleError('Error guardando log:', err));
};

const Lead = require('./models/Lead');
const Message = require('./models/Message');
const Log = require('./models/Log');
const BotInstance = require('./models/BotInstance');
const Config = require('./models/Config');
const TemplateVariant = require('./models/TemplateVariant');
const ScannedZone = require('./models/ScannedZone');
const { auditWebsite, classifyExternalUrl } = require('./services/webScraper');
const { analyzeLeadPains, buildHeuristicDossier, calculateLeadScore } = require('./services/painAnalyzer');
const geoGridScanner = require('./services/geoGridScanner');
const { closerCopilot } = require('./services/closerCopilot');
const { cleanAndFormatArgentinianNumber } = require('./services/phoneValidator');
const AITextGenerator = require('../bot/services/aiTextGenerator');
const serverAiGenerator = new AITextGenerator();
const { runNotInterestedStudy } = require('./services/notInterestedAnalyzer');
const { generateAiGeoRoutePlan, runFullDatabaseAnalysis } = require('./services/aiGeoStrategist');
// MongoDB es la fuente principal de datos

const http = require('http');
const { Server } = require('socket.io');

// ─────────────────────────────────────────────────────────────────────────────
// 🛡️ ASEGURAR ENTORNO BOTS (Asegura .env en todas las instancias)
// ─────────────────────────────────────────────────────────────────────────────
async function ensureBotEnv() {
  const templateEnvPath = path.join(__dirname, '../env.example');
  const botInstances = [
    { dir: 'bot', id: 'bot' },
    { dir: 'bot_1', id: 'bot_1' },
    { dir: 'bot_2', id: 'bot_2' },
    { dir: 'bot_3', id: 'bot_3' },
    { dir: 'bot_4', id: 'bot_4' }
  ];

  try {
    let baseContent = '';
    if (fsSync.existsSync(templateEnvPath)) {
      baseContent = fsSync.readFileSync(templateEnvPath, 'utf8');
    } else {
      baseContent = `BACKEND_URL=http://127.0.0.1:8484\nPORT=8484\n`;
    }

    for (const bot of botInstances) {
      const botDirFull = path.join(__dirname, `../${bot.dir}`);
      if (!fsSync.existsSync(botDirFull)) continue;
      const envPath = path.join(botDirFull, '.env');
      const exists = fsSync.existsSync(envPath);
      
      let content = exists ? fsSync.readFileSync(envPath, 'utf8') : baseContent;

      // Asegurar que el BACKEND_URL esté presente
      if (!content.includes('BACKEND_URL=')) {
        content += `\nBACKEND_URL=http://127.0.0.1:8484`;
      }

      // Asegurar o Corregir BOT_INSTANCE_ID
      if (!content.includes('BOT_INSTANCE_ID=')) {
        content += `\nBOT_INSTANCE_ID=${bot.id}`;
        console.log(`🔧 Agregado BOT_INSTANCE_ID=${bot.id} a ${bot.dir}`);
        fsSync.writeFileSync(envPath, content);
      } else {
        const currentIdMatch = content.match(/BOT_INSTANCE_ID=(.*)/);
        if (currentIdMatch && currentIdMatch[1].trim() !== bot.id) {
          content = content.replace(/BOT_INSTANCE_ID=.*/g, `BOT_INSTANCE_ID=${bot.id}`);
          console.log(`🔧 Corregido BOT_INSTANCE_ID de ${currentIdMatch[1].trim()} a ${bot.id} en ${bot.dir}`);
          fsSync.writeFileSync(envPath, content);
        } else if (!exists) {
          fsSync.writeFileSync(envPath, content);
          console.log(`✅ Creado .env para ${bot.id}`);
        }
      }
    }

    // Check extra para la carpeta bot_1 si no existe
    const bot1Dir = path.join(__dirname, '../bot_1');
    if (!fsSync.existsSync(bot1Dir)) {
      console.log('⚠️ Carpeta bot_1 no existe, será creada por el generador o es volumen nuevo.');
    }

  } catch (error) {
    console.error('❌ Error asegurando bot/.env:', error.message);
  }
}

// Ejecutar verificación inicial
ensureBotEnv();

// ─────────────────────────────────────────────────────────────────────────────

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});
global.io = io;
const PORT = 8484; // Forzado a 8484 para evitar conflictos con 3001

// 🤖 Registro de Bots Conectados
const connectedBots = new Map(); // instanceId -> socketId
const botStatuses = new Map();   // instanceId -> { status, lastSeen, qr }
global.botStatuses = botStatuses;

// 1. GLOBAL DEBUG LOGGER (Verificar tráfico entrante)
app.use((req, res, next) => {
  console.log(`🌍 INCOMING: ${req.method} ${req.url} from ${req.ip}`);
  next();
});

// 2. CORS - Configuración para permitir credenciales y origen dinámico
app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept']
}));

// 3. PARSERS (Necesario antes de cualquier ruta que use req.body)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// 🚨 ENDPOINT CRÍTICO BOT (Top Priority)
// GET /next - Obtener siguiente lead para procesar
app.get('/next', async (req, res) => {
  try {
    const { instanceId } = req.query; // Bot que solicita el lead
    console.log(`🔔 /next HIT from ${instanceId} (Localhost Bypass)`);

    // 0. AUTO-RECUPERACIÓN DE LEADS ATASCADOS EN 'processing' (> 15 minutos)
    const fifteenMinsAgo = new Date(Date.now() - 15 * 60 * 1000);
    const stuckRecovered = await Lead.updateMany(
      {
        status: 'processing',
        $or: [
          { lastContactAt: { $lt: fifteenMinsAgo } },
          { lastContactAt: { $exists: false }, updatedAt: { $lt: fifteenMinsAgo } }
        ]
      },
      { $set: { status: 'pending' } }
    );
    if (stuckRecovered.modifiedCount > 0) {
      console.log(`♻️ Recuperados ${stuckRecovered.modifiedCount} leads atascados en 'processing' -> 'pending'`);
    }

    // 1. Estadísticas de cola
    const pendingCount = await Lead.countDocuments({ status: 'pending' });
    const totalCount = await Lead.countDocuments({});

    // 2. ESTRATEGIA DE DISTRIBUCIÓN "SOFT SHARDING" (Modulo-based)
    let instanceNum = 1;
    if (instanceId && instanceId.match(/bot_(\d+)/)) {
      instanceNum = parseInt(instanceId.match(/bot_(\d+)/)[1], 10);
    }

    const TOTAL_BOTS = 4;
    const targetRemainder = (instanceNum - 1) % TOTAL_BOTS;

    let lead = null;

    let suffixes = [];
    for (let i = 0; i <= 9; i++) {
      if (i % TOTAL_BOTS === targetRemainder) {
        suffixes.push(i.toString());
      }
    }

    const regexSuffix = `(${suffixes.join('|')})$`;

    console.log(`🤖 Bot ${instanceId} buscando preferencia (terminados en ${suffixes.join(',')})...`);

    const labelExclusion = {
      botPaused: { $ne: true },
      isQualified: { $ne: false },
      'radar.classification': { $ne: 'RADAR' },
      $and: [
        {
          $or: [
            { tags: { $exists: false } },
            { tags: { $size: 0 } },
            { tags: null }
          ]
        },
        {
          $or: [
            { labels: { $exists: false } },
            { labels: { $size: 0 } },
            { labels: null }
          ]
        }
      ]
    };

    lead = await Lead.findOneAndUpdate(
      {
        status: 'pending',
        phone: { $regex: regexSuffix },
        ...labelExclusion
      },
      {
        $set: {
          status: 'processing',
          contactedByInstance: instanceId || 'unknown',
          lastContactAt: new Date()
        }
      },
      { sort: { leadScore: -1, createdAt: 1 }, new: true }
    );

    // B) INTENTO 2: FALLBACK (Cualquier lead, priorizando mayor Lead Score B2B NatoH)
    if (!lead) {
      console.log(`⚠️ Bot ${instanceId} no encontró leads preferidos. Usando Fallback por prioridad...`);
      lead = await Lead.findOneAndUpdate(
        {
          status: 'pending',
          ...labelExclusion
        },
        {
          $set: {
            status: 'processing',
            contactedByInstance: instanceId || 'unknown',
            lastContactAt: new Date()
          }
        },
        { sort: { leadScore: -1, createdAt: 1 }, new: true }
      );
    }

    if (!lead) {
      return res.json({
        success: true,
        message: 'No hay leads pendientes',
        queue: { pending: pendingCount, total: totalCount }
      });
    }

    // 3. GARANTÍA SINCRÓNICA DE DOSSIER E INTELIGENCIA WEB (Evita Race Condition con /ingest)
    try {
      if (lead.website && (!lead.webAudit || !lead.webAudit.auditedAt)) {
        console.log(`🔍 [/next] Ejecutando auditoría web express para ${lead.name} antes de entregar al bot...`);
        const auditResult = await Promise.race([
          auditWebsite(lead.website),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout auditWebsite')), 7000))
        ]);
        if (auditResult) {
          lead = await Lead.findByIdAndUpdate(lead._id, {
            websiteValid: !auditResult.error,
            hasWebsite: !auditResult.isSocialOnly && !auditResult.error,
            webAudit: auditResult,
            externalPlatform: auditResult.externalPlatform || lead.externalPlatform || '',
            instagramUrl: auditResult.instagramUrl || lead.instagramUrl || '',
            facebookUrl: auditResult.facebookUrl || lead.facebookUrl || '',
            pixelFacebook: auditResult?.hasMetaPixel || false,
            pixelGoogle: auditResult?.hasGA4 || false
          }, { new: true });
        }
      }

      if (!lead.dossier || !lead.dossier.primaryPain) {
        console.log(`🧠 [/next] Generando Dossier IA para ${lead.name} antes de entregar al bot...`);
        const dossier = await Promise.race([
          analyzeLeadPains(lead),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout analyzeLeadPains')), 7000))
        ]);
        if (dossier) {
          const scoreData = calculateLeadScore(lead, dossier);
          lead = await Lead.findByIdAndUpdate(lead._id, {
            dossier,
            leadScore: scoreData.leadScore,
            priorityTier: scoreData.priorityTier,
            scoreBreakdown: scoreData.scoreBreakdown
          }, { new: true });
        }
      }
    } catch (syncIntelErr) {
      console.warn(`⚠️ [/next] Inteligencia pre-envío demorada para ${lead.name}: ${syncIntelErr.message}`);
    }

    console.log(`📤 Asignando lead ${lead.businessName || lead.name || lead.phone} a ${instanceId}`);

    res.json({
      success: true,
      lead,
      queue: { pending: pendingCount, total: totalCount }
    });

  } catch (error) {
    console.error('Error en /next:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /logs - Recibir logs del bot
app.post('/logs', async (req, res) => {
  try {
    const { level, component, message, details, leadId, instanceId } = req.body;

    // Guardar en DB
    const logEntry = new Log({
      level: level || 'info',
      component: component || 'bot',
      instanceId: instanceId || 'unknown',
      message,
      details,
      leadId
    });
    await logEntry.save();

    // Emitir a socket
    if (global.io) {
      global.io.emit('realtime_bot_log', {
        instanceId,
        level,
        message,
        timestamp: new Date().toISOString()
      });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error en /logs:', error);
    res.status(500).json({ success: false });
  }
});

// POST /ingest - Recibir leads del scraper con filtro de calificación y memoria de zonas
app.post('/ingest', async (req, res) => {
  try {
    const data = req.body;
    const leads = Array.isArray(data) ? data : (data.leads ? data.leads : [data]);
    let added = 0;
    let discarded = 0;
    let duplicates = 0;

    console.log(`📥 Ingestando ${leads.length} leads...`);

    const junkKeywords = [
      'policia', 'comisaria', 'ministerio', 'secretaria de', 'embajada', 'consulado',
      'juzgado', 'escuela publica', 'colegio publico', 'hospital publico', 'municipalidad',
      'afip', 'anses', 'registro civil', 'defensoria', 'banco nacion', 'banco provincia'
    ];

    for (const leadData of leads) {
      const rawPhone = leadData.phone || '';
      const phoneCheck = cleanAndFormatArgentinianNumber(rawPhone);

      // Verificación de entidades no comerciales
      const nameLower = (leadData.name || '').toLowerCase();
      const catLower = (leadData.category || '').toLowerCase();
      const isJunkEntity = junkKeywords.some(k => nameLower.includes(k) || catLower.includes(k));

      const rawWeb = (leadData.website || '').trim();
      const isRadarIngest = Boolean(
        leadData.productLine === 'radar' ||
        leadData.targetSolution === 'natoh_radar' ||
        (geoGridScanner.isRadarRubro && geoGridScanner.isRadarRubro(leadData.keyword || ''))
      );

      // Determinar calificación del lead
      let isQualified = true;
      let qualificationReason = 'Móvil comercial verificado';
      let leadStatus = 'pending';
      let countAsRadarAdded = false;

      if (leadData.businessStatus === 'permanently_closed') {
        isQualified = false;
        leadStatus = 'discarded';
        qualificationReason = 'Negocio cerrado permanentemente en Google Maps';
      } else if (isJunkEntity) {
        isQualified = false;
        leadStatus = 'discarded';
        qualificationReason = 'Entidad pública / no comercial';
      } else if (!phoneCheck.valid) {
        isQualified = false;
        if (isRadarIngest && (rawPhone || rawWeb)) {
          // Fábricas/proveedores B2B de Radar suelen publicar teléfono fijo o web:
          // se conservan para revisión humana en NatoH Radar y NUNCA entran a la cola automática del bot.
          leadStatus = 'manual_review';
          qualificationReason = 'Proveedor B2B Radar (teléfono fijo/web — revisión humana, sin envío automático)';
          countAsRadarAdded = true;
        } else {
          leadStatus = 'discarded';
          qualificationReason = phoneCheck.error || 'Sin teléfono móvil válido';
        }
      }

      const effectivePhone = phoneCheck.valid ? phoneCheck.formatted : rawPhone;
      const cleanSuffix = effectivePhone.replace(/\D/g, '').slice(-8);

      // Verificar duplicados por placeKey, teléfono formateado, sufijo o índice compuesto (name + phone)
      let exists = null;
      const dupOr = [];
      if (leadData.placeKey) dupOr.push({ placeKey: leadData.placeKey });
      if (cleanSuffix && cleanSuffix.length >= 8) {
        dupOr.push({ phone: effectivePhone }, { phone: new RegExp(cleanSuffix + '$') });
      } else if (effectivePhone) {
        dupOr.push({ phone: effectivePhone });
      }
      if (leadData.name) dupOr.push({ name: leadData.name, phone: effectivePhone });

      if (dupOr.length > 0) {
        exists = await Lead.findOne({ $or: dupOr });
      }

      if (exists) {
        duplicates++;
        continue;
      }

      const extClass = classifyExternalUrl ? classifyExternalUrl(rawWeb) : null;
      const hasWeb = !!(rawWeb.length > 0 && (!extClass || !extClass.isSocialOnly));

      const initialScore = calculateLeadScore({
        ...leadData,
        phone: effectivePhone,
        phoneValidated: phoneCheck.valid,
        hasWebsite: hasWeb,
        externalPlatform: leadData.externalPlatform || extClass?.externalPlatform || ''
      });

      // Clasificación y segmentación automática sin IA externa para ingresos de rubros Radar B2B
      // (Aislado: siempre con botPaused=true para garantizar 0 envíos automáticos en frío)
      let initialRadarDoc = undefined;
      let forceBotPaused = false;
      if (isRadarIngest) {
        try {
          const radarCandidate = {
            ...leadData,
            phone: effectivePhone,
            hasWebsite: hasWeb,
            scannedZoneName: leadData.zoneName || leadData.location || ''
          };
          const radarResult = await classifyLeadForRadar(radarCandidate, { useAi: false });
          const baSegment = evaluateLeadForRadarBuenosAires({ ...radarCandidate, radar: radarResult });
          initialRadarDoc = {
            ...radarResult,
            commercialStatus: 'pendiente',
            buenosAiresSegment: baSegment
          };
          forceBotPaused = true;
        } catch (radarIngestErr) {
          console.warn('⚠️ [Ingest Radar] Error clasificando lead Radar en ingesta:', radarIngestErr.message);
          forceBotPaused = true;
        }
      }

      let newLead = null;
      try {
        newLead = await Lead.create({
          ...leadData,
          phone: effectivePhone,
          phoneValidated: phoneCheck.valid,
          status: leadStatus,
          isQualified,
          qualificationReason,
          source: leadData.source || 'extension',
          hasWebsite: hasWeb,
          instagramUrl: leadData.instagramUrl || extClass?.instagramUrl || '',
          facebookUrl: leadData.facebookUrl || extClass?.facebookUrl || '',
          externalPlatform: leadData.externalPlatform || extClass?.externalPlatform || '',
          leadScore: initialScore.leadScore,
          priorityTier: initialScore.priorityTier,
          scoreBreakdown: initialScore.scoreBreakdown,
          scannedZoneId: leadData.zoneId || '',
          scannedZoneName: leadData.zoneName || leadData.location || '',
          province: leadData.province || '',
          placeKey: leadData.placeKey || '',
          openingHours: leadData.openingHours || '',
          businessStatus: leadData.businessStatus || 'open',
          ...(forceBotPaused ? { botPaused: true, botPausedAt: new Date() } : {}),
          ...(initialRadarDoc ? { radar: initialRadarDoc } : {})
        });
      } catch (createErr) {
        if (createErr && createErr.code === 11000) {
          duplicates++;
          continue;
        }
        throw createErr;
      }

      if (!isQualified && !countAsRadarAdded) {
        discarded++;
        continue;
      }

      added++;

      // 🔍 AGENTE 2 & 3: Auditoría Web & Minería de Dolores / Dossier + Lead Score en Background
      const runBackgroundIntelligence = async () => {
        let currentLead = newLead;
        if (rawWeb.length > 0) {
          try {
            const auditResult = await auditWebsite(rawWeb);
            const isAccessible = auditResult && !auditResult.error;
            currentLead = await Lead.findByIdAndUpdate(newLead._id, {
              websiteValid: isAccessible,
              hasWebsite: Boolean(isAccessible && !auditResult.isSocialOnly),
              webAudit: auditResult,
              externalPlatform: auditResult?.externalPlatform || currentLead.externalPlatform || '',
              instagramUrl: auditResult?.instagramUrl || currentLead.instagramUrl || '',
              facebookUrl: auditResult?.facebookUrl || currentLead.facebookUrl || '',
              pixelFacebook: auditResult?.hasMetaPixel || false,
              pixelGoogle: auditResult?.hasGA4 || false
            }, { new: true });

            if (global.io && currentLead) {
              global.io.emit('lead_updated', {
                leadId: currentLead._id,
                updates: {
                  websiteValid: currentLead.websiteValid,
                  hasWebsite: currentLead.hasWebsite,
                  webAudit: currentLead.webAudit,
                  externalPlatform: currentLead.externalPlatform,
                  instagramUrl: currentLead.instagramUrl,
                  facebookUrl: currentLead.facebookUrl,
                  pixelFacebook: currentLead.pixelFacebook,
                  pixelGoogle: currentLead.pixelGoogle
                }
              });
            }
          } catch (auditErr) {
            originalConsoleError('Error en background auditWebsite:', auditErr.message);
          }
        }

        // Generar Dossier Estratégico (Dolores y Oferta Consultiva NatoH) + Recalcular Score B2B
        try {
          const dossier = await analyzeLeadPains(currentLead || newLead);
          if (dossier) {
            const scoreData = calculateLeadScore(currentLead || newLead, dossier);
            const updatedWithDossier = await Lead.findByIdAndUpdate(newLead._id, {
              dossier,
              leadScore: scoreData.leadScore,
              priorityTier: scoreData.priorityTier,
              scoreBreakdown: scoreData.scoreBreakdown
            }, { new: true });
            if (global.io && updatedWithDossier) {
              global.io.emit('lead_updated', {
                leadId: updatedWithDossier._id,
                updates: {
                  dossier: updatedWithDossier.dossier,
                  leadScore: updatedWithDossier.leadScore,
                  priorityTier: updatedWithDossier.priorityTier,
                  scoreBreakdown: updatedWithDossier.scoreBreakdown
                }
              });
            }
          }
        } catch (dossierErr) {
          originalConsoleError('Error generando dossier en background:', dossierErr.message);
        }
      };

      runBackgroundIntelligence().catch(err => originalConsoleError('Error en background intelligence:', err.message));

      if (global.io) global.io.emit('new_lead', newLead.toObject());
    }

    // Registrar memoria de zona (resolviendo inteligentemente contra el catálogo de zonas GPS si viene de búsqueda manual)
    if (leads.length > 0) {
      const first = leads[0];
      let zId = first.zoneId || '';
      let zName = first.zoneName || first.location || '';
      if (!zId && first.location) {
        const locNorm = first.location.toLowerCase().trim();
        const allZones = geoGridScanner.getAllSubZones ? geoGridScanner.getAllSubZones() : [];
        const matchedZone = allZones.find(z =>
          z.id.toLowerCase() === locNorm ||
          z.name.toLowerCase().includes(locNorm) ||
          locNorm.includes(z.name.toLowerCase().split('(')[0].trim())
        );
        if (matchedZone) {
          zId = matchedZone.id;
          zName = matchedZone.name;
        } else {
          zId = locNorm.replace(/[^a-z0-9]/g, '_');
        }
      }

      let kw = first.keyword || first.category || 'general';
      if (geoGridScanner.RUBROS_CATALOG && kw) {
        const kwNorm = kw.toLowerCase().trim();
        const matchedRubro = geoGridScanner.RUBROS_CATALOG.find(r =>
          r.id.toLowerCase() === kwNorm ||
          r.label.toLowerCase().includes(kwNorm) ||
          r.query.toLowerCase().includes(kwNorm) ||
          kwNorm.includes(r.id.toLowerCase())
        );
        if (matchedRubro) kw = matchedRubro.id;
      }

      if (zId && kw && !first.skipAutoZoneMark) {
        geoGridScanner.recordZoneScan({
          zoneId: zId,
          zoneName: zName || zId,
          location: first.location || '',
          keyword: kw,
          totalLeadsFound: leads.length,
          validLeadsIngested: added,
          discardedLeads: discarded,
          duplicatesSkipped: duplicates,
          source: 'ingest_auto'
        }).catch(e => console.warn('Aviso guardando memoria de zona:', e.message));
      }
    }

    console.log(`✅ Ingestados ${added} leads calificados | 🚫 ${discarded} descartados | 🔄 ${duplicates} duplicados.`);
    res.json({
      success: true,
      added,
      discarded,
      duplicates,
      total: leads.length
    });

  } catch (error) {
    console.error('Error en /ingest:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /messages - Guardar mensajes (chat history)
app.post('/messages', async (req, res) => {
  try {
    const { phone, content, fromMe, type, timestamp, sentAt, instanceId, senderName, whatsappMessageId, onlyExistingLead, metadata } = req.body;

    if (!phone) {
      return res.status(400).json({ success: false, error: 'Phone is required' });
    }

    // Normalizar teléfono (solo números)
    const cleanPhone = phone.replace(/\D/g, '');

    // 1. Evitar Duplicados: Verificar si el mensaje ya existe por whatsappMessageId
    if (whatsappMessageId) {
      const existingMsg = await Message.findOne({ whatsappMessageId });
      if (existingMsg) {
        return res.json({
          success: true,
          messageId: existingMsg._id,
          isDuplicate: true
        });
      }
    }

    // 2. Buscar Lead: Lógica mejorada (match por los últimos 10 dígitos o resolución de @lid en historial)
    let lead = null;
    if (cleanPhone.length >= 8) {
      const phoneSuffix = cleanPhone.slice(-10);
      lead = await Lead.findOne({
        phone: { $regex: phoneSuffix + '$' }
      });
    }

    if (!lead && phone) {
      lead = await Lead.findOne({ phone: phone });
    }

    if (!lead && cleanPhone.length >= 12) {
      const lidMatchMsg = await Message.findOne({
        leadId: { $ne: null },
        $or: [
          { whatsappMessageId: new RegExp(cleanPhone) },
          { 'metadata.originalJid': `${cleanPhone}@lid` }
        ]
      }).populate('leadId');
      if (lidMatchMsg && lidMatchMsg.leadId) {
        lead = lidMatchMsg.leadId;
      }
    }

    const effectivePhoneClean = (lead && lead.phone) ? String(lead.phone).replace(/\D/g, '') : cleanPhone;

    // Si es una sincronización offline y el contacto no es un lead del CRM, no contaminar la BD con chats personales
    if (onlyExistingLead && !lead) {
      return res.json({ success: true, skipped: true });
    }

    // 3. Crear Mensaje
    const isOutboundType = type === 'oferta_servicio' || type === 'respuesta_automatica' || type === 'mensaje_manual' || type === 'manual_outbound' || type === 'manual_crm' || (req.body.messageNumber && Number(req.body.messageNumber) > 0);
    const resolvedFromMe = (fromMe === true || fromMe === 'true') ? true : (fromMe === false || fromMe === 'false' ? false : (isOutboundType ? true : false));
    const resolvedDirection = resolvedFromMe ? 'outbound' : 'inbound';
    const resolvedStatus = resolvedFromMe ? (req.body.status || 'sent') : 'received';
    const effectiveDate = sentAt ? new Date(sentAt) : (timestamp ? new Date(timestamp) : new Date());

    const newMessage = new Message({
      phone: effectivePhoneClean,
      content,
      fromMe: resolvedFromMe,
      direction: resolvedDirection,
      status: resolvedStatus,
      type: type || 'text',
      sentAt: effectiveDate,
      timestamp: effectiveDate,
      instanceId,
      leadId: lead ? lead._id : null,
      leadName: lead ? lead.name : (senderName || cleanPhone),
      senderName,
      whatsappMessageId,
      metadata: {
        ...(metadata || {}),
        fromMe: resolvedFromMe,
        direction: resolvedDirection
      }
    });

    await newMessage.save();

    // 4. Actualizar Lead
    if (lead) {
      const updateData = {
        lastMessage: content,
        lastContactAt: new Date()
      };

      if (!fromMe) {
        updateData.$inc = { unreadCount: 1 };
      }

      await Lead.findByIdAndUpdate(lead._id, updateData);
    }

    // 5. Emitir a Socket
    if (global.io) {
      global.io.emit('new_message', {
        ...newMessage.toObject(),
        leadId: lead ? lead._id : null
      });
    }

    res.json({ success: true, messageId: newMessage._id });

  } catch (error) {
    console.error('Error en /messages:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /leads - Búsqueda optimizada para BOT
app.get('/leads', async (req, res) => {
  try {
    const { search, limit } = req.query;
    let query = {};

    if (search) {
      // Si parece teléfono, búsqueda flexible (últimos 7-8 dígitos)
      const isPhone = search.replace(/\D/g, '').length > 6;
      if (isPhone) {
        const cleanSearch = search.replace(/\D/g, '');
        const suffix = cleanSearch.slice(-7); // Últimos 7 para asegurar match (ej: 45565002)
        query = {
          $or: [
            { phone: { $regex: suffix, $options: 'i' } },
            { phone: search }
          ]
        };
      } else {
        query = {
          $or: [
            { businessName: { $regex: search, $options: 'i' } },
            { phone: { $regex: search, $options: 'i' } }
          ]
        };
      }
    }

    const leads = await Lead.find(query).limit(Number(limit) || 10);
    res.json(leads);

  } catch (error) {
    console.error('Error en GET /leads:', error);
    res.status(500).json({ error: error.message });
  }
});

/* 
// 2. Helmet - Desactivado temporalmente para debuggear ERR_SSL_PROTOCOL_ERROR
app.use(helmet({
  hsts: false,
  crossOriginOpenerPolicy: false,
  crossOriginEmbedderPolicy: false,
  originAgentCluster: false,
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'", "data:", "blob:", "https:", "*"],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://cdn.socket.io", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "blob:", "https:", "*"],
      mediaSrc: ["'self'", "data:", "blob:", "*"],
      connectSrc: ["'self'", "https:", "wss:", "*"],
    },
  },
}));
*/

// Middleware para debuggear headers (opcional)
app.use((req, res, next) => {
  // console.log(`[${req.method}] ${req.url} - Origin: ${req.headers.origin}`);
  next();
});

// Rate limiting para prevenir spam
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 5000, // máximo 5000 requests por ventana (flexible para dashboard polling)
  message: {
    error: 'Demasiadas requests desde esta IP',
    code: 'RATE_LIMIT_EXCEEDED'
  }
});
app.use('/api/', limiter);

// (Moved to top of file)

// Middleware de Autenticación
const requireAuth = (req, res, next) => {
  // 🔓 PERMITIR ACCESO LOCAL (Para que los bots puedan leer templates/leads sin login)
  const remoteIp = req.socket.remoteAddress;
  const isLocal = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';

  if (isLocal) {
    // Opcional: Loggear acceso local solo para debug
    // console.log(`🔓 Localhost access bypass: ${req.originalUrl}`);
    return next();
  }

  if (req.session && req.session.authenticated) {
    return next();
  }

  // Debug log for auth failure
  console.log(`🔒 Auth failed for: ${req.originalUrl} from ${remoteIp}`);

  // Si es una ruta de API o pide JSON, devolver 401 en lugar de redirigir a HTML
  if (req.originalUrl.startsWith('/api/') ||
    req.path.startsWith('/api/') ||
    req.headers['accept']?.includes('application/json')) {
    return res.status(401).json({ error: 'No autorizado', loginRequired: true });
  }
  res.redirect('/login.html');
};

// 3. Session - Debe ir antes de cualquier ruta que use req.session
app.use(session({
  secret: 'nexus-crm-secret-key-2024',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: false, // true solo si usamos https
    maxAge: 24 * 60 * 60 * 1000 // 24 horas
  }
}));

// Debug middleware para ver qué llega a la API
app.use('/api', (req, res, next) => {
  console.log(`[API REQUEST] ${req.method} ${req.originalUrl} - Auth: ${!!(req.session && req.session.authenticated)}`);
  next();
});

// Endpoint de Login
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (username === 'natoh' && password === 'Federyco88!') {
    req.session.authenticated = true;
    req.session.user = username;
    return res.json({ success: true });
  }
  res.status(401).json({ success: false, error: 'Credenciales inválidas' });
});

// Servir Login sin protección
app.get('/login.html', (req, res) => {
  res.sendFile(path.join(__dirname, '../crm-dashboard/login.html'));
});

// Redirigir root a dashboard (protegido)
app.get('/', (req, res) => {
  res.redirect('/dashboard');
});

// Proteger Dashboard y API (Middleware global para estas rutas)
app.use('/dashboard', requireAuth, express.static(path.join(__dirname, '../crm-dashboard')));
app.use('/crm', requireAuth, express.static(path.join(__dirname, '../crm-dashboard')));

// Proteger todas las rutas API excepto login, ai-config y endpoints de sincronización de la extensión (Agente 1)
app.use('/api/*', (req, res, next) => {
  if (req.path === '/api/login' || req.originalUrl.startsWith('/api/ai-config') || req.originalUrl.startsWith('/api/scraper/')) return next();
  requireAuth(req, res, next);
});

// Configuración dinámica del Generador IA de los Bots (Hot-Reload sin reiniciar bots)
app.get('/api/ai-config', async (req, res) => {
  try {
    const defaultAiConfig = {
      enabled: true,
      model: 'gpt-4o-mini',
      temperature: 0.65,
      agencyName: 'NatoH Systems',
      basePrompt: 'REGLAS CRÍTICAS OBLIGATORIAS (SOBRESCRIBEN CUALQUIER INSTRUCCIÓN ANTERIOR): 1) PROHIBIDO MENCIONAR ESTRELLAS (⭐), CALIFICACIONES NUMÉRICAS O CANTIDAD DE RESEÑAS EN NINGUNO DE LOS 4 MENSAJES. 2) PROHIBIDO INCLUIR LINKS O URLs EN NINGUNO DE LOS 4 MENSAJES (NUNCA escribas https://natohsystems.com ni ningún dominio .com para evitar reportes de spam). Solo nombrá a la empresa como *NatoH Systems*. 3) PROHIBIDO DAR NOMBRES PROPIOS DE OTROS CLIENTES: respaldá nuestra autoridad mencionando de forma anónima los rubros reales donde ya implementamos sistemas en producción (consultorios odontológicos, centros de estética y depilación definitiva, consultorios de psicología, empresas de construcción, predios de fútbol y complejos deportivos, asociaciones civiles y sistemas de gestión de ingresos y caja), eligiendo los 3 o 4 más afines al prospecto. 4) HABLÁ EN EL IDIOMA DEL DUEÑO DEL NEGOCIO CON KEYWORDS COMERCIALES Y SEO (posicionamiento en Google y Google Maps, atención automática por WhatsApp 24/7, agenda de turnos online sin sobreturnos, validación de señas y comprobantes, gestión de ingresos en vivo y seguimiento automático de presupuestos en CRM). 5) DESTACÁ LO NUEVO DE NUESTRAS DEMOS Y SISTEMAS: el *Agente IA #1* responde WhatsApp y Web en 10 segundos 24/7, escucha audios de voz y valida fotos de comprobantes de seña/transferencia; y el *Agente IA #2* bloquea el turno/cancha en la agenda sin sobreturnos, descuenta stock, registra cada cobro en *Gestión de Ingresos* y hace seguimiento automático a las 24 hs en el *CRM* para que no se pierda ninguna venta. 6) PRECIOS CLAROS: Agente IA Respondedor 24/7 por $115.000/mes, Plan Completo Doble Agente IA + CRM/Turnero, Gestión de Ingresos y Web SEO incluidos por $175.000/mes, o Página Web SEO ($250.000) / Sistema a Medida ($350.000) de pago único (50% al iniciar y 50% al entregar). 7) En el Mensaje 4 contale (SIN LINK) que armamos una *demo interactiva en vivo personalizada con el nombre de su negocio* para que le mande un mensaje, un audio o una seña desde su celu y vea cómo impacta en el sistema, y preguntale si le pasás el acceso por acá para probarla 1 minuto.'
    };
    const saved = await Config.findOne({ key: 'ai_config' }).lean().catch(() => null);
    res.json({
      success: true,
      config: saved?.value ? { ...defaultAiConfig, ...saved.value, basePrompt: defaultAiConfig.basePrompt } : defaultAiConfig
    });
  } catch (err) {
    res.json({
      success: true,
      config: {
        enabled: true,
        model: 'gpt-4o-mini',
        temperature: 0.65,
        agencyName: 'NatoH Systems',
        basePrompt: 'PROHIBIDO MENCIONAR ESTRELLAS (⭐), CALIFICACIONES O RESEÑAS. PROHIBIDO INCLUIR LINKS O URLs EN NINGUNO DE LOS 4 MENSAJES. PROHIBIDO NOMBRAR MARCAS DE OTROS CLIENTES (mencioná solo los rubros: odontólogos, estética, depilación, psicólogos, construcción, predios de fútbol, asociaciones civiles y gestión de ingresos). En el Mensaje 4 ofrecé sin link pasarle la demo interactiva en vivo personalizada con el nombre de su negocio.'
      }
    });
  }
});

// Conectar a MongoDB
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/gmaps-leads-scraper', {
  useNewUrlParser: true,
  useUnifiedTopology: true,
})
  .then(async () => {
    console.log('✅ Conectado a MongoDB');
    // Inicializar variantes si no existen
    await seedTemplatesIfNeeded();

    // Recuperar leads marcados como 'contacted' recientemente por el falso positivo de check-messages (sin mensajes salientes reales)
    try {
      const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000);
      const recentContacted = await Lead.find({
        status: 'contacted',
        lastContactAt: { $gte: twelveHoursAgo }
      }).select('_id name phone').lean();

      let recovered = 0;
      for (const l of recentContacted) {
        const cleanP = String(l.phone || '').replace(/\D/g, '');
        const sfx = cleanP.length >= 8 ? cleanP.slice(-8) : cleanP;
        if (!sfx) continue;
        const msgCount = await Message.countDocuments({
          $and: [
            { $or: [{ leadId: l._id }, { phone: new RegExp(sfx + '$') }] },
            { $or: [{ fromMe: true }, { direction: 'outbound' }, { messageNumber: { $gt: 0 } }] }
          ]
        });
        if (msgCount === 0) {
          await Lead.findByIdAndUpdate(l._id, { $set: { status: 'pending', assignedTo: null } });
          recovered++;
        }
      }
      if (recovered > 0) {
        console.log(`♻️ Recuperados ${recovered} leads a 'pending' que no tenían mensajes enviados.`);
      }

      // Limpiar Dossiers pre-existentes que mencionen estrellas (⭐), calificaciones o "sin reseñas"
      const dirtyDossierLeads = await Lead.find({
        $or: [
          { 'dossier.consultativeHook': /reseña|estrella|calificaci[oó]n|⭐|★|natohsystems\.com/i },
          { 'dossier.primaryPain': /reseña|estrella|calificaci[oó]n|⭐|★/i },
          { 'dossier.painPoints': /reseña|estrella|calificaci[oó]n|⭐|★/i }
        ]
      });
      if (dirtyDossierLeads.length > 0) {
        let cleanedCount = 0;
        for (const dl of dirtyDossierLeads) {
          const cleanDossier = buildHeuristicDossier(dl);
          await Lead.findByIdAndUpdate(dl._id, { $set: { dossier: cleanDossier } });
          cleanedCount++;
        }
        console.log(`🧹 Sanitized ${cleanedCount} lead dossiers removing star/review mentions.`);
      }
    } catch (recErr) {
      console.warn('⚠️ Aviso en recuperación de leads:', recErr.message);
    }

    // 🔄 AUTO-START WATCHDOG: Si el contenedor o VPS se reinició y existe sesión de bot_1, levantar nexte-bot1 automáticamente
    setTimeout(async () => {
      try {
        if (!connectedBots.has('bot_1')) {
          const bot1SessionDir = path.join(__dirname, '..', 'bot', 'sessions', 'session-bot_1');
          const botPath = path.join(__dirname, '..', 'bot');
          const botScript = path.join(botPath, 'index.js');
          if (fsSync.existsSync(bot1SessionDir) && fsSync.existsSync(botScript)) {
            console.log('🚀 [AUTO-RECOVERY] Sesión de bot_1 detectada tras reinicio del servidor. Iniciando nexte-bot1 en PM2...');
            const envVars = {
              ...process.env,
              BOT_INSTANCE_ID: 'bot_1',
              AUTO_START: 'true',
              BACKEND_URL: process.env.BACKEND_URL || 'http://localhost:8484',
              HEADLESS: 'true'
            };
            exec(`pm2 describe nexte-bot1 > /dev/null 2>&1 && pm2 restart nexte-bot1 --update-env || pm2 start "${botScript}" --name nexte-bot1 --update-env`, {
              cwd: botPath,
              env: envVars
            }, (err, stdout) => {
              if (err) {
                console.warn('⚠️ [AUTO-RECOVERY] Error iniciando nexte-bot1 con pm2:', err.message);
              } else {
                console.log('✅ [AUTO-RECOVERY] nexte-bot1 levantado automáticamente en PM2.');
              }
            });
          }
        }
      } catch (autoErr) {
        console.warn('⚠️ [AUTO-RECOVERY] Error verificando bot_1:', autoErr.message);
      }
    }, 10000);
  })
  .catch((error) => {
    console.error('❌ Error conectando a MongoDB:', error);
    process.exit(1);
  });

// Esquema de validación para leads (más flexible)
const leadValidationSchema = Joi.object({
  name: Joi.string().required().min(1).max(200),
  phone: Joi.string().optional().allow('').max(50),
  address: Joi.string().optional().allow('').max(500),
  website: Joi.string().optional().allow('').max(500),
  mapsUrl: Joi.string().optional().allow('').max(1000),
  lat: Joi.number().optional().allow(null),
  lng: Joi.number().optional().allow(null),
  category: Joi.string().optional().allow('').max(200),
  rating: Joi.number().optional().allow(null),
  reviewCount: Joi.number().optional().allow(null),
  keyword: Joi.string().optional().allow('').max(200),
  location: Joi.string().optional().allow('').max(200),
  ip: Joi.string().optional().allow('').max(50),
  ua: Joi.string().optional().allow('').max(500)
});

// Middleware de validación mejorado - Silenciar errores de campos adicionales
const validateLead = (req, res, next) => {
  const { error } = leadValidationSchema.validate(req.body, {
    allowUnknown: true,  // Permitir campos adicionales
    stripUnknown: false  // No eliminar campos desconocidos
  });

  // Solo loggear errores críticos (como falta de nombre)
  if (error && error.details[0].path[0] === 'name') {
    console.log('❌ Error crítico de validación:', error.details[0].message);
    console.log('📊 Datos recibidos:', JSON.stringify(req.body, null, 2));
  }

  // Siempre continuar, incluso con errores menores
  next();
};

// Servir CRM Dashboard (WhatsApp Web Style)
app.use('/crm', express.static(path.join(__dirname, '../crm-dashboard')));

// Ruta de health check
app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
  });
});

// 🔬 Ruta pública de diagnóstico de BD (sin auth)
app.get('/health-db', async (req, res) => {
  try {
    const uri = process.env.MONGODB_URI || 'NOT SET';
    const maskedUri = uri.replace(/:([^:@]+)@/, ':****@'); // Ocultar password

    const leadsCount = await Lead.countDocuments();
    const messagesCount = await Message.countDocuments();
    const logsCount = await Log.countDocuments();

    console.log(`[HEALTH-DB] URI: ${maskedUri}`);
    console.log(`[HEALTH-DB] Leads: ${leadsCount}, Messages: ${messagesCount}, Logs: ${logsCount}`);

    res.json({
      success: true,
      mongoUri: maskedUri,
      dbState: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      dbName: mongoose.connection.name || 'unknown',
      collections: {
        leads: leadsCount,
        messages: messagesCount,
        logs: logsCount
      },
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('[HEALTH-DB ERROR]', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 🔬 Ruta de diagnóstico de base de datos
app.get('/api/db-check', async (req, res) => {
  try {
    const leadsCount = await Lead.countDocuments();
    const messagesCount = await Message.countDocuments();
    const logsCount = await Log.countDocuments();

    console.log(`[DB-CHECK] Leads: ${leadsCount}, Messages: ${messagesCount}, Logs: ${logsCount}`);

    res.json({
      success: true,
      dbState: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      collections: {
        leads: leadsCount,
        messages: messagesCount,
        logs: logsCount
      },
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('[DB-CHECK ERROR]', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ALMACENAMIENTO DE QRS EN MEMORIA (Para VPS Dashboard)
const botQRS = new Map(); // instanceId -> qrCodeString

// POST /bot/qr - Recibir QR desde el bot
app.post('/bot/qr', (req, res) => {
  const { instanceId, qr } = req.body;
  if (!instanceId || !qr) return res.status(400).send('Missing data');

  const status = botStatuses.get(instanceId) || {};
  if (status.status === 'ready' || status.status === 'authenticated') {
    return res.send('IGNORED_ALREADY_CONNECTED');
  }

  botQRS.set(instanceId, qr);

  // Actualizar también en botStatuses para que el dashboard lo vea inmediatamente
  status.status = 'qr_required';
  status.qr = qr;
  status.lastSeen = Date.now();
  botStatuses.set(instanceId, status);

  io.emit('bot_status_update', { instanceId, status: 'qr_required', qr });
  res.send('OK');
});

// POST /api/bot/generate - Generar una nueva instancia de bot
app.post('/api/bot/generate', async (req, res) => {
  try {
    console.log('🏗️ Iniciando generación de nueva instancia de bot...');

    // 1. Detectar siguiente ID
    const rootDir = path.join(__dirname, '..');
    const items = await fs.readdir(rootDir);
    const botFolders = items.filter(i => i.startsWith('bot_') && !isNaN(i.split('_')[1]));

    let nextNum = 1;
    if (botFolders.length > 0) {
      const nums = botFolders.map(f => parseInt(f.split('_')[1]));
      nextNum = Math.max(...nums) + 1;
    } else if (items.includes('bot_2')) { // Caso especial si existen carpetas sin número correlativo
      nextNum = 3;
    } else if (items.includes('bot')) {
      nextNum = 2;
    }

    const newInstanceId = `bot_${nextNum}`;
    const newBotPath = path.join(rootDir, newInstanceId);
    const templatePath = path.join(rootDir, 'bot');

    console.log(`📂 Creando carpeta ${newInstanceId} desde plantilla...`);

    // 2. Crear carpeta
    await fs.mkdir(newBotPath, { recursive: true });

    // 3. Copiar archivos esenciales (manual para evitar copiar node_modules)
    const filesToCopy = [
      'index.js',
      'package.json',
      'services',
      // No copiamos .env, lo generaremos nuevo
      // No copiamos node_modules, usaremos symlink
      // No copiamos sessions ni .wwebjs_cache
    ];

    for (const item of filesToCopy) {
      const src = path.join(templatePath, item);
      const dest = path.join(newBotPath, item);

      try {
        const stats = await fs.stat(src);
        if (stats.isDirectory()) {
          // Copia recursiva simple para directorios
          await copyDir(src, dest);
        } else {
          await fs.copyFile(src, dest);
        }
      } catch (e) {
        console.warn(`⚠️ No se pudo copiar ${item}: ${e.message}`);
      }
    }

    // 4. Crear .env personalizado
    const templateEnv = await fs.readFile(path.join(templatePath, '.env'), 'utf8');
    const lines = templateEnv.split('\n');
    const newLines = lines.map(line => {
      if (line.startsWith('BOT_INSTANCE_ID=')) return `BOT_INSTANCE_ID=${newInstanceId}`;
      if (line.startsWith('BACKEND_URL=')) return `BACKEND_URL=${process.env.BACKEND_URL || 'http://localhost:8484'}`;
      // Mantener GEMINI_API_KEY y otros
      return line;
    });

    await fs.writeFile(path.join(newBotPath, '.env'), newLines.join('\n'));

    // 5. Crear Symlink para node_modules (Ahorro de espacio masivo)
    // En Windows requiere permisos de administrador o modo desarrollador
    const targetModules = path.join(templatePath, 'node_modules');
    const destModules = path.join(newBotPath, 'node_modules');

    try {
      if (process.platform === 'win32') {
        // En Windows usamos junction para evitar líos de permisos de symlinks
        await fs.symlink(targetModules, destModules, 'junction');
      } else {
        await fs.symlink(targetModules, destModules, 'dir');
      }
      console.log('🔗 Symlink a node_modules creado.');
    } catch (e) {
      console.error('❌ Error creando symlink:', e.message);
      console.log('ℹ️ Intentando copia ligera de package.json únicamente...');
    }

    // 6. Iniciar el bot (Procurar PM2 si está disponible, sino node directo)
    console.log(`🚀 Iniciando proceso para ${newInstanceId}...`);

    // Intentar PM2 primero (vía comando shell)
    exec(`npx pm2 start index.js --name ${newInstanceId}`, { cwd: newBotPath }, (error) => {
      if (error) {
        console.warn(`⚠️ PM2 no disponible o error al iniciar: ${error.message}`);
        console.log(' iniciando con node directo (background)...');

        // Fallback a spawn independiente
        const out = fsSync.openSync(path.join(newBotPath, 'out.log'), 'a');
        const err = fsSync.openSync(path.join(newBotPath, 'out.log'), 'a');

        const botProcess = spawn('node', ['index.js'], {
          cwd: newBotPath,
          detached: true,
          stdio: ['ignore', out, err]
        });
        botProcess.unref();
      } else {
        console.log(`✅ ${newInstanceId} registrado en PM2.`);
      }
    });

    res.json({
      success: true,
      message: `Instancia ${newInstanceId} generada e iniciando...`,
      instanceId: newInstanceId
    });

  } catch (error) {
    console.error('❌ Error generando bot:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/bot/:instanceId/start - Iniciar un bot
app.post('/api/bot/:instanceId/start', async (req, res) => {
  const { instanceId } = req.params;
  console.log(`▶️ Iniciando bot ${instanceId}...`);

  try {
    // Mapear bot_1 -> /app/bot, bot_2 -> /app/bot_2, etc.
    const botFolder = instanceId === 'bot_1' ? 'bot' : instanceId;
    const botPath = path.join(__dirname, '..', botFolder);
    const botScript = path.join(botPath, 'index.js');

    // Verificar que el directorio del bot existe
    try {
      await fs.access(botPath);
    } catch {
      console.log(`❌ Bot ${instanceId} no encontrado en ${botPath}`);
      return res.status(404).json({ success: false, error: 'Configuración de bot no encontrada' });
    }

    // Verificar que el script existe
    try {
      await fs.access(botScript);
    } catch {
      console.log(`❌ Script del bot no existe: ${botScript}`);
      return res.status(404).json({ success: false, error: 'Script del bot no encontrado' });
    }

    // Iniciar el bot con pm2 (o fallback a node directo si pm2 falla)
    const pm2Name = instanceId === 'bot_1' ? 'nexte-bot1' : `nexte-${instanceId}`;

    console.log(`🔧 [BOT-START] Ejecutando inicio para ${instanceId} (script: ${botScript})...`);
    console.log(`🔧 [BOT-START] CWD: ${botPath}`);

    // Inyectar variables de entorno explícitamente y forzar AUTO_START=true
    const envVars = {
      ...process.env,
      BOT_INSTANCE_ID: instanceId,
      AUTO_START: 'true',
      BACKEND_URL: process.env.BACKEND_URL || 'http://localhost:8484'
    };

    const startDirectNode = () => {
      console.log(`⚠️ [BOT-START] PM2 no disponible o falló. Iniciando con node directo (background spawn)...`);
      try {
        const outLog = fsSync.openSync(path.join(botPath, 'out.log'), 'a');
        const errLog = fsSync.openSync(path.join(botPath, 'out.log'), 'a');

        const botProcess = spawn('node', [botScript], {
          cwd: botPath,
          env: envVars,
          detached: true,
          stdio: ['ignore', outLog, errLog]
        });
        botProcess.unref();

        console.log(`✅ [BOT-START] Proceso node (PID: ${botProcess.pid}) lanzado exitosamente para ${instanceId}`);
        botStatuses.set(instanceId, { status: 'starting', startedAt: new Date() });
        io.emit('bot_status_update', { instanceId, status: 'starting' });

        return res.json({ success: true, message: `Bot ${instanceId} iniciando con Node...` });
      } catch (nodeErr) {
        console.error(`❌ [BOT-START] Error fatal iniciando node directo para ${instanceId}:`, nodeErr);
        return res.status(500).json({ success: false, error: nodeErr.message });
      }
    };

    // Si el bot ya está conectado por Socket.IO, enviarle start_bot sin duplicar procesos
    if (connectedBots.has(instanceId)) {
      const currentStatus = botStatuses.get(instanceId) || {};
      if (currentStatus.status === 'ready' && currentStatus.wid) {
        return res.json({ success: true, message: `Bot ${instanceId} ya está conectado (+${currentStatus.wid})` });
      }
      io.to(connectedBots.get(instanceId)).emit('bot_command', { command: 'start_bot', payload: {} });
      return res.json({ success: true, message: `Comando de inicio enviado a ${instanceId} activo.` });
    }

    // Intentar PM2 primero (restart si ya existe en PM2, o start sin --watch)
    exec(`pm2 describe ${pm2Name} > /dev/null 2>&1 && pm2 restart ${pm2Name} --update-env || pm2 start "${botScript}" --name ${pm2Name} --update-env`, {
      cwd: botPath,
      env: envVars
    }, (error, stdout, stderr) => {
      if (error) {
        console.warn(`⚠️ [BOT-START] Error pm2 (${error.message}). Usando fallback node...`);
        return startDirectNode();
      }

      console.log(`✅ [BOT-START] PM2 stdout: ${stdout}`);
      console.log(`✅ [BOT-START] Bot ${instanceId} registrado en PM2 (esperando conexión socket...)`);

      botStatuses.set(instanceId, { status: 'starting', startedAt: new Date() });
      io.emit('bot_status_update', { instanceId, status: 'starting', qr: null });

      // Verificar después de 15 segundos si el bot conectó
      setTimeout(() => {
        const status = botStatuses.get(instanceId);
        if (status && status.status === 'starting') {
          console.log(`⚠️ [BOT-START] Bot ${instanceId} sigue en 'starting' después de 15s`);
        } else {
          console.log(`✅ [BOT-START] Bot ${instanceId} estado actual: ${status?.status}`);
        }
      }, 15000);

      res.json({ success: true, message: `Bot ${instanceId} iniciando... Espera a que se conecte.` });
    });
  } catch (error) {
    console.error(`❌ [BOT-START] Error general:`, error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/bot/:instanceId/generate-qr & POST /bot/:instanceId/generate-qr - Solicitar generación de QR
app.post(['/api/bot/:instanceId/generate-qr', '/bot/:instanceId/generate-qr'], async (req, res) => {
  try {
    const { instanceId } = req.params;
    console.log(`📱 [QR REQUEST] Solicitud de QR para ${instanceId}`);

    const currentBotStatus = botStatuses.get(instanceId) || {};
    if (currentBotStatus.status === 'ready' && currentBotStatus.wid) {
      botQRS.delete(instanceId);
      io.emit('bot_status_update', { instanceId, status: 'ready', wid: currentBotStatus.wid, qr: null });
      return res.json({ success: true, message: `Bot ${instanceId} ya está conectado`, status: 'ready', wid: currentBotStatus.wid, qr: null });
    }
    if (currentBotStatus.status === 'authenticated') {
      botQRS.delete(instanceId);
      return res.json({ success: true, message: `Bot ${instanceId} ya escaneó el QR y está cargando WhatsApp...`, status: 'authenticated', qr: null });
    }

    const existingQr = botQRS.get(instanceId);
    if (existingQr) {
      const status = botStatuses.get(instanceId) || {};
      status.status = 'qr_required';
      status.qr = existingQr;
      status.lastSeen = Date.now();
      botStatuses.set(instanceId, status);
      io.emit('bot_status_update', { instanceId, status: 'qr_required', qr: existingQr });
    }

    const botSocketId = connectedBots.get(instanceId);
    if (botSocketId) {
      io.to(botSocketId).emit('bot_command', { command: 'start_bot', payload: {} });
      return res.json({ success: true, message: `Comando de generación de QR enviado a ${instanceId}`, qr: existingQr || null });
    }

    // Si el bot no está conectado al socket, iniciarlo o reiniciarlo en PM2 (sin --watch y con nombre canónico)
    const botDir = instanceId === 'bot_1' ? 'bot' : instanceId;
    const pm2Name = instanceId === 'bot_1' ? 'nexte-bot1' : `nexte-${instanceId}`;
    const botPath = path.join(__dirname, '..', botDir);
    const botScript = path.join(botPath, 'index.js');
    console.log(`⚠️ Bot ${instanceId} no conectado a socket. Iniciando ${pm2Name} desde ${botScript}...`);

    const envVars = {
      ...process.env,
      BOT_INSTANCE_ID: instanceId,
      AUTO_START: 'true',
      BACKEND_URL: process.env.BACKEND_URL || 'http://localhost:8484'
    };

    exec(`pm2 describe ${pm2Name} > /dev/null 2>&1 && pm2 restart ${pm2Name} --update-env || pm2 start "${botScript}" --name ${pm2Name} --update-env`, {
      cwd: botPath,
      env: envVars
    }, (err) => {
      if (err) {
        console.error(`❌ Error iniciando ${pm2Name} con PM2:`, err.message);
      }
    });

    const currentStatus = existingQr ? 'qr_required' : 'starting';
    botStatuses.set(instanceId, { status: currentStatus, qr: existingQr || null, startedAt: new Date() });
    io.emit('bot_status_update', { instanceId, status: currentStatus, qr: existingQr || null });

    res.json({ success: true, message: `Iniciando proceso del bot ${instanceId} para generar QR...`, qr: existingQr || null });
  } catch (error) {
    console.error('Error en generate-qr endpoint:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/bot/test-send-message - Enviar un mensaje de prueba desde el bot activo
app.post('/api/bot/test-send-message', async (req, res) => {
  try {
    const { phone, message, leadName, messageNumber } = req.body;
    if (!phone || !message) {
      return res.status(400).json({ success: false, error: 'Phone and message are required' });
    }

    const activeBotId = Array.from(connectedBots.keys())[0] || 'bot_1';
    console.log(`🧪 [TEST SEND] Enviando mensaje de prueba ${messageNumber || 1} a ${phone} mediante ${activeBotId}...`);

    io.emit('command_bot', {
      instanceId: activeBotId,
      command: 'send_whatsapp_message',
      payload: {
        phone: phone,
        message: message
      }
    });

    res.json({ success: true, message: `Mensaje enviado de prueba a ${phone}` });
  } catch (error) {
    console.error('Error en test-send-message:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/bot/test-sequence - Enviar secuencia de 4 mensajes de prueba con IA
app.post('/api/bot/test-sequence', async (req, res) => {
  try {
    const { targetPhone } = req.body;
    const phone = targetPhone || '5491126642674';

    console.log(`🧪 [TEST API] Ejecutando prueba de secuencia IA hacia ${phone}...`);
    const scriptPath = path.join(__dirname, 'test-send-sequence.js');

    exec(`node "${scriptPath}" ${phone}`, (error, stdout, stderr) => {
      if (error) console.error('Error ejecutando test-send-sequence:', error.message);
      if (stdout) console.log(stdout);
    });

    res.json({ success: true, message: `Secuencia de prueba lanzada para el número ${phone}` });
  } catch (error) {
    console.error('Error en test-sequence:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/bot/:instanceId/stop - Detener un bot
app.post('/api/bot/:instanceId/stop', async (req, res) => {
  const { instanceId } = req.params;
  console.log(`⏹️ Deteniendo bot ${instanceId}...`);

  try {
    const pm2Name = instanceId === 'bot_1' ? 'nexte-bot1' : `nexte-${instanceId}`;

    exec(`pm2 stop ${pm2Name} && pm2 delete ${pm2Name}`, (error, stdout, stderr) => {
      if (error) {
        // pm2 puede dar error si el proceso no existe, pero igual lo consideramos éxito
        console.log(`⚠️ Proceso ${pm2Name} no encontrado o ya detenido`);
      }
      console.log(`✅ Bot ${instanceId} detenido`);

      // Actualizar estado y notificar por socket
      if (botStatuses) {
        botStatuses.set(instanceId, { status: 'not_running' });
      }
      io.emit('bot_status_update', { instanceId, status: 'not_running' });
      io.emit('bot_list_update', Array.from(botStatuses?.entries() || []));

      res.json({ success: true, message: `Bot ${instanceId} detenido` });
    });
  } catch (error) {
    console.error(`❌ Error en stop bot:`, error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// DELETE /api/bot/:instanceId - Eliminar una instancia de bot
app.delete('/api/bot/:instanceId', async (req, res) => {
  const { instanceId } = req.params;
  console.log(`🗑️ Eliminando bot ${instanceId}...`);

  // Proteger bot_1 de eliminación
  if (instanceId === 'bot_1' || instanceId === 'bot') {
    return res.status(400).json({ success: false, message: 'No se puede eliminar el bot principal (bot_1)' });
  }

  try {
    // Primero detener el proceso si está corriendo
    const pm2Name = `nexte-${instanceId}`;
    exec(`pm2 stop ${pm2Name} && pm2 delete ${pm2Name}`, async () => {
      // Eliminar el directorio del bot
      const botPath = path.join(__dirname, '..', instanceId);

      try {
        await fs.rm(botPath, { recursive: true, force: true });
        console.log(`✅ Bot ${instanceId} eliminado completamente`);

        // Actualizar estado
        if (botStatuses) {
          botStatuses.delete(instanceId);
        }
        io.emit('bot_list_update', Array.from(botStatuses?.entries() || []));

        res.json({ success: true, message: `Bot ${instanceId} eliminado` });
      } catch (fsError) {
        console.error(`❌ Error eliminando directorio:`, fsError);
        res.status(500).json({ success: false, message: 'Error eliminando archivos del bot' });
      }
    });
  } catch (error) {
    console.error(`❌ Error en delete bot:`, error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/bots/list - Listar todos los bots y sus estados
app.get('/api/bots/list', async (req, res) => {
  try {
    // Detectar carpetas de bots existentes
    const rootDir = path.join(__dirname, '..');
    const items = await fs.readdir(rootDir);

    // Buscar carpetas de bot (bot, bot_2, bot_3, etc.)
    const botFolders = items.filter(i => i === 'bot' || (i.startsWith('bot_') && !isNaN(i.split('_')[1])));

    // Mapear a los IDs esperados por el dashboard
    const expectedBots = botFolders.map(folder => folder === 'bot' ? 'bot_1' : folder);

    // Asegurar que botStatuses tenga entradas para todos los bots detectados
    for (const botId of expectedBots) {
      if (!botStatuses.has(botId)) {
        botStatuses.set(botId, { status: 'not_running' });
      }
    }

    // Convertir a array de objetos con instanceId (formato que espera el frontend)
    const botsArray = Array.from(botStatuses.entries())
      .map(([id, statusObj]) => ({
        instanceId: id,
        status: statusObj.status || 'not_running',
        wid: statusObj.wid || null,
        qr: statusObj.qr || null,
        lastSeen: statusObj.lastSeen || null,
        lastSentInfo: statusObj.lastSentInfo || null,
        limits: statusObj.limits || null,
        battery: statusObj.battery || null,
        statusInfo: statusObj.statusInfo || null
      }))
      .sort((a, b) => {
        const numA = parseInt(a.instanceId.replace('bot_', '').replace('bot', '1')) || 99;
        const numB = parseInt(b.instanceId.replace('bot_', '').replace('bot', '1')) || 99;
        return numA - numB;
      });

    console.log('📋 Bots list:', botsArray.map(b => `${b.instanceId}:${b.status}`).join(', '));
    res.json({ success: true, bots: botsArray });
  } catch (error) {
    console.error('❌ Error listando bots:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Helper para copiar directorios recursivamente
async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

// GET /bot/:instanceId/qr - Ver QR en navegador (Dashboard simple)
app.get('/bot/:instanceId/qr', (req, res) => {
  const { instanceId } = req.params;
  const qr = botQRS.get(instanceId);

  if (!qr) return res.send('<h2>⏳ Esperando QR... (Revisa si el bot inició)</h2><script>setTimeout(()=>location.reload(), 2000)</script>');

  // Renderizar QR usando librería 'qrcode' (cdn)
  res.send(`
    <html>
      <head><title>QR ${instanceId}</title></head>
      <body style="display:flex;flex-direction:column;align-items:center;font-family:sans-serif;background:#f0f2f5;padding:50px;">
        <h1>Escanea con WhatsApp (${instanceId})</h1>
        <div id="qrcode"></div>
        <p>Actualizando automáticamente...</p>
        <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
        <script>
          new QRCode(document.getElementById("qrcode"), "${qr}");
          setTimeout(() => location.reload(), 5000); // Refrescar cada 5s por si cambia
        </script>
      </body>
    </html>
  `);
});

// Ruta del dashboard
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '../crm-dashboard/index.html'));
});

// Servir archivo JSON de leads
app.get('/data/leads.json', async (req, res) => {
  try {
    const jsonPath = path.join(__dirname, 'data/leads.json');
    const content = await fs.readFile(jsonPath, 'utf8');
    res.setHeader('Content-Type', 'application/json');
    res.send(content);
  } catch (error) {
    console.error('Error sirviendo JSON:', error);
    res.status(500).json({ error: 'Error leyendo archivo JSON' });
  }
});

// Manejar solicitudes OPTIONS para CORS
app.options('/data/leads.json', (req, res) => {
  res.status(200).end();
});

// Actualizar archivo JSON de leads
app.post('/data/leads.json', async (req, res) => {
  try {
    const jsonPath = path.join(__dirname, 'data/leads.json');
    const data = req.body;

    // Asegurar que el directorio existe
    const dir = path.dirname(jsonPath);
    await fs.mkdir(dir, { recursive: true });

    // Guardar el JSON
    await fs.writeFile(jsonPath, JSON.stringify(data, null, 2));

    console.log('✅ Archivo JSON actualizado');
    res.json({ success: true, message: 'JSON actualizado correctamente' });
  } catch (error) {
    console.error('Error actualizando JSON:', error);
    res.status(500).json({ error: 'Error actualizando archivo JSON' });
  }
});

// NOTA: POST /ingest consolidado en la línea 415 con calificación móvil, auditoría web y Dossier IA.

// GET /messages/by-phone/:phone - Buscar mensajes por número de teléfono
app.get('/messages/by-phone/:phone', async (req, res) => {
  try {
    const { phone } = req.params;

    // Buscar mensajes que coincidan con el número (con diferentes formatos)
    const messages = await Message.find({
      $or: [
        { phone: phone },
        { phone: phone.replace(/^549/, '') }, // Sin prefijo 549
        { phone: phone.replace(/^54/, '') }, // Sin prefijo 54
        { phone: phone.replace(/^0/, '') }, // Sin 0 inicial
        { phone: phone.replace(/\D/g, '') } // Solo números
      ]
    }).sort({ sentAt: -1 });

    res.json({
      success: true,
      messages: messages,
      count: messages.length
    });

  } catch (error) {
    console.error('Error buscando mensajes por teléfono:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /lead/by-phone/:phone & GET /api/lead/by-phone/:phone - Buscar lead por teléfono
app.get(['/lead/by-phone/:phone', '/api/lead/by-phone/:phone'], async (req, res) => {
  try {
    const rawPhone = decodeURIComponent(req.params.phone);
    const cleanDigits = rawPhone.replace('@c.us', '').replace(/\D/g, '');
    const suffix = cleanDigits.length >= 8 ? cleanDigits.slice(-8) : cleanDigits;

    let lead = await Lead.findOne({
      $or: [
        { phone: rawPhone },
        { phone: cleanDigits },
        { phone: new RegExp(suffix + '$') }
      ]
    });

    // Si no se encontró por teléfono directo (ej. es un LID o número temporal), buscar en historial de mensajes
    if (!lead) {
      const msg = await Message.findOne({
        leadId: { $ne: null },
        $or: [
          { phone: rawPhone },
          { phone: cleanDigits },
          { whatsappMessageId: new RegExp(cleanDigits) },
          { 'metadata.originalJid': `${cleanDigits}@lid` }
        ]
      }).populate('leadId');
      if (msg && msg.leadId) {
        lead = msg.leadId;
      }
    }

    if (!lead) {
      // Buscar si algún mensaje con este número tiene leadName que coincida con Leads
      const msgWithName = await Message.findOne({ phone: rawPhone, leadName: { $exists: true, $ne: '' } });
      if (msgWithName && msgWithName.leadName && msgWithName.leadName !== rawPhone) {
        lead = await Lead.findOne({ name: msgWithName.leadName });
      }
    }

    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead no encontrado' });
    }

    res.json({ success: true, lead });
  } catch (error) {
    console.error('Error buscando lead por teléfono:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// PUT /lead/by-phone/:phone & PUT /api/lead/by-phone/:phone - Actualizar lead por teléfono
app.put(['/lead/by-phone/:phone', '/api/lead/by-phone/:phone'], async (req, res) => {
  try {
    const rawPhone = decodeURIComponent(req.params.phone);
    const cleanDigits = rawPhone.replace('@c.us', '').replace(/\D/g, '');
    const suffix = cleanDigits.length >= 8 ? cleanDigits.slice(-8) : cleanDigits;

    const updateData = { ...(req.body || {}), lastContactAt: new Date() };
    let lead = await Lead.findOneAndUpdate(
      {
        $or: [
          { phone: rawPhone },
          { phone: cleanDigits },
          { phone: new RegExp(suffix + '$') }
        ]
      },
      { $set: updateData },
      { new: true }
    );

    if (!lead && cleanDigits.length >= 12) {
      const lidMsg = await Message.findOne({
        leadId: { $ne: null },
        $or: [
          { whatsappMessageId: new RegExp(cleanDigits) },
          { 'metadata.originalJid': `${cleanDigits}@lid` }
        ]
      });
      if (lidMsg && lidMsg.leadId) {
        lead = await Lead.findByIdAndUpdate(lidMsg.leadId, { $set: updateData }, { new: true });
      }
    }

    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead no encontrado' });
    }

    if (global.io) {
      global.io.emit('lead_updated', lead);
    }

    res.json({ success: true, lead });
  } catch (error) {
    console.error('Error actualizando lead por teléfono:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// PUT /api/lead/:id/bot-control - Manejar pausa de IA y etiquetas desde el Chat del CRM
app.put(['/api/lead/:id/bot-control', '/lead/:id/bot-control'], async (req, res) => {
  try {
    const { id } = req.params;
    const { botPaused, tags, labels, manualIntervention } = req.body;

    const updateFields = {};
    if (botPaused !== undefined) {
      updateFields.botPaused = botPaused;
      if (botPaused) updateFields.botPausedAt = new Date();
    }
    if (tags !== undefined) updateFields.tags = tags;
    if (labels !== undefined) updateFields.labels = labels;
    if (manualIntervention !== undefined) updateFields.manualIntervention = manualIntervention;

    const updatedLead = await Lead.findByIdAndUpdate(
      id,
      { $set: updateFields },
      { new: true }
    );

    if (!updatedLead) {
      return res.status(404).json({ success: false, message: 'Lead no encontrado' });
    }

    if (global.io) {
      global.io.emit('lead_updated', updatedLead);
    }

    res.json({ success: true, lead: updatedLead });
  } catch (error) {
    console.error('Error actualizando bot-control del lead:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /lead/check-messages - DOBLE CHECK DE SEGURIDAD 🛡️
// Verifica si ya existen mensajes SALIENTES enviados a este teléfono en la BD
app.get('/lead/check-messages', async (req, res) => {
  try {
    const { phone } = req.query;
    if (!phone) return res.status(400).json({ error: 'Phone required' });

    const cleanPhone = String(phone).replace(/\D/g, '');
    const suffix = cleanPhone.length >= 8 ? cleanPhone.slice(-8) : cleanPhone;

    // Buscar únicamente mensajes SALIENTES enviados por nosotros a este teléfono
    const existingOutboundMessages = await Message.countDocuments({
      $and: [
        {
          $or: [
            { phone: phone },
            { phone: cleanPhone },
            { phone: new RegExp(suffix + '$') }
          ]
        },
        {
          $or: [
            { fromMe: true },
            { direction: 'outbound' },
            { type: { $in: ['oferta_servicio', 'respuesta_automatica', 'mensaje_manual'] } },
            { messageNumber: { $gt: 0 } }
          ]
        }
      ]
    });

    // También verificar si el lead ya está marcado como contactado
    const leadContacted = await Lead.findOne({
      $or: [
        { phone: phone },
        { phone: cleanPhone },
        { phone: new RegExp(suffix + '$') }
      ],
      status: { $in: ['contacted', 'interested', 'not_interested', 'completed'] }
    });

    res.json({
      safeToSend: existingOutboundMessages === 0 && !leadContacted,
      existingMessages: existingOutboundMessages,
      leadStatus: leadContacted ? leadContacted.status : 'clean',
      reason: existingOutboundMessages > 0 ? 'existing_messages' : (leadContacted ? 'lead_already_contacted' : null)
    });
  } catch (error) {
    console.error('Error en check-messages:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET /lead/is-campaign-lead - VERIFICACIÓN DE SEGURIDAD ABSOLUTA 🛡️
// Determina si un número que escribe pertenece a la campaña de Rascafull o es un contacto ajeno/personal
app.get(['/lead/is-campaign-lead', '/api/lead/is-campaign-lead'], async (req, res) => {
  try {
    const { phone } = req.query;
    if (!phone) return res.status(400).json({ isCampaignLead: false, error: 'Phone required' });

    const cleanPhone = String(phone).replace('@c.us', '').replace(/\D/g, '');
    if (cleanPhone.length < 6) {
      return res.json({ isCampaignLead: false, reason: 'invalid_phone' });
    }
    const suffix = cleanPhone.length >= 8 ? cleanPhone.slice(-8) : cleanPhone;

    // 1. Buscar si el Lead existe en MongoDB (colección de prospectos de Google Maps o vía @lid en Message)
    let lead = await Lead.findOne({
      $or: [
        { phone: phone },
        { phone: cleanPhone },
        { phone: new RegExp(suffix + '$') }
      ]
    });

    if (!lead && cleanPhone.length >= 12) {
      const lidMsg = await Message.findOne({
        leadId: { $ne: null },
        $or: [
          { whatsappMessageId: new RegExp(cleanPhone) },
          { 'metadata.originalJid': `${cleanPhone}@lid` }
        ]
      }).populate('leadId');
      if (lidMsg && lidMsg.leadId) {
        lead = lidMsg.leadId;
      }
    }

    // Si NO existe en la base de datos de leads de Maps -> 100% CONTACTO PERSONAL / AJENO
    if (!lead) {
      return res.json({ 
        isCampaignLead: false, 
        reason: 'not_in_lead_database',
        message: 'El número no existe en la base de datos de prospectos.' 
      });
    }

    const effectiveLeadPhone = String(lead.phone || cleanPhone).replace(/\D/g, '');
    const effectiveSuffix = effectiveLeadPhone.length >= 8 ? effectiveLeadPhone.slice(-8) : effectiveLeadPhone;

    // 2. Si existe en la BD de leads, verificar si alguna vez se le envió un mensaje saliente
    const hasOutbound = await Message.exists({
      $and: [
        {
          $or: [
            { leadId: lead._id },
            { phone: effectiveLeadPhone },
            { phone: new RegExp(effectiveSuffix + '$') }
          ]
        },
        {
          $or: [
            { fromMe: true },
            { direction: 'outbound' },
            { type: { $in: ['oferta_servicio', 'respuesta_automatica', 'mensaje_manual'] } },
            { messageNumber: { $gt: 0 } }
          ]
        }
      ]
    });

    const isContactedStatus = ['contacted', 'interested', 'not_interested', 'completed'].includes(lead.status);

    if (hasOutbound || isContactedStatus) {
      return res.json({
        isCampaignLead: true,
        leadId: lead._id,
        leadName: lead.name,
        resolvedPhone: effectiveLeadPhone,
        status: lead.status,
        botPaused: lead.botPaused || false,
        manualIntervention: lead.manualIntervention || false
      });
    }

    // Si está en la BD pero en estado 'pending' y NUNCA se le envió mensaje -> NO responder aún
    return res.json({
      isCampaignLead: false,
      reason: 'never_contacted',
      message: 'El lead está en la base pero nunca recibió un mensaje de la campaña.'
    });
  } catch (error) {
    console.error('Error en is-campaign-lead:', error);
    res.status(500).json({ isCampaignLead: false, error: error.message });
  }
});

// GET /api/next - Obtener el siguiente lead para el bot de WhatsApp (soporta multi-bot)
app.get('/api/next', async (req, res) => {
  try {
    const instanceId = req.query.instanceId || 'unknown_bot';
    const lead = await Lead.getNextLead(instanceId);

    if (!lead) {
      // Obtener información de la cola para el log
      const pendingLeads = await Lead.countDocuments({ status: 'pending' });
      const totalLeads = await Lead.countDocuments();

      return res.status(404).json({
        success: false,
        message: 'No hay leads sin website disponibles',
        queue: {
          pending: pendingLeads,
          total: totalLeads
        }
      });
    }

    // 🌐 WEBSITE AUDITOR: Auditar código web en tiempo real si el lead tiene sitio y no ha sido auditado
    if (lead.website && (!lead.webAudit || !lead.webAudit.auditedAt)) {
      try {
        console.log(`🌐 [AUTO-AUDIT] Ejecutando WebsiteAuditor para ${lead.name} (${lead.website})...`);
        const auditRes = await websiteAuditor.audit(lead.website);
        lead.webAudit = auditRes;
        await lead.save();
      } catch (auditErr) {
        console.warn(`⚠️ Error en auto-auditoría web para ${lead.name}:`, auditErr.message);
      }
    }

    // Obtener información de la cola
    const pendingLeads = await Lead.countDocuments({ status: 'pending' });
    const totalLeads = await Lead.countDocuments();

    res.json({
      success: true,
      lead: {
        id: lead._id,
        name: lead.name,
        phone: lead.phone,
        address: lead.address,
        website: lead.website,
        category: lead.category,
        rating: lead.rating,
        reviewCount: lead.reviewCount,
        keyword: lead.keyword,
        status: lead.status,
        webAudit: lead.webAudit || null
      },
      queue: {
        pending: pendingLeads,
        total: totalLeads
      }
    });

  } catch (error) {
    console.error('Error obteniendo siguiente lead:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/conversations - Obtener historial unificado (CRM)
app.get('/api/conversations', async (req, res) => {
  try {
    const { page = 1, limit = 50, status, instanceId, sentFromNumber, phone } = req.query;

    const query = {};
    if (status) query.status = status;
    if (instanceId) query.instanceId = instanceId; // Filtrar por bot (bot_1, bot_2)
    if (sentFromNumber) query.sentFromNumber = sentFromNumber; // Filtrar por número de origen
    if (phone) query.phone = { $regex: phone, $options: 'i' }; // Búsqueda de lead

    // Obtener mensajes de la DB
    const messages = await Message.find(query)
      .populate('leadId')
      .sort({ sentAt: -1 }) // Más recientes primero
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    // Obtener total para paginación
    const total = await Message.countDocuments(query);

    res.json({
      success: true,
      data: messages,
      pagination: {
        total,
        page: parseInt(page),
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Error fetching conversations:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/fix-message-directions - Corregir fromMe en mensajes de prospección en MongoDB
app.post(['/api/fix-message-directions', '/fix-message-directions'], async (req, res) => {
  try {
    const result = await Message.updateMany(
      {
        $or: [
          { type: { $in: ['oferta_servicio', 'respuesta_automatica', 'mensaje_manual'] } },
          { messageNumber: { $gt: 0 } },
          { 'metadata.generatedByAI': true },
          { 'metadata.envioAutomatico': true }
        ]
      },
      { $set: { fromMe: true, 'metadata.fromMe': true } }
    );
    console.log(`🔧 [FIX DIRECTIONS] ${result.modifiedCount} mensajes corregidos a fromMe: true.`);
    res.json({ success: true, modifiedCount: result.modifiedCount });
  } catch (error) {
    console.error('Error en fix-message-directions:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/fix-lid-messages - Vincular mensajes de WhatsApp Business (LID números largos) con el Lead real
app.post(['/api/fix-lid-messages', '/fix-lid-messages'], async (req, res) => {
  try {
    const lidMessages = await Message.find({
      $or: [
        { phone: { $regex: /^\d{14,17}$/ } },
        { leadName: { $regex: /^\+?\d{14,17}$/ } },
        { leadId: null }
      ]
    }).limit(200);

    let fixedCount = 0;

    for (const msg of lidMessages) {
      // Buscar si existe un lead contactado por la misma instancia alrededor del mismo horario
      const msgTime = msg.sentAt || msg.timestamp || msg.createdAt;
      if (!msgTime) continue;

      const timeWindowStart = new Date(new Date(msgTime).getTime() - 20 * 60 * 1000);
      const timeWindowEnd = new Date(new Date(msgTime).getTime() + 20 * 60 * 1000);

      // Buscar mensaje de la misma instancia dentro de la ventana de tiempo que SÍ tenga leadId
      const matchedMsg = await Message.findOne({
        instanceId: msg.instanceId,
        leadId: { $ne: null },
        sentAt: { $gte: timeWindowStart, $lte: timeWindowEnd }
      }).populate('leadId');

      if (matchedMsg && matchedMsg.leadId) {
        msg.leadId = matchedMsg.leadId._id;
        msg.leadName = matchedMsg.leadId.name || matchedMsg.leadId.businessName;
        msg.phone = matchedMsg.leadId.phone.replace(/\D/g, '');
        await msg.save();
        fixedCount++;
      } else if (msg.instanceId) {
        // Buscar lead contactado por la misma instancia recientemente
        const recentLead = await Lead.findOne({
          assignedToInstance: msg.instanceId,
          status: { $in: ['contacted', 'interested', 'not_interested', 'completed'] }
        }).sort({ lastContactAt: -1 });

        if (recentLead) {
          msg.leadId = recentLead._id;
          msg.leadName = recentLead.name || recentLead.businessName;
          msg.phone = recentLead.phone.replace(/\D/g, '');
          await msg.save();
          fixedCount++;
        }
      }
    }

    console.log(`🔧 [FIX LIDs] ${fixedCount} mensajes LID re-vinculados con su Lead real.`);
    res.json({ success: true, fixedCount });
  } catch (error) {
    console.error('Error en fix-lid-messages:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/lead/:leadId/audit-web & POST /lead/:leadId/audit-web - Forzar auditoría técnica de web de un lead
app.post(['/api/lead/:leadId/audit-web', '/lead/:leadId/audit-web'], async (req, res) => {
  try {
    const { leadId } = req.params;
    const lead = await Lead.findById(leadId);
    if (!lead) return res.status(404).json({ success: false, error: 'Lead no encontrado' });
    if (!lead.website) return res.status(400).json({ success: false, error: 'El lead no posee sitio web registrado' });

    console.log(`🌐 [MANUAL AUDIT] Ejecutando WebsiteAuditor para ${lead.name} (${lead.website})...`);
    const auditRes = await websiteAuditor.audit(lead.website);
    lead.webAudit = auditRes;
    lead.markModified('webAudit');
    await lead.save();

    // Notificar en tiempo real por WebSocket
    io.emit('lead_updated', { leadId: lead._id, lead });

    res.json({ success: true, message: 'Auditoría web completada', webAudit: lead.webAudit });
  } catch (error) {
    console.error('Error en audit-web endpoint:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/leads/re-audit-all & POST /leads/re-audit-all - Auditar masivamente todos los leads con sitio web
app.post(['/api/leads/re-audit-all', '/leads/re-audit-all'], async (req, res) => {
  try {
    const leadsWithWeb = await Lead.find({ website: { $exists: true, $ne: '' } });
    
    // Procesar en background
    (async () => {
      console.log(`🚀 [BULK AUDIT] Re-auditando ${leadsWithWeb.length} sitios web en background...`);
      for (const lead of leadsWithWeb) {
        try {
          const auditRes = await websiteAuditor.audit(lead.website);
          lead.webAudit = auditRes;
          lead.markModified('webAudit');
          await lead.save();
          io.emit('lead_updated', { leadId: lead._id, lead });
          await new Promise(r => setTimeout(r, 1000));
        } catch (e) {
          console.warn(`Error auditando ${lead.name}:`, e.message);
        }
      }
      console.log(`✅ [BULK AUDIT] Re-auditoría masiva completada exitosamente`);
    })();

    res.json({ 
      success: true, 
      message: `Iniciada re-auditoría automática en segundo plano para ${leadsWithWeb.length} negocios`, 
      total: leadsWithWeb.length 
    });
  } catch (error) {
    console.error('Error en bulk re-audit:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// PUT /lead/:id/status - Actualizar estado de un lead
app.put('/lead/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const {
      status,
      whatsappResponse,
      contactedByNumber,
      contactedByInstance,
      templateVariantUsed,
      respondedToTemplate,
      tags,
      labels,
      botPaused,
      manualIntervention,
      notes
    } = req.body;

    if (id === 'undefined' || !id) {
      return res.status(400).json({
        error: 'ID de lead inválido o no proporcionado'
      });
    }

    const lead = await Lead.findById(id);
    if (!lead) {
      return res.status(404).json({
        error: 'Lead no encontrado'
      });
    }

    // Actualizar estado
    if (status) {
      lead.status = status;
      lead.lastContactAt = new Date();
    }

    // 🔑 MULTI-BOT: Guardar qué número/instancia contactó
    if (contactedByNumber) {
      lead.contactedByNumber = contactedByNumber;
    }
    if (contactedByInstance) {
      lead.contactedByInstance = contactedByInstance;
    }

    // Actualizar respuesta de WhatsApp si se proporciona
    if (whatsappResponse) {
      lead.whatsappResponse = whatsappResponse;
      lead.lastContactAt = new Date();
    }

    // Actualizar campos de A/B testing
    if (templateVariantUsed !== undefined && templateVariantUsed !== null) {
      lead.templateVariantUsed = templateVariantUsed;
    }
    if (respondedToTemplate !== undefined) {
      lead.respondedToTemplate = respondedToTemplate;
    }

    // 🏷️ Control de Etiquetas y Pausa
    if (tags && Array.isArray(tags)) {
      lead.tags = tags;
    }
    if (labels && Array.isArray(labels)) {
      lead.labels = labels;
    }
    if (botPaused !== undefined) {
      lead.botPaused = botPaused;
      if (botPaused) lead.botPausedAt = new Date();
    }
    if (manualIntervention !== undefined) {
      lead.manualIntervention = manualIntervention;
    }
    if (notes) {
      lead.notes = notes;
    }

    await lead.save();

    // 📊 Actualizar último envío en botStatuses para el Dashboard
    const activeInstance = contactedByInstance || lead.contactedByInstance || lead.assignedToInstance || 'bot_1';
    if (botStatuses && botStatuses.has(activeInstance)) {
      const bStatus = botStatuses.get(activeInstance) || {};
      bStatus.lastSentInfo = {
        leadName: lead.name,
        phone: lead.phone,
        time: new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
      };
      botStatuses.set(activeInstance, bStatus);
      io.emit('bot_status_update', { instanceId: activeInstance, ...bStatus });
    }

    res.json({
      success: true,
      message: 'Lead actualizado correctamente',
      lead: {
        id: lead._id,
        name: lead.name,
        status: lead.status,
        lastContactAt: lead.lastContactAt,
        templateVariantUsed: lead.templateVariantUsed,
        respondedToTemplate: lead.respondedToTemplate
      }
    });

  } catch (error) {
    console.error('Error actualizando lead:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// NOTA: PUT /lead/by-phone/:phone consolidado arriba en línea 1605.

// GET /api/stats - Obtener estadísticas del sistema
app.get('/api/stats', async (req, res) => {
  try {
    const totalLeads = await Lead.countDocuments();
    const leadsWithPhone = await Lead.countDocuments({ phone: { $exists: true, $ne: '' } });
    const leadsWithoutPhone = await Lead.countDocuments({
      $or: [{ phone: { $exists: false } }, { phone: '' }]
    });
    const contactedLeads = await Lead.countDocuments({ status: 'contacted' });
    const interestedLeads = await Lead.countDocuments({ status: 'interested' });
    const notInterestedLeads = await Lead.countDocuments({ status: 'not_interested' });
    const pendingLeads = await Lead.countDocuments({ status: 'pending' });

    const totalMessages = await Message.countDocuments();
    const sentMessages = await Message.countDocuments({ status: 'sent' });
    const deliveredMessages = await Message.countDocuments({ status: 'delivered' });
    const readMessages = await Message.countDocuments({ status: 'read' });

    res.json({
      success: true,
      stats: {
        total_leads: totalLeads,
        leads_with_phone: leadsWithPhone,
        leads_without_phone: leadsWithoutPhone,
        contacted_leads: contactedLeads,
        interested_leads: interestedLeads,
        not_interested_leads: notInterestedLeads,
        pending_leads: pendingLeads,
        total_messages: totalMessages,
        sent_messages: sentMessages,
        delivered_messages: deliveredMessages,
        read_messages: readMessages,
        last_updated: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('Error obteniendo estadísticas:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/stats/bots - Estadísticas detalladas por bot con tiempo estimado y rechazos
app.get('/api/stats/bots', async (req, res) => {
  try {
    // 1. Leads pendientes (para calcular tiempo estimado)
    const pendingLeads = await Lead.countDocuments({ status: 'pending' });
    const queuedLeads = await Lead.countDocuments({ status: 'queued' });

    // 2. Obtener configuración de delays
    const config = await Config.findOne({ key: 'global_bot_settings' });
    const delayMin = config?.settings?.delays?.min || 45;
    const delayMax = config?.settings?.delays?.max || 90;
    const avgDelaySeconds = (delayMin + delayMax) / 2;

    // 3. Calcular tiempo estimado (cada lead = 8 mensajes × delay promedio)
    const messagesPerLead = 8;
    const estimatedSecondsPerLead = avgDelaySeconds * messagesPerLead;
    const totalEstimatedSeconds = pendingLeads * estimatedSecondsPerLead;

    // Considerar que hay múltiples bots activos
    const activeBots = botStatuses.size || 1;
    const adjustedEstimatedSeconds = Math.ceil(totalEstimatedSeconds / Math.max(activeBots, 1));

    // 4. Mensajes por bot (agrupados por instanceId)
    const messagesByBot = await Message.aggregate([
      {
        $group: {
          _id: '$instanceId',
          total: { $sum: 1 },
          sent: { $sum: { $cond: [{ $eq: ['$status', 'sent'] }, 1, 0] } },
          delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
          read: { $sum: { $cond: [{ $eq: ['$status', 'read'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
          today: {
            $sum: {
              $cond: [
                { $gte: ['$sentAt', new Date(new Date().setHours(0, 0, 0, 0))] },
                1, 0
              ]
            }
          }
        }
      },
      { $sort: { total: -1 } }
    ]);

    // 5. Estadísticas de rechazos
    const phoneBounced = await Lead.countDocuments({ phoneBounced: true });
    const phoneInvalid = await Lead.countDocuments({ phoneInvalid: true });
    const noWhatsApp = await Lead.countDocuments({
      phoneValidated: true,
      whatsappRegistered: false
    });
    const withWebsite = await Lead.countDocuments({ hasWebsite: true });

    // 6. Razones de rechazo agrupadas
    const rejectionReasons = await Lead.aggregate([
      {
        $match: {
          $or: [
            { phoneBounced: true },
            { phoneInvalid: true },
            { validationError: { $exists: true, $ne: '' } }
          ]
        }
      },
      {
        $group: {
          _id: {
            $cond: [
              { $eq: ['$phoneBounced', true] },
              'Número rebotado',
              {
                $cond: [
                  { $eq: ['$phoneInvalid', true] },
                  'Número inválido',
                  { $ifNull: ['$validationError', 'Error desconocido'] }
                ]
              }
            ]
          },
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1 } }
    ]);

    // 7. Leads contactados por cada bot
    const leadsByBot = await Lead.aggregate([
      {
        $match: { contactedByInstance: { $exists: true, $ne: '' } }
      },
      {
        $group: {
          _id: '$contactedByInstance',
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1 } }
    ]);

    res.json({
      success: true,
      stats: {
        // Tiempo estimado
        estimated: {
          totalSeconds: adjustedEstimatedSeconds,
          hours: Math.floor(adjustedEstimatedSeconds / 3600),
          minutes: Math.floor((adjustedEstimatedSeconds % 3600) / 60),
          seconds: adjustedEstimatedSeconds % 60,
          pendingLeads,
          queuedLeads,
          activeBots: Math.max(activeBots, 1)
        },
        // Mensajes por bot
        bots: messagesByBot.map(b => ({
          instanceId: b._id || 'unknown',
          total: b.total,
          today: b.today,
          sent: b.sent,
          delivered: b.delivered,
          read: b.read,
          failed: b.failed
        })),
        // Leads contactados por bot
        leadsByBot: leadsByBot.map(l => ({
          instanceId: l._id,
          count: l.count
        })),
        // Rechazos
        rejections: {
          total: phoneBounced + phoneInvalid + noWhatsApp + withWebsite,
          byType: {
            phoneBounced,
            phoneInvalid,
            noWhatsApp,
            withWebsite
          },
          reasons: rejectionReasons.map(r => ({
            reason: r._id,
            count: r.count
          }))
        }
      }
    });
  } catch (error) {
    console.error('Error obteniendo estadísticas de bots:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// 🤖 Aliases para control de bots (compatibilidad sin /api)
app.post('/bot/:instanceId/start', (req, res) => res.redirect(307, `/api/bot/${req.params.instanceId}/start`));
app.post('/bot/:instanceId/stop', (req, res) => res.redirect(307, `/api/bot/${req.params.instanceId}/stop`));

// POST /api/bot/create - Crear nueva instancia de bot para VPS
app.post('/api/bot/create', async (req, res) => {
  try {
    const { botName } = req.body;
    const baseDir = path.resolve(__dirname, '..');

    // Determinar el próximo número de bot
    const existingBots = (await fs.readdir(baseDir))
      .filter(f => f.startsWith('bot_') || f === 'bot')
      .length;

    const newBotNumber = existingBots + 1;
    const newBotId = botName || `bot_${newBotNumber}`;
    const newBotPath = path.join(baseDir, newBotId);
    const sourceBotPath = path.join(baseDir, 'bot'); // bot_1 es el template

    // Verificar que no exista ya
    try {
      await fs.access(newBotPath);
      return res.status(400).json({
        error: 'Bot ya existe',
        message: `La carpeta ${newBotId} ya existe`
      });
    } catch (e) {
      // Si no existe, continuamos (es lo esperado)
    }

    // Crear directorio
    await fs.mkdir(newBotPath, { recursive: true });

    // Archivos esenciales a copiar
    const filesToCopy = [
      'index.js',
      'package.json',
      'package-lock.json'
    ];

    // Copiar archivos
    for (const file of filesToCopy) {
      try {
        const content = await fs.readFile(path.join(sourceBotPath, file));
        await fs.writeFile(path.join(newBotPath, file), content);
      } catch (e) {
        console.warn(`No se pudo copiar ${file}:`, e.message);
      }
    }

    // Copiar carpeta services
    const servicesSource = path.join(sourceBotPath, 'services');
    const servicesDest = path.join(newBotPath, 'services');
    await fs.mkdir(servicesDest, { recursive: true });

    try {
      const serviceFiles = await fs.readdir(servicesSource);
      for (const file of serviceFiles) {
        const srcPath = path.join(servicesSource, file);
        const stat = await fs.stat(srcPath);
        if (stat.isFile()) {
          await fs.copyFile(srcPath, path.join(servicesDest, file));
        }
      }
    } catch (e) {
      console.warn('Error copiando services:', e.message);
    }

    // Leer .env del bot template y modificar INSTANCE_ID
    let envContent = '';
    try {
      envContent = await fs.readFile(path.join(sourceBotPath, '.env'), 'utf8');
      // Reemplazar INSTANCE_ID
      envContent = envContent.replace(
        /INSTANCE_ID=.*/g,
        `INSTANCE_ID=${newBotId}`
      );
      // Si no existe, agregarlo
      if (!envContent.includes('INSTANCE_ID=')) {
        envContent += `\nINSTANCE_ID=${newBotId}\n`;
      }
    } catch (e) {
      // Crear .env básico
      envContent = `
INSTANCE_ID=${newBotId}
SERVER_URL=http://localhost:8484
GEMINI_API_KEY=${process.env.GEMINI_API_KEY || 'your-api-key'}
`.trim();
    }

    await fs.writeFile(path.join(newBotPath, '.env'), envContent);

    // Crear carpeta sessions vacía
    await fs.mkdir(path.join(newBotPath, 'sessions'), { recursive: true });

    // Generar script de inicio para PM2
    const pm2Config = {
      name: newBotId,
      script: 'index.js',
      cwd: newBotPath,
      env: {
        NODE_ENV: 'production',
        INSTANCE_ID: newBotId
      },
      watch: false,
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000
    };

    // Guardar configuración PM2 individual
    await fs.writeFile(
      path.join(newBotPath, 'ecosystem.config.js'),
      `module.exports = { apps: [${JSON.stringify(pm2Config, null, 2)}] };`
    );

    // Crear script de inicio rápido
    const startScript = `
#!/bin/bash
cd "${newBotPath}"
npm install
pm2 start ecosystem.config.js
`.trim();

    await fs.writeFile(path.join(newBotPath, 'start.sh'), startScript);

    // Script para Windows
    const startScriptWin = `
@echo off
cd /d "${newBotPath}"
call npm install
call pm2 start ecosystem.config.js
`.trim();

    await fs.writeFile(path.join(newBotPath, 'start.bat'), startScriptWin);

    // Log de creación
    log(`Nueva instancia de bot creada: ${newBotId}`, 'info', 'server');

    // Notificar via WebSocket
    io.emit('bot_created', { instanceId: newBotId, path: newBotPath });

    res.json({
      success: true,
      message: `Bot ${newBotId} creado exitosamente`,
      bot: {
        instanceId: newBotId,
        path: newBotPath,
        startCommand: `cd ${newBotId} && npm install && node index.js`,
        pm2Command: `cd ${newBotId} && npm install && pm2 start ecosystem.config.js`
      }
    });

  } catch (error) {
    console.error('Error creando bot:', error);
    res.status(500).json({
      error: 'Error creando bot',
      message: error.message
    });
  }
});

// NOTA: DELETE/POST start/stop de /api/bot/:instanceId consolidados en las líneas 1065-1340.

// GET /api/bot/:instanceId/status - Ver estado real en PM2
app.get('/api/bot/:instanceId/status', (req, res) => {
  const { instanceId } = req.params;
  exec(`npx pm2 jlist`, (error, stdout, stderr) => {
    if (error) return res.status(500).json({ success: false, error: error.message });
    try {
      const list = JSON.parse(stdout);
      const bot = list.find(app => app.name === instanceId);
      res.json({
        success: true,
        instanceId,
        pm2_status: bot ? bot.pm2_env.status : 'stopped',
        memory: bot ? Math.round(bot.monit.memory / 1024 / 1024) + 'MB' : '0MB',
        cpu: bot ? bot.monit.cpu + '%' : '0%'
      });
    } catch (e) {
      res.status(500).json({ success: false, error: 'Error parseando PM2' });
    }
  });
});

// DELETE /api/lead/:id - Eliminar lead
app.delete('/api/lead/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const lead = await Lead.findByIdAndDelete(id);
    if (!lead) return res.status(404).json({ error: 'Lead no encontrado' });

    // También borrar sus mensajes
    await Message.deleteMany({ leadId: id });

    res.json({ success: true, message: 'Lead eliminado' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});



// GET /api/stats/realtime - Estadísticas en tiempo real para el dashboard (FIX 305 leads issue)
app.get('/api/stats/realtime', async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Conteo de leads
    const pending = await Lead.countDocuments({ status: 'pending' });
    const queued = await Lead.countDocuments({ status: 'queued' });

    // Total real en cola
    const totalQueue = pending + queued;

    const contactedToday = await Lead.countDocuments({
      lastContactAt: { $gte: today },
      status: { $in: ['contacted', 'interested', 'not_interested'] }
    });

    const leadsFailedToday = await Lead.countDocuments({
      lastContactAt: { $gte: today },
      status: 'failed'
    });

    // Conteo de mensajes
    const messagesToday = await Message.countDocuments({ sentAt: { $gte: today } });
    const deliveredToday = await Message.countDocuments({ sentAt: { $gte: today }, status: { $in: ['delivered', 'read'] } });
    const failedToday = await Message.countDocuments({ sentAt: { $gte: today }, status: 'failed' });

    const lastMessage = await Message.findOne().sort({ sentAt: -1 }).lean();

    // Stats por bot hoy
    const botStats = await Message.aggregate([
      { $match: { sentAt: { $gte: today } } },
      { $group: { _id: "$instanceId", count: { $sum: 1 } } }
    ]);

    const todayStats = botStats
      .map(b => ({
        instanceId: b._id,
        messagestoday: b.count
      }));

    // Obtener configuración para mostrar horarios
    const configDoc = await Config.findOne({ key: 'global_bot_settings' });
    const bizHours = {
      start: configDoc?.settings?.businessHours?.start || process.env.BUSINESS_HOURS_START || '09:00',
      end: configDoc?.settings?.businessHours?.end || process.env.BUSINESS_HOURS_END || '18:00'
    };

    // Mensajes y leads por bot (detallado para la sesión actual)
    // Para simplificar, "sesión actual" se considera desde el 'startedAt' registrado en botStatuses
    const botRealtime = [];
    for (const [instanceId, status] of botStatuses.entries()) {
      const startedAt = status.startedAt || today;

      const sessionMessages = await Message.countDocuments({
        instanceId,
        sentAt: { $gte: startedAt }
      });

      const sessionLeads = await Lead.countDocuments({
        contactedByInstance: instanceId,
        lastContactAt: { $gte: startedAt }
      });

      botRealtime.push({
        instanceId,
        status: status.status,
        sessionMessages,
        sessionLeads,
        startedAt,
        battery: status.battery,
        limits: status.limits,
        statusInfo: status.statusInfo
      });
    }

    res.json({
      success: true,
      stats: {
        queue: { total: totalQueue, pending: pending, queued: queued },
        messages: {
          today: messagesToday,
          deliveredToday,
          failedToday,
          lastMessage
        },
        leads: { contactedToday, failedToday },
        businessHours: bizHours,
        bots: botRealtime
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/stats/history - Historial acumulado de bots (Logouts y Números usados)
app.get('/api/stats/history', async (req, res) => {
  try {
    const history = await BotInstance.find({}).sort({ instanceId: 1 }).lean();
    res.json({
      success: true,
      history: history.map(h => ({
        instanceId: h.instanceId,
        logoutCount: h.logoutCount || 0,
        numbers: h.usedPhoneNumbers || [],
        totalMessages: h.totalMessagesSent || 0,
        lastSeenAt: h.lastSeenAt,
        disconnectionLogs: h.disconnectionLogs || []
      }))
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /system/status - Obtener estado del sistema
app.get('/system/status', async (req, res) => {
  try {
    const dbStatus = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
    const uptime = process.uptime();
    const memoryUsage = process.memoryUsage();

    // Obtener estadísticas de la base de datos
    const totalLeads = await Lead.countDocuments();
    const totalMessages = await Message.countDocuments();
    const totalLogs = await Log.countDocuments();

    res.json({
      success: true,
      status: {
        server: {
          uptime: Math.floor(uptime),
          memory: {
            rss: Math.round(memoryUsage.rss / 1024 / 1024),
            heapUsed: Math.round(memoryUsage.heapUsed / 1024 / 1024),
            heapTotal: Math.round(memoryUsage.heapTotal / 1024 / 1024)
          },
          timestamp: new Date().toISOString()
        },
        database: {
          status: dbStatus,
          total_leads: totalLeads,
          total_messages: totalMessages,
          total_logs: totalLogs
        }
      }
    });
  } catch (error) {
    console.error('Error obteniendo estado del sistema:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/leads/categories - Obtener categorías de leads
app.get('/api/leads/categories', async (req, res) => {
  try {
    const categories = await Lead.aggregate([
      {
        $group: {
          _id: '$keyword',
          count: { $sum: 1 },
          statuses: {
            $push: '$status'
          }
        }
      },
      {
        $project: {
          keyword: '$_id',
          count: 1,
          pending: {
            $size: {
              $filter: {
                input: '$statuses',
                cond: { $eq: ['$$this', 'pending'] }
              }
            }
          },
          contacted: {
            $size: {
              $filter: {
                input: '$statuses',
                cond: { $eq: ['$$this', 'contacted'] }
              }
            }
          },
          interested: {
            $size: {
              $filter: {
                input: '$statuses',
                cond: { $eq: ['$$this', 'interested'] }
              }
            }
          },
          not_interested: {
            $size: {
              $filter: {
                input: '$statuses',
                cond: { $eq: ['$$this', 'not_interested'] }
              }
            }
          }
        }
      },
      {
        $sort: { count: -1 }
      }
    ]);

    res.json({
      success: true,
      categories: categories
    });
  } catch (error) {
    console.error('Error obteniendo categorías:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/json/leads - Obtener leads de la base de datos (con paginación y filtros NatoH B2B)
app.get('/api/json/leads', async (req, res) => {
  try {
    const {
      page = 1,
      limit = 500,
      status,
      keyword,
      targetService,
      priorityTier,
      sortBy,
      search
    } = req.query;

    const query = {};
    if (status) query.status = status;
    if (keyword) query.keyword = keyword;
    if (targetService) query['dossier.targetService'] = targetService;
    if (priorityTier) query.priorityTier = priorityTier;
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
        { location: { $regex: search, $options: 'i' } },
        { category: { $regex: search, $options: 'i' } },
        { keyword: { $regex: search, $options: 'i' } }
      ];
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const sortSpec = sortBy === 'score'
      ? { leadScore: -1, createdAt: -1 }
      : { createdAt: -1 };

    const leads = await Lead.find(query)
      .sort(sortSpec)
      .skip(skip)
      .limit(parseInt(limit))
      .lean();

    const total = await Lead.countDocuments(query);

    // Asegurar que _id sea string para el frontend
    const formattedLeads = leads.map(l => ({
      ...l,
      _id: l._id.toString()
    }));

    res.json({
      success: true,
      leads: formattedLeads,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    console.error('Error obteniendo leads:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// POST /api/leads/:id/prioritize - Priorizar un lead al tope de la cola de envío (Score 100 / HOT)
app.post(['/api/leads/:id/prioritize', '/leads/:id/prioritize'], async (req, res) => {
  try {
    const { id } = req.params;
    const lead = await Lead.findById(id);
    if (!lead) return res.status(404).json({ success: false, error: 'Lead no encontrado' });

    const breakdown = Array.isArray(lead.scoreBreakdown) ? [...lead.scoreBreakdown] : [];
    if (!breakdown.includes('⚡ Priorizado manualmente por operador (+100)')) {
      breakdown.unshift('⚡ Priorizado manualmente por operador (+100)');
    }

    const updated = await Lead.findByIdAndUpdate(id, {
      $set: {
        leadScore: 100,
        priorityTier: 'hot',
        scoreBreakdown: breakdown,
        ...(lead.status === 'discarded' || lead.status === 'failed' ? { status: 'pending', isQualified: true } : {})
      }
    }, { new: true });

    if (global.io && updated) {
      global.io.emit('lead_updated', { leadId: updated._id, updates: updated });
    }

    res.json({ success: true, lead: updated });
  } catch (error) {
    console.error('Error priorizando lead:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/leads/:id/analyze-dossier - Analizar dolores y generar dossier para un lead individual
app.post('/api/leads/:id/analyze-dossier', async (req, res) => {
  try {
    const { id } = req.params;
    const lead = await Lead.findById(id);
    if (!lead) {
      return res.status(404).json({ success: false, error: 'Lead no encontrado' });
    }

    const dossier = await analyzeLeadPains(lead);
    const scoreData = calculateLeadScore(lead, dossier);
    const updatedLead = await Lead.findByIdAndUpdate(id, {
      dossier,
      leadScore: scoreData.leadScore,
      priorityTier: scoreData.priorityTier,
      scoreBreakdown: scoreData.scoreBreakdown
    }, { new: true });

    if (global.io) {
      global.io.emit('lead_updated', {
        leadId: updatedLead._id,
        updates: {
          dossier: updatedLead.dossier,
          leadScore: updatedLead.leadScore,
          priorityTier: updatedLead.priorityTier,
          scoreBreakdown: updatedLead.scoreBreakdown
        }
      });
    }

    res.json({
      success: true,
      dossier: updatedLead.dossier,
      lead: updatedLead
    });
  } catch (error) {
    console.error('Error generando dossier para lead:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/leads/batch-analyze-dossier - Procesar en lote leads pendientes sin dossier
app.post('/api/leads/batch-analyze-dossier', async (req, res) => {
  try {
    const limit = parseInt(req.body.limit || req.query.limit || 20);
    const leadsToAnalyze = await Lead.find({
      status: 'pending',
      $or: [
        { dossier: { $exists: false } },
        { 'dossier.primaryPain': { $exists: false } },
        { 'dossier.primaryPain': '' }
      ]
    }).limit(limit);

    let processed = 0;
    for (const lead of leadsToAnalyze) {
      try {
        const dossier = await analyzeLeadPains(lead);
        if (dossier) {
          const scoreData = calculateLeadScore(lead, dossier);
          await Lead.findByIdAndUpdate(lead._id, {
            dossier,
            leadScore: scoreData.leadScore,
            priorityTier: scoreData.priorityTier,
            scoreBreakdown: scoreData.scoreBreakdown
          });
          processed++;
          if (global.io) {
            global.io.emit('lead_updated', {
              leadId: lead._id,
              updates: {
                dossier,
                leadScore: scoreData.leadScore,
                priorityTier: scoreData.priorityTier,
                scoreBreakdown: scoreData.scoreBreakdown
              }
            });
          }
        }
      } catch (err) {
        console.warn(`Error procesando dossier para ${lead.name}:`, err.message);
      }
    }

    res.json({
      success: true,
      totalFound: leadsToAnalyze.length,
      processed
    });
  } catch (error) {
    console.error('Error en batch dossier analysis:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/leads/:id/preview-sequence - Previsualizar los 4 mensajes IA que generará el bot para este lead
app.post('/api/leads/:id/preview-sequence', async (req, res) => {
  try {
    const { id } = req.params;
    const lead = await Lead.findById(id);
    if (!lead) {
      return res.status(404).json({ success: false, error: 'Lead no encontrado' });
    }

    // Asegurar que tenga dossier antes de generar la secuencia
    if (!lead.dossier || !lead.dossier.primaryPain) {
      const dossier = await analyzeLeadPains(lead);
      if (dossier) {
        const scoreData = calculateLeadScore(lead, dossier);
        lead.dossier = dossier;
        lead.leadScore = scoreData.leadScore;
        lead.priorityTier = scoreData.priorityTier;
        await Lead.findByIdAndUpdate(id, {
          dossier,
          leadScore: scoreData.leadScore,
          priorityTier: scoreData.priorityTier,
          scoreBreakdown: scoreData.scoreBreakdown
        });
      }
    }

    const messages = await serverAiGenerator.generatePersonalizedSequence(lead);

    res.json({
      success: true,
      lead: {
        id: lead._id,
        name: lead.name,
        category: lead.category,
        dossier: lead.dossier,
        leadScore: lead.leadScore,
        priorityTier: lead.priorityTier
      },
      messages
    });
  } catch (error) {
    console.error('Error generando previsualización de mensajes:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/conversations/:phone/copilot-suggestion - Sugerencia en vivo del Copiloto IA (Agente 5)
app.get('/api/conversations/:phone/copilot-suggestion', async (req, res) => {
  try {
    const { phone } = req.params;
    const cleanPhone = phone.replace(/\D/g, '');

    // Buscar el lead por teléfono
    const lead = await Lead.findOne({
      $or: [
        { phone: new RegExp(cleanPhone.slice(-8) + '$') },
        { phone: phone }
      ]
    }).lean();

    // Obtener historial de mensajes
    const messages = await Message.find({
      $or: [
        { phone: new RegExp(cleanPhone.slice(-8) + '$') },
        { phone: phone }
      ]
    }).sort({ timestamp: 1 }).lean();

    const suggestion = await closerCopilot.generateSuggestion(lead || { phone }, messages);

    res.json({
      success: true,
      phone,
      lead: lead ? { id: lead._id, name: lead.name, category: lead.category, dossier: lead.dossier, leadScore: lead.leadScore } : null,
      suggestion
    });
  } catch (error) {
    console.error('Error generando sugerencia de copiloto:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/scraper/cities - Catálogo de ciudades y zonas para barrido GPS (Agente 1)
app.get('/api/scraper/cities', (req, res) => {
  try {
    const zones = geoGridScanner.getPresetZones();
    res.json({ success: true, zones });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 🧠 AGENTE 6: ESTUDIO CHATGPT DE "NO INTERESADOS" (RESPUESTAS HUMANAS POSTERIORES, SIN AUTO-REPLIES NI OTROS BOTS)
app.get(['/api/leads/not-interested-study', '/leads/not-interested-study'], async (req, res) => {
  try {
    const force = req.query.force === 'true';
    if (!force) {
      const cached = await Config.findOne({ key: 'not_interested_study' }).lean().catch(() => null);
      if (cached && cached.value && cached.value.totalHumanNotInterested > 0) {
        return res.json({ success: true, study: cached.value, cached: true });
      }
    }
    const study = await runNotInterestedStudy({ Lead, Message, Config, forceAi: force });
    res.json({ success: true, study, cached: false });
  } catch (error) {
    console.error('Error en GET /api/leads/not-interested-study:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post(['/api/leads/study-not-interested', '/leads/study-not-interested'], async (req, res) => {
  try {
    console.log('🧠 [AGENTE 6] Ejecutando estudio profundo con ChatGPT de mensajes reales de No Interesados...');
    const study = await runNotInterestedStudy({ Lead, Message, Config, forceAi: true });
    res.json({ success: true, study });
  } catch (error) {
    console.error('Error en POST /api/leads/study-not-interested:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/scraper/catalog - Catálogo unificado (presets + lugares/rubros personalizados del CRM)
app.get('/api/scraper/catalog', async (req, res) => {
  try {
    const catalog = await geoGridScanner.getMergedCatalog();
    res.json({ success: true, ...catalog });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/scraper/config - Configuración de lugares, rubros y preferencias del scraper (compartida CRM <-> Extensión)
app.get('/api/scraper/config', async (req, res) => {
  try {
    const config = await geoGridScanner.getScraperConfig();
    res.json({ success: true, config });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// PUT / POST /api/scraper/config - Guardar configuración de lugares personalizados y reglas del scraper desde CRM o Extensión
app.put('/api/scraper/config', async (req, res) => {
  try {
    const config = await geoGridScanner.saveScraperConfig(req.body || {});
    res.json({ success: true, config });
  } catch (error) {
    console.error('Error guardando scraper_config:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});
app.post('/api/scraper/config', async (req, res) => {
  try {
    const config = await geoGridScanner.saveScraperConfig(req.body || {});
    res.json({ success: true, config });
  } catch (error) {
    console.error('Error guardando scraper_config:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/scraper/generate-grid - Generar cuadrícula de coordenadas GPS para Google Maps
app.post('/api/scraper/generate-grid', (req, res) => {
  try {
    const grid = geoGridScanner.generateGrid(req.body);
    res.json({ success: true, grid });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/scraper/next-target - Obtener próxima zona y rubro recomendados sin repetición (Agente 1 + Ruta IA + Config CRM)
app.get('/api/scraper/next-target', async (req, res) => {
  try {
    const excludeKeys = req.query.exclude
      ? String(req.query.exclude).split(',').map(s => s.trim()).filter(Boolean)
      : [];
    const preferAiRoute = req.query.ai !== 'false';
    const target = await geoGridScanner.getNextRecommendedTarget(req.query.city, req.query.rubro, excludeKeys, preferAiRoute);
    res.json(target);
  } catch (error) {
    console.error('Error obteniendo próximo objetivo de scraping:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/scraper/ai-route-plan - Obtener la Hoja de Ruta IA Nacional (Provincias + GBA + Capital)
app.get('/api/scraper/ai-route-plan', async (req, res) => {
  try {
    const force = req.query.force === 'true';
    const focus = req.query.focus || 'national';
    const scannedZones = await ScannedZone.find({}).select('zoneId keyword').lean();
    const scannedSet = new Set(scannedZones.map(z => `${String(z.zoneId).toLowerCase()}::${String(z.keyword).toLowerCase()}`));

    if (!force) {
      const cached = await Config.findOne({ key: 'ai_route_plan' }).lean().catch(() => null);
      if (cached && cached.value && Array.isArray(cached.value.recommendedRoute)) {
        const enrichedRoute = cached.value.recommendedRoute.map(step => ({
          ...step,
          alreadyScanned: scannedSet.has(`${String(step.zoneId).toLowerCase()}::${String(step.rubroId).toLowerCase()}`)
        }));
        return res.json({
          success: true,
          cached: true,
          plan: { ...cached.value, recommendedRoute: enrichedRoute }
        });
      }
    }

    const plan = await generateAiGeoRoutePlan({ Lead, ScannedZone, Config, focus });
    res.json({ success: true, cached: false, plan });
  } catch (error) {
    console.error('Error en GET /api/scraper/ai-route-plan:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/scraper/ai-plan-route - Regenerar con ChatGPT la Hoja de Ruta por Provincias + Capital
app.post('/api/scraper/ai-plan-route', async (req, res) => {
  try {
    const focus = req.body?.focus || 'national';
    console.log(`🧠 [AGENTE 1-IA] Planificando Ruta Geográfica Nacional (${focus}) con ChatGPT...`);
    const plan = await generateAiGeoRoutePlan({ Lead, ScannedZone, Config, focus });
    res.json({ success: true, plan });
  } catch (error) {
    console.error('Error en POST /api/scraper/ai-plan-route:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/scraper/sync-zones-from-leads - Reconstruir zonas escaneadas desde los leads históricos
app.post('/api/scraper/sync-zones-from-leads', async (req, res) => {
  try {
    const result = await geoGridScanner.syncZonesFromLeads(Lead);
    res.json(result);
  } catch (error) {
    console.error('Error sincronizando zonas desde leads:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/scraper/analyze-all - Analizar TODA la base (Sincronizar zonas + Dossiers + Scores + Webs + Ruta IA Nacional)
app.post('/api/scraper/analyze-all', async (req, res) => {
  try {
    console.log('🚀 [ANALIZAR TODO] Ejecutando sincronización de zonas, auditoría/dossiers y Ruta IA Nacional...');
    const result = await runFullDatabaseAnalysis({
      Lead,
      ScannedZone,
      Config,
      auditWebsite,
      calculateLeadScore,
      cleanAndFormatArgentinianNumber,
      classifyExternalUrl
    });
    res.json(result);
  } catch (error) {
    console.error('Error en POST /api/scraper/analyze-all:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/scraper/pending-targets - Lista de combinaciones vírgenes pendientes de escanear
app.get('/api/scraper/pending-targets', async (req, res) => {
  try {
    const limit = Math.min(100, parseInt(req.query.limit || 40, 10));
    const result = await geoGridScanner.getPendingTargets({
      preferredCity: req.query.city || null,
      preferredRubro: req.query.rubro || null,
      limit
    });
    res.json(result);
  } catch (error) {
    console.error('Error obteniendo zonas pendientes:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/scraper/zones-history - Historial de zonas y rubros ya escaneados con métricas
app.get('/api/scraper/zones-history', async (req, res) => {
  try {
    const limit = Math.min(500, parseInt(req.query.limit || 200, 10));
    const history = await geoGridScanner.getScannedHistory(limit);
    res.json(history);
  } catch (error) {
    console.error('Error obteniendo historial de zonas escaneadas:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/scraper/mark-scanned - Registrar que un lugar/zona + rubro ya fue escaneado (manual o auto)
app.post('/api/scraper/mark-scanned', async (req, res) => {
  try {
    const result = await geoGridScanner.recordZoneScan(req.body || {});
    res.json(result);
  } catch (error) {
    console.error('Error marcando zona como escaneada:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// DELETE /api/scraper/zones-history/:id - Liberar una zona del historial para permitir re-escanearla
app.delete('/api/scraper/zones-history/:id', async (req, res) => {
  try {
    const result = await geoGridScanner.deleteScannedZone(req.params.id);
    res.json(result);
  } catch (error) {
    console.error('Error eliminando zona escaneada:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/scraper/check-zone - Verificar antes de raspar si un lugar + rubro ya fue escaneado
app.post('/api/scraper/check-zone', async (req, res) => {
  try {
    const result = await geoGridScanner.checkZoneScanned(req.body || {});
    res.json(result);
  } catch (error) {
    console.error('Error verificando zona escaneada:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/scraper/check-places - Pre-chequeo exacto por PlaceKey / CID / URL de Maps (evita falsos duplicados por nombre en distintas provincias)
app.post('/api/scraper/check-places', async (req, res) => {
  try {
    const places = Array.isArray(req.body?.places) ? req.body.places.slice(0, 250) : [];
    if (places.length === 0) {
      return res.json({ success: true, existingKeys: [], matchedCount: 0 });
    }

    const cleanUrls = [];
    const cleanPlaceKeys = [];
    const cidList = [];

    for (const p of places) {
      const u = p.mapsUrl ? String(p.mapsUrl).split(/[?#]/)[0] : '';
      const k = p.key ? String(p.key).trim() : '';
      if (u && u.includes('/maps/place/')) cleanUrls.push(u);
      if (k && k.length >= 6) cleanPlaceKeys.push(k);
      if (k && /^0x[0-9a-f]+:0x[0-9a-f]+$/i.test(k)) cidList.push(k);
    }

    const orClauses = [];
    if (cleanPlaceKeys.length > 0) orClauses.push({ placeKey: { $in: cleanPlaceKeys } });
    if (cleanUrls.length > 0) orClauses.push({ mapsUrl: { $in: cleanUrls } });
    // Para leads históricos sin `placeKey`, buscar su CID único exacto dentro de `mapsUrl`
    if (cidList.length > 0) {
      const escapedCids = cidList.slice(0, 120).map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      orClauses.push({ mapsUrl: { $regex: escapedCids.join('|'), $options: 'i' } });
    }

    if (orClauses.length === 0) {
      return res.json({ success: true, existingKeys: [], matchedCount: 0 });
    }

    const existingDocs = await Lead.find({ $or: orClauses })
      .select('mapsUrl placeKey')
      .lean();

    const existingKeySet = new Set(existingDocs.map(d => String(d.placeKey || '').toLowerCase().trim()).filter(Boolean));
    const existingUrlSet = new Set(existingDocs.map(d => String(d.mapsUrl || '').split(/[?#]/)[0]).filter(Boolean));
    const existingCidSet = new Set();
    for (const d of existingDocs) {
      const m = String(d.mapsUrl || '').match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i);
      if (m && m[1]) existingCidSet.add(m[1].toLowerCase());
    }

    const existingKeys = [];
    for (const p of places) {
      const k = p.key ? String(p.key).toLowerCase().trim() : '';
      const u = p.mapsUrl ? String(p.mapsUrl).split(/[?#]/)[0] : '';
      if ((k && (existingKeySet.has(k) || existingCidSet.has(k))) || (u && existingUrlSet.has(u))) {
        existingKeys.push(p.key);
      }
    }

    res.json({
      success: true,
      existingKeys,
      matchedCount: existingKeys.length
    });
  } catch (error) {
    console.error('Error en check-places:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/leads/qualification-stats - Estadísticas de leads calificados vs descartados
app.get('/api/leads/qualification-stats', async (req, res) => {
  try {
    const total = await Lead.countDocuments({});
    const discarded = await Lead.countDocuments({ $or: [{ status: 'discarded' }, { isQualified: false }] });
    const qualified = await Lead.countDocuments({ 
      status: { $ne: 'discarded' }, 
      $or: [
        { isQualified: true }, 
        { isQualified: { $exists: false }, phone: { $exists: true, $ne: '' } }
      ] 
    });
    const pending = await Lead.countDocuments({ status: 'pending', isQualified: { $ne: false } });
    const contacted = await Lead.countDocuments({ status: 'contacted' });
    const interested = await Lead.countDocuments({ status: 'interested' });
    const hotLeads = await Lead.countDocuments({ status: 'pending', priorityTier: 'hot' });

    res.json({
      success: true,
      stats: {
        total,
        qualified,
        discarded,
        pending,
        contacted,
        interested,
        hotLeads,
        qualificationRate: total > 0 ? Math.round((qualified / total) * 100) : 0
      }
    });
  } catch (error) {
    console.error('Error en qualification-stats:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/leads/auto-qualify-all - Auditar, calificar y puntuar leads existentes en BD
app.post('/api/leads/auto-qualify-all', async (req, res) => {
  try {
    const unverifiedLeads = await Lead.find({
      $or: [
        { isQualified: { $exists: false } },
        { isQualified: null },
        { leadScore: { $exists: false } }
      ]
    }).limit(1500);

    let qualifiedCount = 0;
    let discardedCount = 0;

    for (const lead of unverifiedLeads) {
      const nameLower = (lead.name || '').toLowerCase();
      const isNonCommercial = /comisar|polic|ministerio|secretar|embajada|consulado|fiscal|hospital\s+p|centro\s+de\s+salud\s+p|anses|afip|ioma|pami|registro\s+civil|municipalidad|tribunal/.test(nameLower);

      const phoneValidation = cleanAndFormatArgentinianNumber(lead.phone);

      if (isNonCommercial || !phoneValidation.valid) {
        lead.status = 'discarded';
        lead.isQualified = false;
        lead.qualificationReason = isNonCommercial ? 'Entidad pública/no comercial' : (phoneValidation.error || 'Número no válido para prospección');
        await lead.save();
        discardedCount++;
      } else {
        lead.phone = phoneValidation.formatted;
        lead.phoneValidated = true;
        lead.isQualified = true;
        lead.qualificationReason = 'Móvil verificado y activo';
        if (!lead.dossier || !lead.dossier.primaryPain) {
          const { buildHeuristicDossier } = require('./services/painAnalyzer');
          lead.dossier = buildHeuristicDossier(lead);
        }
        const scoreData = calculateLeadScore(lead, lead.dossier);
        lead.leadScore = scoreData.leadScore;
        lead.priorityTier = scoreData.priorityTier;
        lead.scoreBreakdown = scoreData.scoreBreakdown;
        await lead.save();
        qualifiedCount++;
      }
    }

    res.json({
      success: true,
      processed: unverifiedLeads.length,
      qualified: qualifiedCount,
      discarded: discardedCount
    });
  } catch (error) {
    console.error('Error en auto-qualify-all:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// GET /json/messages - Obtener mensajes del JSON local
app.get('/json/messages', async (req, res) => {
  try {
    const messages = await Message.find({}).lean();
    res.json({
      success: true,
      messages: messages
    });
  } catch (error) {
    console.error('Error obteniendo mensajes del JSON:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/messages - Obtener mensajes de la base de datos
app.get('/api/messages', async (req, res) => {
  try {
    const {
      leadId,
      status,
      limit = 100,
      offset = 0,
      sort = '-sentAt'
    } = req.query;

    const filter = {};
    if (leadId) filter.leadId = leadId;
    if (status) filter.status = status;

    const messages = await Message.find(filter)
      .sort(sort)
      .limit(parseInt(limit))
      .skip(parseInt(offset))
      .populate('leadId', 'name phone');

    const total = await Message.countDocuments(filter);

    res.json({
      success: true,
      messages: messages,
      pagination: {
        total,
        limit: parseInt(limit),
        offset: parseInt(offset),
        hasMore: total > parseInt(offset) + messages.length
      }
    });
  } catch (error) {
    console.error('Error obteniendo mensajes:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/messages/stats - Obtener estadísticas de mensajes
app.get('/api/messages/stats', async (req, res) => {
  try {
    const stats = await Message.getMessageStats();
    const result = stats[0] || {
      total: 0, sent: 0, delivered: 0, read: 0, failed: 0, today: 0
    };

    res.json({
      success: true,
      stats: result
    });
  } catch (error) {
    console.error('Error obteniendo estadísticas de mensajes:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/stats/advanced - Estadísticas detalladas para gráficos
app.get('/api/stats/advanced', async (req, res) => {
  try {
    const today = new Date();
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(today.getDate() - 7);

    // 1. FUNNEL DE CONVERSIÓN
    const totalLeads = await Lead.countDocuments();
    const validPhones = await Lead.countDocuments({ phone: { $ne: null, $ne: '' }, phoneInvalid: false });
    const contacted = await Lead.countDocuments({ messagesSent: { $gt: 0 } });
    const replied = await Lead.countDocuments({ whatsappResponse: { $ne: null, $ne: '' } });
    const interested = await Lead.countDocuments({ status: 'interested' });

    // 2. ACTIVIDAD DIARIA (Últimos 7 días) - LEADS
    const leadsByDay = await Lead.aggregate([
      { $match: { createdAt: { $gte: sevenDaysAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // 3. ACTIVIDAD DIARIA (Últimos 7 días) - MENSAJES
    const messagesByDay = await Message.aggregate([
      { $match: { sentAt: { $gte: sevenDaysAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$sentAt" } },
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // 4. TOP CATEGORÍAS
    const topCategories = await Lead.aggregate([
      { $match: { category: { $ne: null, $ne: '' } } },
      { $group: { _id: "$category", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 }
    ]);

    // 5. SENTIMIENTOS (Estado de Leads)
    const sentimentStats = await Lead.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } }
    ]);

    // 6. TOP UBICACIONES
    const topLocations = await Lead.aggregate([
      { $match: { location: { $ne: null, $ne: '' } } },
      { $group: { _id: "$location", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 8 }
    ]);

    // 7. RENDIMIENTO DE BOTS (Mensajes por Instancia)
    const botPerf = await Message.aggregate([
      { $group: { _id: "$instanceId", count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    res.json({
      success: true,
      funnel: {
        total: totalLeads,
        valid: validPhones,
        contacted: contacted,
        replied: replied,
        interested: interested
      },
      timeline: {
        leads: leadsByDay,
        messages: messagesByDay
      },
      categories: topCategories,
      sentiments: sentimentStats.reduce((acc, curr) => ({ ...acc, [curr._id]: curr.count }), {}),
      locations: topLocations,
      botPerformance: botPerf
    });
  } catch (error) {
    console.error('Error stats advanced:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// --- CONFIGURACIÓN GLOBAL ---
app.get('/api/log-history', async (req, res) => {
  console.log('📬 Solicitud recibida en /api/log-history');
  try {
    const { component, instanceId, limit = 100 } = req.query;
    const filter = {};
    if (component) filter.component = component;
    if (instanceId) filter.instanceId = instanceId;

    const logs = await Log.find(filter)
      .sort({ timestamp: -1 })
      .limit(parseInt(limit))
      .lean();

    res.json({ success: true, logs: logs.reverse() });
  } catch (error) {
    console.error('❌ Error en /api/log-history:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/config', async (req, res) => {
  try {
    let config = await Config.findOne({ key: 'global_bot_settings' });
    if (!config) {
      config = await Config.create({
        key: 'global_bot_settings',
        settings: {} // Defaults applied from Schema
      });
    }
    res.json({ success: true, config: config.settings });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/config', async (req, res) => {
  try {
    const { settings } = req.body;
    const config = await Config.findOneAndUpdate(
      { key: 'global_bot_settings' },
      { $set: { settings } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    // Notificar a todos los bots conectados del cambio
    io.emit('bot_config_updated', config.settings);

    res.json({ success: true, config: config.settings });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

const handleWhatsAppStatusWebhook = async (req, res) => {
  try {
    const { phone, status, tags, labels } = req.body;
    if (!phone) {
      return res.status(400).json({ success: false, error: 'Phone is required' });
    }

    const cleanPhone = String(phone).replace(/\D/g, '');
    const phonePattern = cleanPhone.length >= 8 ? cleanPhone.slice(-8) : cleanPhone;

    const updateData = {};
    if (status) {
      updateData.status = status;
    }

    const allTags = [];
    if (tags && Array.isArray(tags)) allTags.push(...tags);
    if (labels && Array.isArray(labels)) {
      labels.forEach(l => { if (!allTags.includes(l)) allTags.push(l); });
    }

    if (allTags.length > 0) {
      updateData.tags = allTags;
      updateData.labels = allTags;
      updateData.botPaused = true;
      updateData.manualIntervention = true;
      if (!status || status === 'pending') {
        updateData.status = 'contacted';
      }
    }

    const result = await Lead.updateMany(
      { phone: { $regex: phonePattern } },
      { $set: updateData }
    );

    console.log(`🏷️ Webhook WhatsApp Status: ${cleanPhone} actualizado (${result.modifiedCount} leads modificados) con tags: [${allTags.join(', ')}]`);
    res.json({ success: true, modifiedCount: result.modifiedCount });
  } catch (error) {
    console.error('❌ Error en webhook whatsapp-status:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

app.post('/api/webhooks/whatsapp-status', handleWhatsAppStatusWebhook);
app.post('/webhooks/whatsapp-status', handleWhatsAppStatusWebhook);

// --- GESTIÓN DE PLANTILLAS (MENSAJES) ---

// Función para inicializar plantillas desde AdvancedTemplateGenerator
async function seedTemplatesIfNeeded() {
  try {
    const count = await TemplateVariant.countDocuments();
    if (count > 0) return;

    console.log('🌱 Inicializando plantillas en la base de datos...');
    const AdvancedTemplateGenerator = require('../bot/services/advancedTemplateGenerator');
    const gen = new AdvancedTemplateGenerator();

    const categories = [
      { key: 'saludos', data: gen.saludos },
      { key: 'introsNegocio', data: gen.introsNegocio },
      { key: 'hooksNoWeb', data: gen.hooksNoWeb },
      { key: 'hooksConWeb', data: gen.hooksConWeb },
      { key: 'presentaciones', data: gen.presentaciones },
      { key: 'propuestas', data: gen.propuestas },
      { key: 'respuestasBotAutomatico', data: gen.respuestasBotAutomatico },
      { key: 'serviciosCompletos', data: gen.serviciosCompletos },
      { key: 'ctasReunion', data: gen.ctasReunion }
    ];

    for (const cat of categories) {
      const template = new TemplateVariant({
        category: cat.key,
        variants: cat.data.map(content => ({ content, isActive: true }))
      });
      await template.save();
    }
    console.log('✅ Plantillas inicializadas con éxito');
  } catch (error) {
    console.error('❌ Error inicializando plantillas:', error);
  }
}

// GET /api/templates - Obtener todas las plantillas
app.get('/api/templates', async (req, res) => {
  try {
    const templates = await TemplateVariant.find({});
    res.json({ success: true, templates });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/templates/:category - Actualizar variantes de una categoría
app.post('/api/templates/:category', async (req, res) => {
  try {
    const { category } = req.params;
    const { variants } = req.body;

    const template = await TemplateVariant.findOneAndUpdate(
      { category },
      { variants },
      { new: true, upsert: true }
    );

    // Notificar a los bots que las plantillas cambiaron
    io.emit('templates_updated', { category, variants });

    res.json({ success: true, template });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- CONFIGURACIÓN GLOBAL DE BOTS (Aliases para compatibilidad sin /api) ---
app.get('/bot/config', (req, res) => res.redirect(307, '/api/bot/config'));
app.post('/bot/config', (req, res) => res.redirect(307, '/api/bot/config'));
app.get('/bot/warmup-numbers', (req, res) => res.redirect(307, '/api/bot/warmup-numbers'));

app.get('/api/bot/warmup-numbers', async (req, res) => {
  try {
    const filePath = path.join(__dirname, 'warmupConfig.json');
    let numbers = [];
    if (fsSync.existsSync(filePath)) {
      const content = fsSync.readFileSync(filePath, 'utf8');
      numbers = JSON.parse(content).map(num => num.replace(/\D/g, ''));
    }
    
    // Encontrar qué números de la lista están actualmente conectados (ready)
    const activeNumbers = [];
    if (global.botStatuses) {
      for (const botStatus of global.botStatuses.values()) {
        if (botStatus.status === 'ready' && botStatus.wid) {
          const cleanWid = botStatus.wid.replace(/\D/g, '');
          if (numbers.includes(cleanWid)) {
            activeNumbers.push(cleanWid);
          }
        }
      }
    } else {
      // Fallback si no está mapeado global
      for (const botStatus of botStatuses.values()) {
        if (botStatus.status === 'ready' && botStatus.wid) {
          const cleanWid = botStatus.wid.replace(/\D/g, '');
          if (numbers.includes(cleanWid)) {
            activeNumbers.push(cleanWid);
          }
        }
      }
    }

    return res.json({ success: true, numbers, activeNumbers });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/bot/config', async (req, res) => {
  try {
    let config = await Config.findOne({ key: 'global_bot_settings' });
    if (!config) {
      config = new Config({ key: 'global_bot_settings', settings: {} });
      await config.save();
    }
    res.json({ success: true, config: config.settings });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/bot/config', async (req, res) => {
  try {
    const { settings } = req.body;
    let config = await Config.findOne({ key: 'global_bot_settings' });
    if (!config) {
      config = new Config({ key: 'global_bot_settings', settings });
    } else {
      config.settings = { ...config.settings, ...settings };
    }
    await config.save();

    // Notificar a todos los bots que la configuración cambió
    if (global.io) global.io.emit('bot_config_updated', config.settings);

    res.json({ success: true, message: 'Configuración actualizada', config: config.settings });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
// --- ESTADÍSTICAS A/B TESTING ---
app.get('/stats/ab-testing', (req, res) => res.redirect(307, '/api/stats/ab-testing'));
app.get('/api/stats/ab-testing', async (req, res) => {
  try {
    const stats = await Lead.aggregate([
      { 
        $match: { 
          templateVariantUsed: { $ne: null } 
        } 
      },
      {
        $group: {
          _id: "$templateVariantUsed",
          sentCount: { $sum: 1 },
          responseCount: { 
            $sum: { 
              $cond: [
                { 
                  $or: [
                    { $eq: ["$respondedToTemplate", true] },
                    { $ne: ["$whatsappResponse", ""] },
                    { $eq: ["$status", "interested"] }
                  ] 
                }, 
                1, 
                0
              ] 
            }
          },
          interestedCount: {
            $sum: {
              $cond: [{ $eq: ["$status", "interested"] }, 1, 0]
            }
          }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    const formattedStats = Array.from({ length: 10 }, (_, index) => {
      const variantStat = stats.find(s => s._id === index);
      return {
        variant: index + 1,
        sent: variantStat ? variantStat.sentCount : 0,
        responses: variantStat ? variantStat.responseCount : 0,
        interested: variantStat ? variantStat.interestedCount : 0,
        conversionRate: variantStat && variantStat.sentCount > 0 
          ? Math.round((variantStat.responseCount / variantStat.sentCount) * 100) 
          : 0
      };
    });

    res.json({ success: true, stats: formattedStats });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// --- TRACKING DE SCRAPER (EXTENSIÓN) ---
let activeScrapers = new Map(); // extensionId -> metadata
app.post('/scraper/heartbeat', (req, res) => {
  const { extensionId, keyword, location, stats } = req.body;
  activeScrapers.set(extensionId, {
    keyword,
    location,
    stats,
    lastSeen: Date.now()
  });

  // Limpiar scrapers inactivos (más de 1 min)
  for (const [id, data] of activeScrapers.entries()) {
    if (Date.now() - data.lastSeen > 60000) activeScrapers.delete(id);
  }

  if (global.io) global.io.emit('scraper_status_update', Array.from(activeScrapers.entries()));
  res.json({ success: true });
});

app.get('/scraper/active', (req, res) => {
  res.json({ success: true, scrapers: Array.from(activeScrapers.values()) });
});

// GET /messages/lead/:leadId - Obtener mensajes de un lead específico
app.get('/messages/lead/:leadId', async (req, res) => {
  try {
    const { leadId } = req.params;
    const messages = await Message.getMessagesByLead(leadId);

    res.json({
      success: true,
      messages: messages
    });
  } catch (error) {
    console.error('Error obteniendo mensajes del lead:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /messages/by-phone/:phone - Obtener mensajes por número de teléfono
app.get('/messages/by-phone/:phone', async (req, res) => {
  try {
    const { phone } = req.params;

    // Buscar mensajes con diferentes formatos del número
    const searchQueries = [
      phone,
      phone.replace(/^549/, ''),
      phone.replace(/^54/, ''),
      `549${phone}`,
      `54${phone}`
    ];

    const messages = await Message.find({
      phone: { $in: searchQueries }
    }).sort({ sentAt: -1 });

    res.json({
      success: true,
      messages: messages,
      count: messages.length
    });
  } catch (error) {
    console.error('Error obteniendo mensajes por teléfono:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// POST /api/messages - Crear nuevo mensaje
app.post('/api/messages', async (req, res) => {
  try {
    const messageData = req.body;

    // Validar datos requeridos
    if (!messageData.leadName || !messageData.phone || !messageData.content) {
      return res.status(400).json({
        error: 'Datos incompletos',
        message: 'leadName, phone y content son requeridos'
      });
    }

    // 🔍 Si el leadId es dummy o falta, intentar buscar por teléfono
    if (!messageData.leadId || messageData.leadId === "000000000000000000000000") {
      const foundLead = await Lead.findOne({ phone: messageData.phone });
      if (foundLead) {
        messageData.leadId = foundLead._id;
      } else {
        // No existe el lead. Podríamos crearlo, pero por ahora lo dejamos como "manual_chat"
        // Para no romper la DB, necesitamos un ObjectId válido si el schema lo requiere.
        // Si el schema requiere ref: 'Lead', DEBEMOS tener un lead.
        // Crearemos un lead "Huerfano" para estos casos.
        const orphanLead = new Lead({
          name: messageData.leadName,
          phone: messageData.phone,
          status: 'contacted',
          category: 'Sync/Manual'
        });
        await orphanLead.save();
        messageData.leadId = orphanLead._id;
      }
    }

    // 🛡️ Deduplicación: Verificar si el mensaje ya existe por su ID de WhatsApp
    if (messageData.whatsappMessageId) {
      const existing = await Message.findOne({ whatsappMessageId: messageData.whatsappMessageId });
      if (existing) {
        return res.json({
          success: true,
          message: 'Mensaje ya existe (duplicado ignorado)',
          data: existing,
          isDuplicate: true
        });
      }
    }

    // Crear mensaje
    const message = new Message(messageData);
    await message.save();

    // Actualizar historial del bot (conteo histórico total)
    try {
      const { instanceId } = messageData; // Asumiendo que instanceId viene en messageData
      if (instanceId) {
        await BotInstance.findOneAndUpdate(
          { instanceId },
          { $inc: { totalMessagesSent: 1 } },
          { upsert: true }
        );
      }
    } catch (err) {
      console.error('Error actualizando totalMessagesSent:', err);
    }

    // Actualizar estadísticas del lead
    await Lead.findByIdAndUpdate(messageData.leadId, {
      $inc: { messagesSent: 1 },
      lastMessageAt: new Date()
    });

    console.log(`✅ Mensaje creado para ${messageData.leadName}`);

    // 📡 Notificar al dashboard en tiempo real
    io.emit('realtime_message', {
      instanceId: messageData.instanceId || 'unknown',
      from: messageData.metadata?.manual ? 'me' : (messageData.botInstance === 'manual' ? 'me' : 'system'), // Ajustar según lógica
      to: messageData.phone,
      body: messageData.content,
      timestamp: messageData.sentAt || Date.now()
    });

    res.json({
      success: true,
      message: 'Mensaje creado exitosamente',
      data: message
    });
  } catch (error) {
    console.error('Error creando mensaje:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// PUT /messages/:id/status - Actualizar estado de mensaje
app.put('/messages/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const message = await Message.findByIdAndUpdate(id, { status }, { new: true });

    if (!message) {
      return res.status(404).json({
        error: 'Mensaje no encontrado'
      });
    }

    res.json({
      success: true,
      message: 'Estado actualizado exitosamente',
      data: message
    });
  } catch (error) {
    console.error('Error actualizando estado del mensaje:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// POST /send-message - Enviar mensaje manualmente
app.post('/send-message', async (req, res) => {
  try {
    const { leadId, message } = req.body;

    if (!leadId || !message) {
      return res.status(400).json({
        error: 'Datos incompletos',
        message: 'leadId y message son requeridos'
      });
    }

    // Obtener lead
    const lead = await Lead.findById(leadId);
    if (!lead) {
      return res.status(404).json({
        error: 'Lead no encontrado'
      });
    }

    if (!lead.phone) {
      return res.status(400).json({
        error: 'Lead sin teléfono',
        message: 'No se puede enviar mensaje a un lead sin teléfono'
      });
    }

    // Buscar bot activo para enviar por WhatsApp real
    let targetInstanceId = lead.contactedByInstance;
    if (!targetInstanceId || !connectedBots.has(targetInstanceId)) {
      for (const [id, status] of botStatuses.entries()) {
        if (status.status === 'ready' && connectedBots.has(id)) {
          targetInstanceId = id;
          break;
        }
      }
    }
    if (!targetInstanceId && connectedBots.size > 0) {
      targetInstanceId = connectedBots.keys().next().value;
    }

    if (targetInstanceId && connectedBots.has(targetInstanceId)) {
      const botSocketId = connectedBots.get(targetInstanceId);
      io.to(botSocketId).emit('bot_command', {
        command: 'send_whatsapp_message',
        payload: { phone: lead.phone, message }
      });
    }

    // Crear mensaje en base de datos
    const messageData = {
      leadId: lead._id,
      leadName: lead.name,
      phone: lead.phone.replace(/\D/g, ''),
      messageNumber: (lead.messagesSent || 0) + 1,
      content: message,
      fromMe: true,
      direction: 'outbound',
      status: 'sent',
      sentAt: new Date(),
      instanceId: targetInstanceId || 'manual',
      metadata: {
        sentBy: 'dashboard',
        manual: true,
        fromMe: true
      }
    };

    const newMessage = new Message(messageData);
    await newMessage.save();

    // Actualizar lead
    await Lead.findByIdAndUpdate(leadId, {
      $inc: { messagesSent: 1 },
      lastMessageAt: new Date(),
      lastContactAt: new Date(),
      status: lead.status === 'pending' ? 'contacted' : lead.status
    });

    console.log(`✅ Mensaje manual enviado a ${lead.name}: ${message}`);

    res.json({
      success: true,
      message: 'Mensaje enviado exitosamente',
      data: newMessage
    });
  } catch (error) {
    console.error('Error enviando mensaje manual:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /api/leads - Listar leads con filtros
app.get('/api/leads', async (req, res) => {
  try {
    const {
      status,
      search,
      limit = 50,
      offset = 0,
      sort = '-createdAt',
      hasPhone,
      hasWebsite,
      phoneValidated,
      whatsappRegistered,
      category
    } = req.query;

    const filter = {};

    if (status) filter.status = status;
    if (hasPhone === 'true') filter.phone = { $exists: true, $ne: '' };
    if (hasWebsite === 'true') filter.hasWebsite = true;
    if (phoneValidated === 'true') filter.phoneValidated = true;
    if (whatsappRegistered === 'true') filter.whatsappRegistered = true;

    // Filtros por categoría
    if (category) {
      switch (category) {
        case 'queue':
          filter.status = 'pending'; // Solo status pendiente, sin inQueue
          break;
        case 'contacted':
          filter.status = 'contacted';
          break;
        case 'interested':
          filter.status = 'interested';
          break;
        case 'not_interested':
          filter.status = 'not_interested';
          break;
        case 'with_website':
          filter.hasWebsite = true;
          break;
        case 'phone_invalid':
          filter.phoneInvalid = true;
          break;
        case 'phone_bounced':
          filter.phoneBounced = true;
          break;
        case 'duplicates':
          filter.isDuplicate = true;
          break;
        case 'valid_phone':
          filter.phoneValidated = true;
          filter.phone = { $exists: true, $ne: '' };
          break;
      }
    }

    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
        { address: { $regex: search, $options: 'i' } },
        { keyword: { $regex: search, $options: 'i' } },
        { location: { $regex: search, $options: 'i' } }
      ];
    }

    const leads = await Lead.find(filter)
      .sort(sort)
      .limit(parseInt(limit))
      .skip(parseInt(offset))
      .select('-__v');

    const total = await Lead.countDocuments(filter);

    res.json({
      success: true,
      leads: leads,
      pagination: {
        total,
        limit: parseInt(limit),
        offset: parseInt(offset),
        hasMore: total > parseInt(offset) + leads.length
      }
    });
  } catch (error) {
    console.error('Error obteniendo leads:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /leads/categories - Obtener estadísticas por categoría
app.get('/leads/categories', async (req, res) => {
  try {
    const stats = await Lead.aggregate([
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          queue: { $sum: { $cond: [{ $and: [{ $eq: ['$inQueue', true] }, { $eq: ['$status', 'pending'] }] }, 1, 0] } },
          contacted: { $sum: { $cond: [{ $eq: ['$status', 'contacted'] }, 1, 0] } },
          interested: { $sum: { $cond: [{ $eq: ['$status', 'interested'] }, 1, 0] } },
          not_interested: { $sum: { $cond: [{ $eq: ['$status', 'not_interested'] }, 1, 0] } },
          with_website: { $sum: { $cond: [{ $eq: ['$hasWebsite', true] }, 1, 0] } },
          phone_invalid: { $sum: { $cond: [{ $eq: ['$phoneInvalid', true] }, 1, 0] } },
          phone_bounced: { $sum: { $cond: [{ $eq: ['$phoneBounced', true] }, 1, 0] } },
          duplicates: { $sum: { $cond: [{ $eq: ['$isDuplicate', true] }, 1, 0] } },
          valid_phone: { $sum: { $cond: [{ $and: [{ $eq: ['$phoneValidated', true] }, { $ne: ['$phone', ''] }] }, 1, 0] } }
        }
      }
    ]);

    const result = stats[0] || {
      total: 0, queue: 0, contacted: 0, interested: 0, not_interested: 0,
      with_website: 0, phone_invalid: 0, phone_bounced: 0, duplicates: 0, valid_phone: 0
    };

    res.json({
      success: true,
      categories: result
    });
  } catch (error) {
    console.error('Error obteniendo estadísticas por categoría:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// GET /leads/:id - Obtener lead específico
app.get('/leads/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const lead = await Lead.findById(id);

    if (!lead) {
      return res.status(404).json({
        error: 'Lead no encontrado'
      });
    }

    res.json({
      success: true,
      lead: lead
    });
  } catch (error) {
    console.error('Error obteniendo lead:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// PATCH /leads/:id - Actualizar lead específico
app.patch('/leads/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    // Validar que el lead existe
    const existingLead = await Lead.findById(id);
    if (!existingLead) {
      return res.status(404).json({
        error: 'Lead no encontrado'
      });
    }

    // Actualizar el lead
    const updatedLead = await Lead.findByIdAndUpdate(
      id,
      updateData,
      { new: true, runValidators: false } // runValidators: false para permitir campos adicionales
    );

    // Sincronizar con JSON
    // await jsonSync.syncLeadFromDB(updatedLead); // This line was removed as per the edit hint

    console.log(`✅ Lead actualizado: ${updatedLead.name}`);

    res.json({
      success: true,
      message: 'Lead actualizado exitosamente',
      lead: updatedLead
    });
  } catch (error) {
    console.error('Error actualizando lead:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// POST /sync-json - Sincronizar leads existentes con JSON
app.post('/sync-json', async (req, res) => {
  try {
    console.log('🔄 Sincronizando leads con JSON local...');

    const leads = await Lead.find({});
    let synced = 0;

    for (const lead of leads) {
      // await jsonSync.syncLeadFromDB(lead); // This line was removed as per the edit hint
      // The original jsonSync.syncLeadFromDB was removed from the imports, so this line is now effectively a no-op.
      // If jsonSync was intended to be re-added, it would need to be imported back.
      // For now, removing the line as per the edit hint.
    }

    console.log(`✅ ${synced} leads sincronizados con JSON`);

    res.json({
      success: true,
      message: `Sincronización completada`,
      synced: synced
    });

  } catch (error) {
    console.error('Error sincronizando JSON:', error);
    res.status(500).json({
      error: 'Error sincronizando JSON',
      message: error.message
    });
  }
});

// POST /rotate-ip - Endpoint para rotar IP (llamado por el bot)
app.post('/rotate-ip', async (req, res) => {
  try {
    console.log('🔄 Rotación de IP solicitada');

    // En producción, aquí se ejecutaría el script de rotación de WireGuard
    // Por ahora, solo simulamos la rotación

    setTimeout(() => {
      console.log('✅ IP rotada correctamente');
    }, 5000);

    res.json({
      success: true,
      message: 'Rotación de IP iniciada',
      estimatedTime: '5 segundos'
    });

  } catch (error) {
    console.error('Error rotando IP:', error);
    res.status(500).json({
      error: 'Error rotando IP',
      message: error.message
    });
  }
});

// GET /logs - Obtener logs del sistema
app.get('/logs', async (req, res) => {
  try {
    const {
      component,
      level,
      limit = 100,
      offset = 0,
      since
    } = req.query;

    const filter = {};

    if (component) filter.component = component;
    if (level) filter.level = level;
    if (since) {
      filter.timestamp = { $gte: new Date(since) };
    }

    const logs = await Log.find(filter)
      .sort({ timestamp: -1 })
      .limit(parseInt(limit))
      .skip(parseInt(offset))
      .populate('leadId', 'name phone')
      .select('-__v');

    const total = await Log.countDocuments(filter);

    res.json({
      success: true,
      logs: logs,
      pagination: {
        total,
        limit: parseInt(limit),
        offset: parseInt(offset),
        hasMore: total > parseInt(offset) + logs.length
      }
    });
  } catch (error) {
    console.error('Error obteniendo logs:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// NOTA: POST /logs consolidado en la línea 382 con soporte de instanceId y emisión Socket.io.

// Filtro de seguridad para NO resetear contactos etiquetados, pausados o descartados
const SAFE_RESET_GUARD = {
  botPaused: { $ne: true },
  isQualified: { $ne: false },
  $and: [
    { $or: [{ tags: { $exists: false } }, { tags: { $size: 0 } }, { tags: null }] },
    { $or: [{ labels: { $exists: false } }, { labels: { $size: 0 } }, { labels: null }] }
  ]
};

// POST /leads/reset-status - Resetear estado de leads seguros a 'pending'
app.post('/leads/reset-status', async (req, res) => {
  try {
    console.log('🔄 Reseteando estado de leads (respetando etiquetas y pausas)...');

    const result = await Lead.updateMany(
      {
        status: { $in: ['contacted', 'interested', 'not_interested', 'completed'] },
        ...SAFE_RESET_GUARD
      },
      { status: 'pending' }
    );

    console.log(`✅ ${result.modifiedCount} leads reseteados a 'pending'`);

    const pendingLeads = await Lead.countDocuments({ status: 'pending' });
    const totalLeads = await Lead.countDocuments();

    res.json({
      success: true,
      message: `${result.modifiedCount} leads reseteados a 'pending' (etiquetados protegidos)`,
      stats: {
        pending: pendingLeads,
        total: totalLeads
      }
    });

  } catch (error) {
    console.error('❌ Error reseteando leads:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// POST /leads/reset - Resetear leads y volverlos a poner en cola
app.post('/leads/reset', async (req, res) => {
  try {
    const { leadIds, status = 'all' } = req.body;

    let filter = { ...SAFE_RESET_GUARD };

    // Si se proporcionan IDs específicos
    if (leadIds && Array.isArray(leadIds) && leadIds.length > 0) {
      filter._id = { $in: leadIds };
    } else {
      if (status === 'all') {
        filter.status = { $in: ['contacted', 'interested', 'not_interested', 'completed'] };
      } else if (status === 'contacted') {
        filter.status = 'contacted';
      } else if (status === 'interested') {
        filter.status = 'interested';
      } else if (status === 'not_interested') {
        filter.status = 'not_interested';
      } else if (status === 'completed') {
        filter.status = 'completed';
      }
    }

    const result = await Lead.updateMany(filter, {
      $set: {
        status: 'pending',
        lastContactAt: null,
        nextActionAt: null,
        messagesSent: 0,
        messagesDelivered: 0,
        messagesRead: 0,
        lastMessageAt: null,
        totalMessageTime: 0,
        averageDelay: 0,
        messageVariations: [],
        whatsappResponse: '',
        phoneBounced: false,
        phoneInvalid: false,
        inQueue: false,
        queuePosition: null
      }
    });

    log(`Leads reseteados: ${result.modifiedCount} leads`, 'info', 'crm', {
      leadIds,
      status,
      modifiedCount: result.modifiedCount
    });

    res.json({
      success: true,
      message: `${result.modifiedCount} leads reseteados correctamente (etiquetados protegidos)`,
      modifiedCount: result.modifiedCount,
      filter: filter
    });

  } catch (error) {
    console.error('Error reseteando leads:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// POST /leads/reset-all - Resetear todos los leads contactados (protegiendo etiquetados)
app.post('/leads/reset-all', async (req, res) => {
  try {
    const result = await Lead.updateMany(
      {
        status: { $in: ['contacted', 'interested', 'not_interested', 'completed'] },
        ...SAFE_RESET_GUARD
      },
      {
        $set: {
          status: 'pending',
          lastContactAt: null,
          nextActionAt: null,
          messagesSent: 0,
          messagesDelivered: 0,
          messagesRead: 0,
          lastMessageAt: null,
          totalMessageTime: 0,
          averageDelay: 0,
          messageVariations: [],
          whatsappResponse: '',
          phoneBounced: false,
          phoneInvalid: false,
          inQueue: false,
          queuePosition: null
        }
      }
    );

    log(`Todos los leads contactados reseteados: ${result.modifiedCount} leads`, 'info', 'crm');

    res.json({
      success: true,
      message: `${result.modifiedCount} leads reseteados correctamente (etiquetados protegidos)`,
      modifiedCount: result.modifiedCount
    });

  } catch (error) {
    console.error('Error reseteando todos los leads:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// PUT /leads/mark-all-contacted - Marcar todos los leads como 'contacted'
app.put('/leads/mark-all-contacted', async (req, res) => {
  try {
    console.log('🔄 Marcando todos los leads como "contacted"...');

    // Marcar todos los leads como 'contacted'
    const result = await Lead.updateMany(
      { status: { $ne: 'contacted' } },
      {
        $set: {
          status: 'contacted',
          lastContactAt: new Date()
        }
      }
    );

    console.log(`✅ ${result.modifiedCount} leads marcados como "contacted"`);

    // Obtener estadísticas actualizadas
    const contactedLeads = await Lead.countDocuments({ status: 'contacted' });
    const totalLeads = await Lead.countDocuments();

    res.json({
      success: true,
      message: `${result.modifiedCount} leads marcados como "contacted"`,
      modifiedCount: result.modifiedCount,
      stats: {
        contacted: contactedLeads,
        total: totalLeads
      }
    });

  } catch (error) {
    console.error('❌ Error marcando leads como contacted:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});

// PUT /api/leads/reset-today - Resetear leads scrapeados hoy (protegiendo etiquetados)
app.put('/api/leads/reset-today', async (req, res) => {
  try {
    const { date } = req.body;
    const today = date ? new Date(date) : new Date();
    today.setHours(0, 0, 0, 0);

    console.log(`🔄 Reseteando leads scrapeados desde: ${today.toISOString()}`);

    const result = await Lead.updateMany(
      {
        createdAt: { $gte: today },
        status: { $in: ['contacted', 'interested', 'not_interested', 'completed'] },
        ...SAFE_RESET_GUARD
      },
      {
        $set: {
          status: 'pending',
          lastContactAt: null,
          nextActionAt: null,
          messagesSent: 0,
          messagesDelivered: 0,
          messagesRead: 0,
          lastMessageAt: null,
          totalMessageTime: 0,
          averageDelay: 0,
          messageVariations: [],
          whatsappResponse: '',
          phoneBounced: false,
          phoneInvalid: false,
          inQueue: false,
          queuePosition: null
        }
      }
    );

    console.log(`✅ ${result.modifiedCount} leads de hoy reseteados a "pending"`);

    const pendingLeads = await Lead.countDocuments({ status: 'pending' });
    const totalLeads = await Lead.countDocuments();

    res.json({
      success: true,
      message: `${result.modifiedCount} leads de hoy reseteados a "pending" (etiquetados protegidos)`,
      modifiedCount: result.modifiedCount,
      stats: {
        pending: pendingLeads,
        total: totalLeads
      }
    });

  } catch (error) {
    console.error('❌ Error reseteando leads de hoy:', error);
    res.status(500).json({
      error: 'Error interno del servidor',
      message: error.message
    });
  }
});



// 🌐 SOCKET.IO LOGIC
io.on('connection', (socket) => {
  console.log(`🔌 Nueva conexión socket: ${socket.id}`);

  // 1. Identificación (Dashboard o Bot)
  socket.on('identify', async (data) => {
    const { type, instanceId } = data;

    if (type === 'bot') {
      console.log(`🤖 Bot identificado: ${instanceId} (${socket.id})`);
      connectedBots.set(instanceId, socket.id);

      // Inicializar status preservando estado activo si solo reconectó el socket
      const prevStatus = botStatuses.get(instanceId) || {};
      const preservedStatus = (prevStatus.status === 'ready' || prevStatus.status === 'authenticated' || prevStatus.status === 'qr_required')
        ? prevStatus.status
        : 'online';
      botStatuses.set(instanceId, {
        ...prevStatus,
        status: preservedStatus,
        lastSeen: new Date(),
        socketId: socket.id,
        startedAt: prevStatus.startedAt || new Date()
      });

      // Actualizar historial del bot
      try {
        await BotInstance.findOneAndUpdate(
          { instanceId },
          {
            $set: { lastSeenAt: new Date() }
          },
          { upsert: true }
        );
      } catch (err) {
        console.error('Error actualizando historial de bot:', err);
      }
    } else if (type === 'dashboard') {
      console.log(`📊 Dashboard conectado: ${socket.id}`);
      // Enviar estado actual de todos los bots al dashboard nuevo
      socket.emit('bot_list_update', Array.from(botStatuses.entries()));
    }
  });

  // 2. Eventos desde el BOT
  socket.on('bot_qr', (data) => {
    const { instanceId, qr } = data;
    const currentStatus = botStatuses.get(instanceId) || {};
    if (currentStatus.status === 'ready' || currentStatus.status === 'authenticated') {
      console.log(`⚠️ QR ignorado de ${instanceId} porque ya está en estado ${currentStatus.status}`);
      return;
    }
    console.log(`📱 QR Recibido de ${instanceId}`);
    botQRS.set(instanceId, qr);
    botStatuses.set(instanceId, {
      ...currentStatus,
      status: 'qr_required',
      qr: qr,
      lastSeen: new Date()
    });
    io.emit('bot_status_update', { instanceId, status: 'qr_required', qr });
  });

  socket.on('bot_authenticated', (data) => {
    const { instanceId } = data || {};
    if (!instanceId) return;
    console.log(`🔐 Bot ${instanceId} autenticado (QR escaneado, cargando sesión...)`);
    botQRS.delete(instanceId);
    const currentStatus = botStatuses.get(instanceId) || {};
    botStatuses.set(instanceId, {
      ...currentStatus,
      status: 'authenticated',
      qr: null,
      lastSeen: new Date()
    });
    io.emit('bot_status_update', { instanceId, status: 'authenticated', qr: null });
  });

  socket.on('bot_ready', async (data) => {
    const { instanceId, wid } = data;
    console.log(`✅ Bot ${instanceId} listo (WhatsApp: ${wid})`);
    botQRS.delete(instanceId);
    const status = botStatuses.get(instanceId) || {};
    const wasOffline = status.status !== 'ready';
    status.status = 'ready';
    status.wid = wid;
    status.qr = null;
    status.lastSeen = Date.now();
    status.priority = getBotPriority(instanceId);
    botStatuses.set(instanceId, status);
    io.emit('bot_status_update', { instanceId, status: 'ready', wid, qr: null });

    // Registrar WID en historial
    if (wid) {
      try {
        await BotInstance.findOneAndUpdate(
          { instanceId },
          { $addToSet: { usedPhoneNumbers: wid } },
          { upsert: true }
        );
      } catch (err) {
        console.error('Error registrando WID:', err);
      }
    }

    // Si el bot estaba offline y ahora está listo, enviar notificación al admin
    if (wasOffline) {
      await sendAdminStartupNotification(instanceId);
    }
  });

  socket.on('bot_disconnected', (instanceId) => {
    console.log(`🔌 WhatsApp cerrado en bot ${instanceId}`);
    botQRS.delete(instanceId);
    const status = botStatuses.get(instanceId) || {};
    status.status = 'online'; // Socket sigue vivo, pero WhatsApp se cerró
    status.qr = null;
    status.wid = null;
    status.lastSeen = Date.now();
    botStatuses.set(instanceId, status);
    io.emit('bot_status_update', { instanceId, status: 'online', qr: null, wid: null });
  });

  socket.on('bot_metrics', (data) => {
    const { instanceId, battery, limits, statusInfo } = data;
    const currentStatus = botStatuses.get(instanceId) || {};
    botStatuses.set(instanceId, {
      ...currentStatus,
      battery,
      limits,
      statusInfo,
      lastSeen: new Date()
    });
    // Retransmitir al dashboard para actualización en vivo
    io.emit('bot_status_update', {
      instanceId,
      status: currentStatus.status || 'ready',
      wid: currentStatus.wid,
      battery,
      limits,
      statusInfo
    });
  });

  // Relevo de desconexión con motivo (para estudio de spam/baneos)
  socket.on('bot_disconnection', async (data) => {
    const { instanceId, reason } = data;
    console.log(`🔌 Notificado motivo de desconexión de ${instanceId}: ${reason}`);

    try {
      await BotInstance.findOneAndUpdate(
        { instanceId },
        {
          $push: {
            disconnectionLogs: {
              reason: reason || 'Unknown',
              timestamp: new Date()
            }
          }
        },
        { upsert: true }
      );
    } catch (err) {
      console.error('Error registrando motivo de desconexión:', err);
    }
  });

  // Relevo de mensajes en tiempo real
  socket.on('new_whatsapp_message', async (data) => {
    // broadcast a los dashboards
    io.emit('realtime_message', data);

    // 📥 Detectar si es un mensaje del admin y procesarlo como comando
    const { from, body, instanceId } = data;
    const senderPhone = from?.replace('@c.us', '').replace(/\D/g, '');

    if (senderPhone === ADMIN_PHONE && body && !data.fromMe) {
      console.log(`📩 Mensaje de admin recibido: "${body}"`);
      const result = await handleAdminCommand(body, instanceId);
      if (result) {
        console.log(`✅ Comando ejecutado: ${body}`);
      }
    }
  });

  // Relevo de logs de bots en tiempo real (solo Socket.IO; no saturar MongoDB Atlas 512MB)
  socket.on('bot_log', async (data) => {
    // { instanceId, level, message, timestamp }
    io.emit('realtime_bot_log', data);
  });

  // Scraping Heartbeat desde la extensión (vía socket si lo soporta)
  socket.on('scraper_heartbeat', (data) => {
    const { extensionId, ...rest } = data;
    activeScrapers.set(extensionId, { ...rest, lastSeen: Date.now() });
    io.emit('scraper_status_update', Array.from(activeScrapers.entries()));
  });

  // 3. Comandos desde el DASHBOARD
  socket.on('command_bot', (data) => {
    const { instanceId, command, payload } = data;
    console.log(`🎮 Comando DASHBOARD -> ${instanceId}: ${command}`);

    const botSocketId = connectedBots.get(instanceId);
    if (botSocketId) {
      io.to(botSocketId).emit('bot_command', { command, payload });
    } else {
      socket.emit('error_notification', { message: `Bot ${instanceId} no está conectado al servidor.` });
    }
  });

  socket.on('disconnect', async () => {
    let disconnectedBotId = null;
    for (const [id, sid] of connectedBots.entries()) {
      if (sid === socket.id) {
        disconnectedBotId = id;
        break;
      }
    }

    if (disconnectedBotId) {
      console.log(`🔌 Bot ${disconnectedBotId} desconectado`);

      try {
        await BotInstance.findOneAndUpdate(
          { instanceId: disconnectedBotId },
          { $inc: { logoutCount: 1 } },
          { upsert: true }
        );
      } catch (err) {
        console.error('Error incrementando logouts:', err);
      }

      connectedBots.delete(disconnectedBotId);
      const current = botStatuses.get(disconnectedBotId);
      if (current) {
        botStatuses.set(disconnectedBotId, {
          ...current,
          status: 'offline',
          lastSeen: new Date()
        });
      }
      io.emit('bot_disconnected', { instanceId: disconnectedBotId });
    }
  });
});

// 🚨 Función para enviar alertas de crash via WhatsApp
const ADMIN_PHONE = '5491126642674';

async function sendCrashAlert(botId, reason) {
  try {
    console.log(`🚨 ALERTA: Bot ${botId} caído - ${reason}`);

    // Buscar un bot activo por prioridad que pueda enviar el mensaje
    const senderBot = getActiveBotByPriority(botId);

    if (senderBot) {
      const senderSocketId = connectedBots.get(senderBot);
      if (senderSocketId) {
        const alertMessage = `🚨 *ALERTA DE SISTEMA*

⚠️ El *Bot ${botId.replace('bot_', '')}* se ha caído.

📋 *Razón:* ${reason}
🕐 *Hora:* ${new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })}

Por favor, revisa el servidor y reinicia el bot si es necesario.`;

        io.to(senderSocketId).emit('bot_command', {
          command: 'send_whatsapp_message',
          payload: { phone: ADMIN_PHONE, message: alertMessage }
        });

        console.log(`📱 Alerta enviada a ${ADMIN_PHONE} via ${senderBot}`);
      }
    } else {
      console.log('⚠️ No hay bots activos para enviar la alerta');
      // Guardar en logs para revisión
      log(`ALERTA SIN ENVIAR: Bot ${botId} caído - ${reason}`, 'error', 'server');
    }
  } catch (error) {
    console.error('Error enviando alerta de crash:', error);
  }
}

// 🎯 Sistema de prioridad de bots
// bot_1 tiene prioridad más alta, luego bot_2, etc.
function getBotPriority(instanceId) {
  const num = parseInt(instanceId.replace('bot_', '')) || 999;
  return num; // Menor número = mayor prioridad
}

// Obtener el bot activo con mayor prioridad
function getActiveBotByPriority(excludeBot = null) {
  const activeBots = [];
  for (const [id, status] of botStatuses.entries()) {
    if (status.status === 'ready' && id !== excludeBot) {
      activeBots.push({ id, priority: getBotPriority(id) });
    }
  }

  if (activeBots.length === 0) return null;

  // Ordenar por prioridad (menor número = mayor prioridad)
  activeBots.sort((a, b) => a.priority - b.priority);
  return activeBots[0].id;
}

// 📱 Notificación al admin cuando un bot arranca
async function sendAdminStartupNotification(instanceId) {
  try {
    const botNum = instanceId.replace('bot_', '');

    // Contar bots activos
    const activeBots = [];
    for (const [id, status] of botStatuses.entries()) {
      if (status.status === 'ready') {
        activeBots.push(id.replace('bot_', ''));
      }
    }

    // Obtener estadísticas rápidas
    const todayStart = new Date(new Date().setHours(0, 0, 0, 0));
    const pendingLeads = await Lead.countDocuments({ status: 'pending' });
    const contactedToday = await Lead.countDocuments({
      lastContactAt: { $gte: todayStart },
      status: { $in: ['contacted', 'interested', 'not_interested'] }
    });
    const totalMessages = await Message.countDocuments({ sentAt: { $gte: todayStart } });

    const hora = new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });

    const menuMessage = `🤖 *Bot ${botNum} Activo*

🕐 *Hora:* ${hora}
📊 *Estado del Sistema:*

🟢 *Bots activos:* ${activeBots.length} (${activeBots.join(', ')})
📋 *Leads pendientes:* ${pendingLeads}
✅ *Contactados hoy:* ${contactedToday}
📨 *Mensajes hoy:* ${totalMessages}

---
*Comandos disponibles:*
• Escribe *"estado"* para ver estadísticas actualizadas
• Escribe *"pendientes"* para ver leads pendientes
• Escribe *"bots"* para ver bots activos
• Escribe *"pausar"* para pausar todos los bots`;

    const senderSocketId = connectedBots.get(instanceId);
    if (senderSocketId) {
      io.to(senderSocketId).emit('bot_command', {
        command: 'send_whatsapp_message',
        payload: { phone: ADMIN_PHONE, message: menuMessage }
      });
      console.log(`📱 Menú de admin enviado a ${ADMIN_PHONE} via ${instanceId}`);
    }
  } catch (error) {
    console.error('Error enviando notificación de startup:', error);
  }
}

// 📥 Manejar comandos del admin (cuando llega un mensaje del admin)
async function handleAdminCommand(command, senderBotId) {
  const cmd = command.toLowerCase().trim();
  let response = '';

  const todayStart = new Date(new Date().setHours(0, 0, 0, 0));

  if (cmd === 'estado' || cmd === 'stats') {
    const pendingLeads = await Lead.countDocuments({ status: 'pending' });
    const queuedLeads = await Lead.countDocuments({ status: 'queued' });
    const contactedToday = await Lead.countDocuments({
      lastContactAt: { $gte: todayStart },
      status: { $in: ['contacted', 'interested', 'not_interested'] }
    });
    const totalMessages = await Message.countDocuments({ sentAt: { $gte: todayStart } });
    const failedMessages = await Message.countDocuments({
      sentAt: { $gte: todayStart },
      status: 'failed'
    });

    const activeBots = [];
    for (const [id, status] of botStatuses.entries()) {
      if (status.status === 'ready') activeBots.push(id.replace('bot_', ''));
    }

    response = `📊 *Estado del Sistema*

🤖 *Bots activos:* ${activeBots.length} (${activeBots.join(', ') || 'ninguno'})

📋 *Leads:*
• Pendientes: ${pendingLeads}
• En cola: ${queuedLeads}
• Contactados hoy: ${contactedToday}

📨 *Mensajes hoy:*
• Enviados: ${totalMessages}
• Fallidos: ${failedMessages}
• Éxito: ${totalMessages > 0 ? Math.round((1 - failedMessages / totalMessages) * 100) : 0}%`;

  } else if (cmd === 'errores' || cmd === 'logs') {
    const recentLogs = await Log.find({ level: 'error' })
      .sort({ timestamp: -1 })
      .limit(5)
      .lean();

    let logsList = recentLogs.map(l => {
      const time = new Date(l.timestamp).toLocaleTimeString('es-AR');
      return `❌ [${time}] ${l.message.substring(0, 100)}`;
    }).join('\n\n');

    response = `🛑 *Últimos Errores:*
    
${logsList || '✅ No se detectaron errores recientes.'}`;

  } else if (cmd === 'pendientes' || cmd === 'leads') {
    const pendingLeads = await Lead.countDocuments({ status: 'pending' });
    const byKeyword = await Lead.aggregate([
      { $match: { status: 'pending' } },
      { $group: { _id: '$keyword', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 5 }
    ]);

    let keywordList = byKeyword.map(k => `• ${k._id || 'Sin rubro'}: ${k.count}`).join('\n');

    response = `📋 *Leads Pendientes: ${pendingLeads}*

*Top rubros:*
${keywordList || '• Sin datos'}`;

  } else if (cmd === 'bots') {
    let botList = '';
    for (const [id, status] of botStatuses.entries()) {
      const icon = status.status === 'ready' ? '🟢' : (status.status === 'qr_required' ? '🟡' : '🔴');
      botList += `${icon} *Bot ${id.replace('bot_', '')}:* ${status.status}\n`;
    }

    response = `🤖 *Estado de Bots*\n\n${botList || 'No hay bots registrados'}`;

  } else if (cmd === 'pausar' || cmd === 'pause') {
    // Emitir comando de pausa a todos los bots
    for (const [id, socketId] of connectedBots.entries()) {
      io.to(socketId).emit('bot_command', { command: 'pause', payload: {} });
    }
    response = '⏸️ *Bots pausados*\nEscribe "reanudar" para continuar.';

  } else if (cmd === 'reanudar' || cmd === 'resume') {
    for (const [id, socketId] of connectedBots.entries()) {
      io.to(socketId).emit('bot_command', { command: 'resume', payload: {} });
    }
    response = '▶️ *Bots reanudados*';

  } else {
    return null; // No es un comando reconocido
  }

  // Enviar respuesta via el bot
  const senderSocketId = connectedBots.get(senderBotId);
  if (senderSocketId && response) {
    io.to(senderSocketId).emit('bot_command', {
      command: 'send_whatsapp_message',
      payload: { phone: ADMIN_PHONE, message: response }
    });
  }

  return response;
}

// Exportar para que los bots puedan usarlo via socket
// Los bots enviarán mensajes del admin y el server los procesará

// Endpoint moved to line 1648


// NOTA: GET /next consolidado al inicio del archivo (línea 224) con auto-recuperación y garantía de Dossier IA.

// POST /api/admin/migrate-leadnames - Migrar nombres de leads en mensajes
app.post('/api/admin/migrate-leadnames', async (req, res) => {
  try {
    console.log('🔄 Iniciando migración de leadNames...');

    // Estadísticas
    const stats = { updated: 0, noLeadFound: 0, errors: 0 };

    // Buscar mensajes sin leadName
    const messagesToMigrate = await Message.find({
      $or: [
        { leadName: { $exists: false } },
        { leadName: null },
        { leadName: '' }
      ]
    }).select('_id phone');

    if (messagesToMigrate.length === 0) {
      return res.json({ success: true, message: 'No hay mensajes que migrar', stats });
    }

    // Construir cache de leads
    const allLeads = await Lead.find({}).select('name phone');
    const phoneToName = new Map();
    for (const lead of allLeads) {
      if (!lead.phone || !lead.name) continue;
      const cleanPhone = lead.phone.replace(/\D/g, '');
      phoneToName.set(cleanPhone, lead.name);
      phoneToName.set(cleanPhone.slice(-10), lead.name);
      phoneToName.set(cleanPhone.slice(-8), lead.name);
    }

    // Procesar en batches de 100
    const BATCH_SIZE = 100;
    for (let i = 0; i < messagesToMigrate.length; i += BATCH_SIZE) {
      const batch = messagesToMigrate.slice(i, i + BATCH_SIZE);
      const bulkOps = [];

      for (const msg of batch) {
        const cleanPhone = (msg.phone || '').replace(/\D/g, '');
        const leadName = phoneToName.get(cleanPhone) ||
          phoneToName.get(cleanPhone.slice(-10)) ||
          phoneToName.get(cleanPhone.slice(-8));

        if (leadName) {
          bulkOps.push({
            updateOne: {
              filter: { _id: msg._id },
              update: { $set: { leadName: leadName } }
            }
          });
          stats.updated++;
        } else {
          stats.noLeadFound++;
        }
      }

      if (bulkOps.length > 0) {
        await Message.bulkWrite(bulkOps);
      }
    }

    console.log(`✅ Migración completada: ${stats.updated} actualizados, ${stats.noLeadFound} sin lead`);
    res.json({
      success: true,
      message: `Migración completada`,
      stats,
      total: messagesToMigrate.length
    });

  } catch (error) {
    console.error('❌ Error en migración:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 📡 Módulo Comercial Independiente: NatoH Radar (/api/radar/* protegido por requireAuth)
app.use('/api/radar', createRadarRouter({
  Lead,
  getIo: () => global.io,
  getConnectedBots: () => connectedBots
}));

// Middleware de manejo de errores (al final de todas las rutas)
app.use((error, req, res, next) => {
  console.error('Error no manejado:', error);
  res.status(500).json({
    error: 'Error interno del servidor',
    message: 'Algo salió mal'
  });
});

// Middleware para rutas no encontradas (al final de todas las rutas)
app.use('*', (req, res) => {
  res.status(404).json({
    error: 'Ruta no encontrada',
    message: `La ruta ${req.originalUrl} no existe`
  });
});

// Iniciar servidor
server.listen(PORT, '0.0.0.0', () => {
  log(`🚀 Servidor real-time iniciado en puerto ${PORT}`, 'success', 'server');
  log(`📊 Health check: http://localhost:${PORT}/health`, 'info', 'server');
  log(`📥 Endpoint de ingest: http://localhost:${PORT}/ingest`, 'info', 'server');
  log(`📤 Endpoint de next: http://localhost:${PORT}/next`, 'info', 'server');
});

// Manejo de señales para cierre graceful
process.on('SIGTERM', () => {
  console.log('🛑 Recibida señal SIGTERM, cerrando servidor...');
  mongoose.connection.close();
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('🛑 Recibida señal SIGINT, cerrando servidor...');
  mongoose.connection.close();
  process.exit(0);
}); 
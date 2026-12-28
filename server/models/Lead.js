const mongoose = require('mongoose');

const LeadSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  phone: { type: String, default: '', trim: true },
  address: { type: String, default: '', trim: true },
  website: { type: String, default: '', trim: true },
  hasWebsite: { type: Boolean, default: false },
  mapsUrl: { type: String, default: '', trim: true },
  lat: { type: Number, default: null },
  lng: { type: Number, default: null },
  category: { type: String, default: '', trim: true },
  description: { type: String, default: '', trim: true },
  rating: { type: Number, default: null },
  reviewCount: { type: Number, default: null },
  keyword: { type: String, default: '', trim: true },
  location: { type: String, default: '', trim: true },
  ip: { type: String, default: '', trim: true },
  ua: { type: String, default: '', trim: true },
  status: { type: String, default: 'pending', enum: ['pending', 'queued', 'contacted', 'interested', 'not_interested', 'completed', 'processing', 'no_whatsapp', 'failed', 'check_failed', 'paused', 'discarded', 'manual_review'] },
  lastContactAt: { type: Date, default: null },
  nextActionAt: { type: Date, default: null },
  // Nuevos campos para tracking
  phoneValidated: { type: Boolean, default: false },
  whatsappRegistered: { type: Boolean, default: false },
  validationError: { type: String, default: '' },
  messagesSent: { type: Number, default: 0 },
  messagesDelivered: { type: Number, default: 0 },
  messagesRead: { type: Number, default: 0 },
  lastMessageAt: { type: Date, default: null },
  totalMessageTime: { type: Number, default: 0 }, // tiempo total en segundos
  averageDelay: { type: Number, default: 0 }, // delay promedio entre mensajes
  messageVariations: { type: [String], default: [] }, // variaciones usadas
  source: { type: String, default: 'extension' }, // extension, manual, api
  processedBy: { type: String, default: '' }, // bot, manual, etc
  notes: { type: String, default: '' },
  whatsappResponse: { type: String, default: '' }, // respuesta recibida de WhatsApp
  // Campos adicionales para categorización
  websiteValid: { type: Boolean, default: false },
  phoneBounced: { type: Boolean, default: false },
  phoneInvalid: { type: Boolean, default: false },
  inQueue: { type: Boolean, default: false },
  queuePosition: { type: Number, default: null },
  lastScrapedAt: { type: Date, default: null },
  scrapedCount: { type: Number, default: 0 }, // veces que se ha scraped
  duplicateOf: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null }, // si es duplicado de otro
  isDuplicate: { type: Boolean, default: false },
  originalLead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null }, // lead original si es duplicado
  // 🔑 MULTI-BOT: Tracking de asignación y contacto
  assignedToInstance: { type: String, default: '' }, // instancia asignada para contactar
  contactedByNumber: { type: String, default: '' }, // número de WhatsApp que lo contactó
  contactedByInstance: { type: String, default: '' }, // instanceId del bot que lo contactó
  // 📊 A/B Testing Tracking
  templateVariantUsed: { type: Number, default: null }, // Índice de variante de propuesta
  respondedToTemplate: { type: Boolean, default: false }, // Si respondió a esta propuesta
  // 🤖 Tracking de IA, Control de Bot y Estudio ChatGPT de No Interesados (Respuestas Humanas Posteriores)
  aiIntent: { type: String, default: '' },
  aiConfidence: { type: Number, default: null },
  aiReason: { type: String, default: '' },
  rejectionReason: { type: String, default: '' },
  rejectionCategory: { type: String, default: '' }, // 'ya_tiene_sistema_o_web' | 'tiene_recepcionista_o_equipo' | 'postergado_timing_o_presupuesto' | 'rechazo_corto_sin_motivo' | 'no_es_decisor' | 'molesto_o_spam'
  rejectionStudy: { type: String, default: '' }, // Estudio profundo de ChatGPT sobre el rechazo humano
  rejectionImprovementTip: { type: String, default: '' }, // Mejora sugerida por ChatGPT para el pitch de este rubro
  responseDelaySeconds: { type: Number, default: null }, // Segundos desde nuestro último mensaje saliente hasta la respuesta humana
  isHumanDelayedReply: { type: Boolean, default: false }, // true solo si es respuesta humana posterior (no auto-reply ni otro bot)
  respondedAtMessageNumber: { type: Number, default: null }, // En cuál de los 4 mensajes respondió
  // 🏷️ Control de Etiquetas y Pausa de IA para Chats
  tags: { type: [String], default: [] }, // Etiquetas asignadas (ej. 'cliente', 'manual', 'no_responder')
  labels: { type: [String], default: [] }, // WhatsApp labels
  botPaused: { type: Boolean, default: false }, // Pausar IA para este lead desde el chat
  manualIntervention: { type: Boolean, default: false }, // Si un operador intervino manualmente
  botPausedAt: { type: Date, default: null },
  // 🌐 Website Audit Data (Análisis automatizado de código web)
  webAudit: {
    auditedAt: { type: Date, default: null },
    hasWebsite: { type: Boolean, default: false },
    isSocialOnly: { type: Boolean, default: false },
    externalPlatform: { type: String, default: '' },
    url: { type: String, default: '' },
    ssl: { type: Boolean, default: false },
    cms: { type: String, default: '' },
    hasGA4: { type: Boolean, default: false },
    hasMetaPixel: { type: Boolean, default: false },
    hasGTM: { type: Boolean, default: false },
    hasGoogleAds: { type: Boolean, default: false },
    hasWhatsAppWidget: { type: Boolean, default: false },
    hasBookingSystem: { type: Boolean, default: false },
    hasChatWidget: { type: Boolean, default: false },
    isMobileResponsive: { type: Boolean, default: true },
    loadTimeMs: { type: Number, default: null },
    instagramUrl: { type: String, default: '' },
    facebookUrl: { type: String, default: '' },
    title: { type: String, default: '' },
    insights: { type: [String], default: [] }
  },
  // 📸 Redes Sociales y Plataformas Externas detectadas en Maps o Web
  instagramUrl: { type: String, default: '', trim: true },
  facebookUrl: { type: String, default: '', trim: true },
  externalPlatform: { type: String, default: '', trim: true },
  // ⭐ Reseñas de Google Maps para minería de dolores (Agent 2)
  reviews: [{
    text: { type: String, default: '' },
    rating: { type: Number, default: null },
    time: { type: String, default: '' },
    author: { type: String, default: '' }
  }],
  // 🎯 Dossier de Diagnóstico y Estrategia de Venta (Agent 3 - NatoH Systems)
  dossier: {
    analyzedAt: { type: Date, default: null },
    primaryPain: { type: String, default: '' },
    painPoints: { type: [String], default: [] },
    targetService: { type: String, default: '' }, // 'software_custom_erp', 'software_turnero', 'web_express', 'rediseño_web', 'ecommerce', 'gastronomia_pedidos', 'ia_natoh'
    targetServiceLabel: { type: String, default: '' },
    consultativeHook: { type: String, default: '' },
    suggestedPitch: { type: String, default: '' },
    suggestedOffer: { type: String, default: '' },
    confidence: { type: Number, default: null }
  },
  // 🔥 Lead Scoring & Priorización B2B NatoH Systems (0 - 100)
  leadScore: { type: Number, default: 50, index: true },
  priorityTier: { type: String, enum: ['hot', 'warm', 'cold'], default: 'warm', index: true },
  scoreBreakdown: { type: [String], default: [] },
  // 🗺️ Zona de Escaneo GPS (Agente 1)
  scannedZoneId: { type: String, default: '', trim: true },
  scannedZoneName: { type: String, default: '', trim: true },
  province: { type: String, default: '', trim: true },
  placeKey: { type: String, default: '', trim: true, index: true },
  openingHours: { type: String, default: '', trim: true },
  businessStatus: { type: String, default: 'open', trim: true }, // 'open' | 'temporarily_closed' | 'permanently_closed'
  // 🎯 Calificación de Calidad del Lead ("Clientes que Sirven")
  isQualified: { type: Boolean, default: true },
  qualificationReason: { type: String, default: '', trim: true },
  // 📡 Módulo Comercial Independiente: NatoH Radar (https://radar.nexteweb.com/)
  // Reutiliza el mismo documento Lead sin duplicarlo y sin interferir con el flujo/mensajes de NatoH Systems
  radar: {
    analyzedAt: { type: Date, default: null },
    classification: {
      type: String,
      enum: ['UNCLASSIFIED', 'RADAR', 'SYSTEMS', 'BOTH', 'UNKNOWN'],
      default: 'UNCLASSIFIED'
    },
    niche: {
      type: String,
      enum: ['', 'acero_inoxidable', 'refrigeracion', 'equipamiento_gastronomico', 'servicios_relacionados', 'otro'],
      default: ''
    },
    nicheLabel: { type: String, default: '' },
    rubro: { type: String, default: '' },
    productsSold: { type: [String], default: [] },
    businessRole: {
      type: String,
      enum: ['', 'B2B_SUPPLIER', 'END_BUYER', 'DUAL', 'UNKNOWN'],
      default: ''
    },
    confidence: { type: Number, default: null }, // 0 - 100
    confidenceBand: { type: String, enum: ['', 'ALTA', 'MEDIA', 'BAJA'], default: '' },
    reason: { type: String, default: '' },
    systemsFitReason: { type: String, default: '' },
    evidenceSources: { type: [String], default: [] },
    evidenceFacts: { type: [String], default: [] },
    method: { type: String, enum: ['', 'rules', 'ai', 'rules+ai', 'manual'], default: '' },
    needsHumanReview: { type: Boolean, default: false },
    // Seguimiento comercial independiente de Radar
    commercialStatus: {
      type: String,
      enum: ['pendiente', 'revisado', 'interesado', 'demo_agendada', 'muestra_entregada', 'cliente', 'no_interesado'],
      default: 'pendiente'
    },
    preferredProduct: {
      type: String,
      enum: ['', 'RADAR', 'SYSTEMS'],
      default: ''
    },
    // Gobernanza: exclusiones, autorización explícita y prevención de duplicados
    contactOptOut: { type: Boolean, default: false },
    contactAuthorized: { type: Boolean, default: false },
    authorizedChannel: {
      type: String,
      enum: ['', 'whatsapp', 'email', 'telefono', 'manual_copy'],
      default: ''
    },
    authorizedNotes: { type: String, default: '' },
    lastDraftMessage: { type: String, default: '' },
    lastDraftVariant: { type: String, default: '' },
    lastDraftAt: { type: Date, default: null },
    lastRadarContactAt: { type: Date, default: null },
    lastRadarContactChannel: { type: String, default: '' },
    radarContactCount: { type: Number, default: 0 },
    commercialNotes: { type: String, default: '' },
    statusHistory: [{
      status: { type: String, default: '' },
      at: { type: Date, default: Date.now },
      note: { type: String, default: '' }
    }],
    // 🗺️ Segmentación independiente: «Radar Buenos Aires» (CABA + Provincia de Buenos Aires)
    buenosAiresSegment: {
      segmentName: { type: String, default: '' },
      evaluatedAt: { type: Date, default: null },
      status: {
        type: String,
        enum: ['', 'CALIFICADO_PROVEEDOR', 'EN_REVISION', 'COMPRADOR_OPORTUNIDAD', 'NO_APLICA'],
        default: ''
      },
      roleType: {
        type: String,
        enum: ['', 'PROVEEDOR_RADAR', 'COMPRADOR_POTENCIAL', 'INDETERMINADO', 'NO_RELACIONADO'],
        default: ''
      },
      niche: { type: String, default: '' },
      nicheLabel: { type: String, default: '' },
      normalizedLocality: { type: String, default: '' },
      zone: {
        type: String,
        enum: ['', 'CABA', 'GBA_NORTE', 'GBA_OESTE', 'GBA_SUR', 'LA_PLATA', 'INTERIOR_PBA', 'POR_REVISAR', 'FUERA_DE_ALCANCE'],
        default: ''
      },
      zoneLabel: { type: String, default: '' },
      inBuenosAiresScope: { type: Boolean, default: false },
      locationNeedsReview: { type: Boolean, default: false },
      activityNeedsReview: { type: Boolean, default: false },
      reviewReasons: { type: [String], default: [] },
      dedupeKey: { type: String, default: '' },
      manualReviewed: { type: Boolean, default: false }
    }
  }
}, {
  timestamps: true,
  strict: false, // Permite campos adicionales
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Índices para optimizar consultas
LeadSchema.index({ name: 1, phone: 1 }, { unique: true });
LeadSchema.index({ hasWebsite: 1, status: 1 });
LeadSchema.index({ status: 1, leadScore: -1, createdAt: 1 });
LeadSchema.index({ status: 1, createdAt: 1 });
LeadSchema.index({ 'radar.classification': 1, 'radar.commercialStatus': 1 });
LeadSchema.index({ 'radar.niche': 1, 'radar.confidence': -1 });
LeadSchema.index({ 'radar.buenosAiresSegment.status': 1, 'radar.buenosAiresSegment.zone': 1, 'radar.buenosAiresSegment.niche': 1 });

// Método estático para obtener el siguiente lead disponible (ATÓMICO para evitar duplicados)
LeadSchema.statics.getNextLead = function (instanceId) {
  return this.findOneAndUpdate(
    {
      status: 'pending',
      botPaused: { $ne: true },
      isQualified: { $ne: false },
      $and: [
        {
          $or: [
            { assignedToInstance: { $exists: false } },
            { assignedToInstance: '' },
            { assignedToInstance: null }
          ]
        },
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
    },
    {
      status: 'queued',
      nextActionAt: new Date(),
      assignedToInstance: instanceId,
      lastContactAt: new Date()
    },
    {
      sort: { leadScore: -1, createdAt: 1 },
      new: true
    }
  );
};

// Método estático para obtener estadísticas
LeadSchema.statics.getStats = function () {
  return this.aggregate([
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        withoutWebsite: {
          $sum: { $cond: [{ $eq: ['$hasWebsite', false] }, 1, 0] }
        },
        withWebsite: {
          $sum: { $cond: [{ $eq: ['$hasWebsite', true] }, 1, 0] }
        },
        byStatus: {
          $push: {
            status: '$status',
            count: 1
          }
        },
        today: {
          $sum: {
            $cond: [
              {
                $gte: [
                  '$createdAt',
                  new Date(new Date().setHours(0, 0, 0, 0))
                ]
              },
              1,
              0
            ]
          }
        }
      }
    },
    {
      $project: {
        _id: 0,
        total: 1,
        withoutWebsite: 1,
        withWebsite: 1,
        today: 1,
        byStatus: 1
      }
    }
  ]);
};

// Método para limpiar leads duplicados
LeadSchema.statics.cleanDuplicates = function () {
  return this.aggregate([
    {
      $group: {
        _id: { name: '$name', phone: '$phone' },
        docs: { $push: '$$ROOT' },
        count: { $sum: 1 }
      }
    },
    {
      $match: {
        count: { $gt: 1 }
      }
    }
  ]);
};

module.exports = mongoose.model('Lead', LeadSchema);

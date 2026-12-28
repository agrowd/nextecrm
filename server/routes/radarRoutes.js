/**
 * 📡 NATOH RADAR — ROUTER API INDEPENDIENTE (/api/radar/*)
 *
 * Protegido automáticamente por el middleware `requireAuth` de server/index.js.
 * Reutiliza la colección `Lead` existente SIN duplicar empresas y SIN modificar
 * las campañas, mensajes ni estados del flujo de NatoH Systems.
 *
 * REGLAS DE GOBERNANZA:
 *  - NO inicia envíos automáticos en frío ni cron jobs de mensajería.
 *  - Todo contacto es individual, revisado por un humano y sujeto a verificación
 *    de exclusiones (opt-out / etiquetas), prevención de duplicados y autorización explícita.
 */

const express = require('express');
const {
  RADAR_NICHES,
  classifyLeadForRadar
} = require('../services/radarClassifier');
const {
  RADAR_COMMERCIAL_STATUSES,
  getLibraryCatalog,
  checkRadarContactEligibility,
  buildMessagePreviewForLead
} = require('../services/radarMessageLibrary');
const {
  SEGMENT_NAME,
  RADAR_BA_CORE_NICHES,
  BA_ZONES,
  BA_ZONE_LABEL_MAP,
  evaluateLeadForRadarBuenosAires,
  deduplicateSegmentLeads,
  buildRadarBuenosAiresSummary,
  exportSegmentToCsv
} = require('../services/radarBuenosAiresSegmenter');

const VALID_BA_SEGMENT_STATUSES = new Set(['CALIFICADO_PROVEEDOR', 'EN_REVISION', 'COMPRADOR_OPORTUNIDAD', 'NO_APLICA']);
const VALID_BA_ZONES = new Set(Object.keys(BA_ZONE_LABEL_MAP));

const VALID_COMMERCIAL_STATUSES = new Set(RADAR_COMMERCIAL_STATUSES.map(s => s.id));
const VALID_CLASSIFICATIONS = new Set(['RADAR', 'SYSTEMS', 'BOTH', 'UNKNOWN', 'UNCLASSIFIED']);
const VALID_CHANNELS = new Set(['', 'whatsapp', 'email', 'telefono', 'manual_copy']);

function createRadarRouter({ Lead, getIo, getConnectedBots }) {
  const router = express.Router();

  /**
   * GET /api/radar/library
   * Devuelve metadatos de nichos, estados comerciales y biblioteca independiente de mensajes Radar.
   */
  router.get('/library', (req, res) => {
    res.json({
      success: true,
      product: {
        name: 'NatoH Radar',
        url: 'https://radar.nexteweb.com/',
        firstContactPolicy: 'Ofrecer muestra gratuita de proyectos verificables sin intentar vender suscripción en el primer contacto.'
      },
      niches: Object.values(RADAR_NICHES).filter(n => n.id !== 'otro'),
      commercialStatuses: RADAR_COMMERCIAL_STATUSES,
      library: getLibraryCatalog()
    });
  });

  /**
   * GET /api/radar/leads
   * Lista empresas existentes de la colección Lead con filtros independientes de NatoH Radar.
   */
  router.get('/leads', async (req, res) => {
    try {
      const {
        page = 1,
        limit = 100,
        classification = 'radar_candidates', // 'radar_candidates' (RADAR+BOTH) | RADAR | BOTH | SYSTEMS | UNKNOWN | UNCLASSIFIED | all
        niche = '',
        location = '',
        confidenceBand = '',
        minConfidence = '',
        commercialStatus = '',
        search = '',
        excludeOptOut = 'false',
        onlyAuthorized = 'false'
      } = req.query;

      const query = {};
      const andClauses = [];

      if (classification === 'radar_candidates') {
        andClauses.push({ 'radar.classification': { $in: ['RADAR', 'BOTH'] } });
      } else if (classification === 'UNCLASSIFIED') {
        andClauses.push({
          $or: [
            { 'radar.classification': { $exists: false } },
            { 'radar.classification': 'UNCLASSIFIED' },
            { 'radar.classification': '' },
            { 'radar.classification': null }
          ]
        });
      } else if (classification && classification !== 'all' && VALID_CLASSIFICATIONS.has(classification)) {
        andClauses.push({ 'radar.classification': classification });
      }

      if (niche && niche !== 'all') {
        andClauses.push({ 'radar.niche': niche });
      }

      if (confidenceBand && ['ALTA', 'MEDIA', 'BAJA'].includes(confidenceBand)) {
        andClauses.push({ 'radar.confidenceBand': confidenceBand });
      }

      if (minConfidence !== '' && !Number.isNaN(Number(minConfidence))) {
        andClauses.push({ 'radar.confidence': { $gte: Number(minConfidence) } });
      }

      if (commercialStatus && commercialStatus !== 'all' && VALID_COMMERCIAL_STATUSES.has(commercialStatus)) {
        if (commercialStatus === 'pendiente') {
          andClauses.push({
            $or: [
              { 'radar.commercialStatus': 'pendiente' },
              { 'radar.commercialStatus': { $exists: false } },
              { 'radar.commercialStatus': null }
            ]
          });
        } else {
          andClauses.push({ 'radar.commercialStatus': commercialStatus });
        }
      }

      if (location && String(location).trim()) {
        const locRx = { $regex: String(location).trim(), $options: 'i' };
        andClauses.push({
          $or: [
            { location: locRx },
            { province: locRx },
            { address: locRx },
            { scannedZoneName: locRx }
          ]
        });
      }

      if (search && String(search).trim()) {
        const qRx = { $regex: String(search).trim(), $options: 'i' };
        andClauses.push({
          $or: [
            { name: qRx },
            { category: qRx },
            { description: qRx },
            { website: qRx },
            { 'radar.rubro': qRx },
            { 'radar.productsSold': qRx },
            { 'radar.reason': qRx }
          ]
        });
      }

      if (excludeOptOut === 'true') {
        andClauses.push({ 'radar.contactOptOut': { $ne: true } });
      }
      if (onlyAuthorized === 'true') {
        andClauses.push({ 'radar.contactAuthorized': true });
      }

      if (andClauses.length > 0) {
        query.$and = andClauses;
      }

      const safePage = Math.max(1, parseInt(page, 10) || 1);
      const safeLimit = Math.min(250, Math.max(1, parseInt(limit, 10) || 100));
      const skip = (safePage - 1) * safeLimit;

      const [leads, total] = await Promise.all([
        Lead.find(query)
          .sort({ 'radar.confidence': -1, 'radar.analyzedAt': -1, createdAt: -1 })
          .skip(skip)
          .limit(safeLimit)
          .select('name phone address website hasWebsite category description location province scannedZoneName status tags labels botPaused webAudit.title webAudit.isSocialOnly dossier.targetService dossier.targetServiceLabel dossier.primaryPain dossier.consultativeHook radar createdAt')
          .lean(),
        Lead.countDocuments(query)
      ]);

      const enriched = leads.map(lead => {
        const eligibility = checkRadarContactEligibility(lead);
        return {
          ...lead,
          _id: lead._id.toString(),
          radar: {
            classification: 'UNCLASSIFIED',
            commercialStatus: 'pendiente',
            productsSold: [],
            evidenceSources: [],
            evidenceFacts: [],
            ...(lead.radar || {})
          },
          radarEligibility: eligibility
        };
      });

      res.json({
        success: true,
        leads: enriched,
        pagination: {
          total,
          page: safePage,
          limit: safeLimit,
          totalPages: Math.max(1, Math.ceil(total / safeLimit))
        }
      });
    } catch (error) {
      console.error('❌ [Radar API] Error en GET /api/radar/leads:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * GET /api/radar/metrics
   * Métricas comerciales independientes de NatoH Radar: clasificación global,
   * embudo por estado comercial y conversiones (interesados, demos, muestras, clientes) por rubro.
   */
  router.get('/metrics', async (req, res) => {
    try {
      const [
        totalLeadsInBase,
        byClassAgg,
        byStatusAgg,
        byNicheAgg
      ] = await Promise.all([
        Lead.countDocuments({}),
        Lead.aggregate([
          {
            $group: {
              _id: { $ifNull: ['$radar.classification', 'UNCLASSIFIED'] },
              count: { $sum: 1 }
            }
          }
        ]),
        Lead.aggregate([
          { $match: { 'radar.classification': { $in: ['RADAR', 'BOTH'] } } },
          {
            $group: {
              _id: { $ifNull: ['$radar.commercialStatus', 'pendiente'] },
              count: { $sum: 1 }
            }
          }
        ]),
        Lead.aggregate([
          { $match: { 'radar.classification': { $in: ['RADAR', 'BOTH'] } } },
          {
            $group: {
              _id: { $ifNull: ['$radar.niche', 'otro'] },
              total: { $sum: 1 },
              pendiente: { $sum: { $cond: [{ $in: [{ $ifNull: ['$radar.commercialStatus', 'pendiente'] }, ['pendiente']] }, 1, 0] } },
              revisado: { $sum: { $cond: [{ $eq: ['$radar.commercialStatus', 'revisado'] }, 1, 0] } },
              interesado: { $sum: { $cond: [{ $eq: ['$radar.commercialStatus', 'interesado'] }, 1, 0] } },
              demo_agendada: { $sum: { $cond: [{ $eq: ['$radar.commercialStatus', 'demo_agendada'] }, 1, 0] } },
              muestra_entregada: { $sum: { $cond: [{ $eq: ['$radar.commercialStatus', 'muestra_entregada'] }, 1, 0] } },
              cliente: { $sum: { $cond: [{ $eq: ['$radar.commercialStatus', 'cliente'] }, 1, 0] } },
              no_interesado: { $sum: { $cond: [{ $eq: ['$radar.commercialStatus', 'no_interesado'] }, 1, 0] } },
              avgConfidence: { $avg: '$radar.confidence' }
            }
          }
        ])
      ]);

      const byClassification = {
        RADAR: 0,
        BOTH: 0,
        SYSTEMS: 0,
        UNKNOWN: 0,
        UNCLASSIFIED: 0
      };
      for (const row of byClassAgg) {
        const key = VALID_CLASSIFICATIONS.has(row._id) ? row._id : 'UNCLASSIFIED';
        byClassification[key] = (byClassification[key] || 0) + row.count;
      }

      const byCommercialStatus = {};
      for (const st of RADAR_COMMERCIAL_STATUSES) {
        byCommercialStatus[st.id] = 0;
      }
      for (const row of byStatusAgg) {
        if (Object.prototype.hasOwnProperty.call(byCommercialStatus, row._id)) {
          byCommercialStatus[row._id] = row.count;
        }
      }

      const byNiche = ['acero_inoxidable', 'refrigeracion', 'equipamiento_gastronomico', 'servicios_relacionados'].map(nicheId => {
        const found = byNicheAgg.find(r => r._id === nicheId);
        const total = found?.total || 0;
        const interesado = found?.interesado || 0;
        const demo_agendada = found?.demo_agendada || 0;
        const muestra_entregada = found?.muestra_entregada || 0;
        const cliente = found?.cliente || 0;
        const positiveProgress = interesado + demo_agendada + muestra_entregada + cliente;
        return {
          niche: nicheId,
          nicheLabel: RADAR_NICHES[nicheId]?.label || nicheId,
          total,
          pendiente: found?.pendiente || 0,
          revisado: found?.revisado || 0,
          interesado,
          demo_agendada,
          muestra_entregada,
          cliente,
          no_interesado: found?.no_interesado || 0,
          avgConfidence: found?.avgConfidence ? Math.round(found.avgConfidence) : 0,
          interestRatePct: total > 0 ? Math.round((positiveProgress / total) * 100) : 0,
          clientConversionPct: total > 0 ? Math.round((cliente / total) * 100) : 0
        };
      });

      const radarCandidatesTotal = byClassification.RADAR + byClassification.BOTH;
      const totalClassified = byClassification.RADAR + byClassification.BOTH + byClassification.SYSTEMS + byClassification.UNKNOWN;

      res.json({
        success: true,
        metrics: {
          totalLeadsInBase,
          totalClassified,
          radarCandidatesTotal,
          byClassification,
          byCommercialStatus,
          byNiche
        }
      });
    } catch (error) {
      console.error('❌ [Radar API] Error en GET /api/radar/metrics:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * POST /api/radar/classify/:id
   * Clasifica (o re-clasifica) una empresa existente con reglas + IA sin duplicarla ni tocar NatoH Systems.
   */
  router.post('/classify/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const { useAi = true, forceAi = false } = req.body || {};

      const lead = await Lead.findById(id);
      if (!lead) {
        return res.status(404).json({ success: false, error: 'Empresa no encontrada' });
      }

      const result = await classifyLeadForRadar(lead.toObject(), { useAi, forceAi });

      // Preservar seguimiento comercial, exclusiones y preferencias previas
      const prevRadar = lead.radar ? (lead.radar.toObject ? lead.radar.toObject() : lead.radar) : {};
      const mergedRadar = {
        ...prevRadar,
        ...result,
        commercialStatus: prevRadar.commercialStatus || 'pendiente',
        preferredProduct: prevRadar.preferredProduct || '',
        contactOptOut: Boolean(prevRadar.contactOptOut),
        contactAuthorized: Boolean(prevRadar.contactAuthorized),
        authorizedChannel: prevRadar.authorizedChannel || '',
        authorizedNotes: prevRadar.authorizedNotes || '',
        commercialNotes: prevRadar.commercialNotes || '',
        radarContactCount: prevRadar.radarContactCount || 0,
        lastRadarContactAt: prevRadar.lastRadarContactAt || null,
        lastRadarContactChannel: prevRadar.lastRadarContactChannel || '',
        statusHistory: Array.isArray(prevRadar.statusHistory) ? prevRadar.statusHistory : []
      };

      const updated = await Lead.findByIdAndUpdate(
        id,
        { $set: { radar: mergedRadar } },
        { new: true }
      ).lean();

      res.json({
        success: true,
        classification: result,
        lead: {
          ...updated,
          _id: updated._id.toString(),
          radarEligibility: checkRadarContactEligibility(updated)
        }
      });
    } catch (error) {
      console.error('❌ [Radar API] Error clasificando lead:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * POST /api/radar/classify-batch
   * Clasifica en lote empresas existentes en la base (reglas rápidas + IA opcional solo en casos ambiguos con límite).
   * Jamás modifica `Lead.status` ni dispara envíos.
   */
  router.post('/classify-batch', async (req, res) => {
    try {
      const {
        limit = 300,
        onlyUnclassified = true,
        useAiOnAmbiguous = true,
        maxAiCalls = 15
      } = req.body || {};

      const safeLimit = Math.min(1000, Math.max(1, parseInt(limit, 10) || 300));
      const safeMaxAi = Math.min(50, Math.max(0, parseInt(maxAiCalls, 10) || 15));

      const filter = onlyUnclassified
        ? {
            $or: [
              { 'radar.classification': { $exists: false } },
              { 'radar.classification': 'UNCLASSIFIED' },
              { 'radar.classification': '' },
              { 'radar.classification': null }
            ]
          }
        : {};

      const candidates = await Lead.find(filter)
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .select('name phone address website hasWebsite category description keyword location province webAudit dossier tags labels radar')
        .lean();

      const summary = {
        processed: 0,
        aiCallsUsed: 0,
        counts: { RADAR: 0, BOTH: 0, SYSTEMS: 0, UNKNOWN: 0 }
      };

      const bulkOps = [];
      for (const lead of candidates) {
        const allowAiNow = Boolean(useAiOnAmbiguous && summary.aiCallsUsed < safeMaxAi);
        const result = await classifyLeadForRadar(lead, { useAi: allowAiNow, forceAi: false });
        if (result.method === 'rules+ai') {
          summary.aiCallsUsed++;
        }

        summary.processed++;
        if (Object.prototype.hasOwnProperty.call(summary.counts, result.classification)) {
          summary.counts[result.classification]++;
        }

        const prevRadar = lead.radar || {};
        bulkOps.push({
          updateOne: {
            filter: { _id: lead._id },
            update: {
              $set: {
                'radar.analyzedAt': result.analyzedAt,
                'radar.classification': result.classification,
                'radar.niche': result.niche,
                'radar.nicheLabel': result.nicheLabel,
                'radar.rubro': result.rubro,
                'radar.productsSold': result.productsSold,
                'radar.businessRole': result.businessRole,
                'radar.confidence': result.confidence,
                'radar.confidenceBand': result.confidenceBand,
                'radar.reason': result.reason,
                'radar.systemsFitReason': result.systemsFitReason,
                'radar.evidenceSources': result.evidenceSources,
                'radar.evidenceFacts': result.evidenceFacts,
                'radar.method': result.method,
                'radar.needsHumanReview': result.needsHumanReview,
                'radar.commercialStatus': prevRadar.commercialStatus || 'pendiente'
              }
            }
          }
        });
      }

      if (bulkOps.length > 0) {
        await Lead.bulkWrite(bulkOps);
      }

      res.json({
        success: true,
        summary
      });
    } catch (error) {
      console.error('❌ [Radar API] Error en classify-batch:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * POST /api/radar/preview-message/:id
   * Genera la vista previa del borrador de NatoH Radar (y la opción Systems por separado si es BOTH).
   */
  router.post('/preview-message/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const { variantId = '', useAiPersonalization = false, senderName = 'Martin', niche = '' } = req.body || {};

      const lead = await Lead.findById(id).lean();
      if (!lead) {
        return res.status(404).json({ success: false, error: 'Empresa no encontrada' });
      }

      const preview = await buildMessagePreviewForLead(lead, {
        variantId,
        useAiPersonalization: Boolean(useAiPersonalization),
        senderName,
        niche
      });

      // Guardar último borrador generado para comodidad del operador (sin marcar contacto ni enviar)
      await Lead.findByIdAndUpdate(id, {
        $set: {
          'radar.lastDraftMessage': preview.radarDraft.text,
          'radar.lastDraftVariant': preview.radarDraft.variantId,
          'radar.lastDraftAt': new Date()
        }
      });

      res.json({
        success: true,
        preview
      });
    } catch (error) {
      console.error('❌ [Radar API] Error generando preview de mensaje Radar:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * PATCH /api/radar/leads/:id/tracking
   * Actualiza estado comercial, elección de producto (BOTH), exclusión (opt-out), autorización y notas.
   * Completamente aislado del estado `Lead.status` de NatoH Systems.
   */
  router.patch('/leads/:id/tracking', async (req, res) => {
    try {
      const { id } = req.params;
      const {
        commercialStatus,
        preferredProduct,
        contactOptOut,
        contactAuthorized,
        authorizedChannel,
        authorizedNotes,
        commercialNotes,
        manualClassification,
        manualNiche,
        statusNote = ''
      } = req.body || {};

      const lead = await Lead.findById(id);
      if (!lead) {
        return res.status(404).json({ success: false, error: 'Empresa no encontrada' });
      }

      const setFields = {};
      const pushOps = {};

      if (commercialStatus !== undefined) {
        if (!VALID_COMMERCIAL_STATUSES.has(commercialStatus)) {
          return res.status(400).json({ success: false, error: `Estado comercial inválido: ${commercialStatus}` });
        }
        setFields['radar.commercialStatus'] = commercialStatus;
        if ((lead.radar?.commercialStatus || 'pendiente') !== commercialStatus) {
          pushOps['radar.statusHistory'] = {
            status: commercialStatus,
            at: new Date(),
            note: String(statusNote || '').trim()
          };
        }
      }

      if (preferredProduct !== undefined) {
        if (!['', 'RADAR', 'SYSTEMS'].includes(preferredProduct)) {
          return res.status(400).json({ success: false, error: 'preferredProduct debe ser RADAR, SYSTEMS o vacío' });
        }
        setFields['radar.preferredProduct'] = preferredProduct;
      }

      if (typeof contactOptOut === 'boolean') {
        setFields['radar.contactOptOut'] = contactOptOut;
        if (contactOptOut) {
          setFields['radar.contactAuthorized'] = false;
        }
      }

      if (typeof contactAuthorized === 'boolean') {
        setFields['radar.contactAuthorized'] = contactAuthorized;
      }

      if (authorizedChannel !== undefined) {
        if (!VALID_CHANNELS.has(authorizedChannel)) {
          return res.status(400).json({ success: false, error: `Canal inválido: ${authorizedChannel}` });
        }
        setFields['radar.authorizedChannel'] = authorizedChannel;
      }

      if (authorizedNotes !== undefined) {
        setFields['radar.authorizedNotes'] = String(authorizedNotes || '').trim().slice(0, 500);
      }

      if (commercialNotes !== undefined) {
        setFields['radar.commercialNotes'] = String(commercialNotes || '').trim().slice(0, 2000);
      }

      if (manualClassification !== undefined && VALID_CLASSIFICATIONS.has(manualClassification)) {
        setFields['radar.classification'] = manualClassification;
        setFields['radar.method'] = 'manual';
        setFields['radar.needsHumanReview'] = manualClassification === 'UNKNOWN';
      }

      if (manualNiche !== undefined && Object.prototype.hasOwnProperty.call(RADAR_NICHES, manualNiche)) {
        setFields['radar.niche'] = manualNiche;
        setFields['radar.nicheLabel'] = RADAR_NICHES[manualNiche].label;
      }

      const updateDoc = {};
      if (Object.keys(setFields).length > 0) updateDoc.$set = setFields;
      if (Object.keys(pushOps).length > 0) updateDoc.$push = pushOps;

      const updated = await Lead.findByIdAndUpdate(id, updateDoc, { new: true }).lean();

      res.json({
        success: true,
        lead: {
          ...updated,
          _id: updated._id.toString(),
          radarEligibility: checkRadarContactEligibility(updated)
        }
      });
    } catch (error) {
      console.error('❌ [Radar API] Error actualizando tracking:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * POST /api/radar/leads/:id/contact
   * Contacto individual revisado por humano con cumplimiento estricto:
   *  - Bloquea excluidos / opt-out / UNKNOWN
   *  - Exige elegir un solo producto si la empresa es BOTH (jamás envía ambas propuestas)
   *  - Previene duplicados salvo seguimiento explícito (`allowFollowUp: true`)
   *  - Requiere `contactAuthorized === true` para registrar o enviar contacto individual
   *  - Modo por defecto `log_manual`: registra el contacto hecho por el operador (copia/email/tel) sin disparar bots
   *  - Modo `send_authorized_whatsapp`: solo si el operador confirma explícitamente autorización de canal WhatsApp
   *    y el bot está conectado; envía ese único mensaje individual y pausa `botPaused: true` para aislar de Systems.
   */
  router.post('/leads/:id/contact', async (req, res) => {
    try {
      const { id } = req.params;
      const {
        mode = 'log_manual', // 'log_manual' | 'send_authorized_whatsapp'
        channel = 'manual_copy',
        message = '',
        preferredProduct = '',
        allowFollowUp = false,
        confirmAuthorizedIndividualSend = false,
        instanceId = 'bot_1'
      } = req.body || {};

      const cleanMessage = String(message || '').trim();
      if (!cleanMessage) {
        return res.status(400).json({ success: false, error: 'El mensaje a registrar o enviar no puede estar vacío.' });
      }

      const lead = await Lead.findById(id).lean();
      if (!lead) {
        return res.status(404).json({ success: false, error: 'Empresa no encontrada' });
      }

      const eligibility = checkRadarContactEligibility(lead, { allowFollowUp, preferredProduct });

      if (eligibility.excluded) {
        return res.status(403).json({
          success: false,
          error: 'Contacto bloqueado por reglas de exclusión o revisión pendiente.',
          blockers: eligibility.blockers
        });
      }

      if (eligibility.needsProductChoice) {
        return res.status(400).json({
          success: false,
          error: 'Esta empresa es BOTH: elegí primero si presentar NatoH Radar o NatoH Systems (nunca enviar ambas propuestas juntas).'
        });
      }

      if (eligibility.hasPreviousRadarContact && !allowFollowUp) {
        return res.status(409).json({
          success: false,
          error: 'Prevención de duplicados: esta empresa ya tiene un contacto previo registrado en NatoH Radar. Marcá seguimiento explícito si corresponde continuar la conversación.'
        });
      }

      if (!lead.radar?.contactAuthorized) {
        return res.status(403).json({
          success: false,
          error: 'Falta confirmación de autorización de contacto individual (contactAuthorized=true) conforme a las políticas del canal.'
        });
      }

      let dispatchedViaWhatsApp = false;
      if (mode === 'send_authorized_whatsapp') {
        if (!confirmAuthorizedIndividualSend) {
          return res.status(403).json({
            success: false,
            error: 'Se requiere confirmación explícita del operador para envío individual por WhatsApp autorizado.'
          });
        }
        if (lead.radar?.authorizedChannel !== 'whatsapp') {
          return res.status(403).json({
            success: false,
            error: 'El canal autorizado configurado para esta empresa no es WhatsApp.'
          });
        }
        if (!lead.phone) {
          return res.status(400).json({
            success: false,
            error: 'La empresa no tiene teléfono registrado.'
          });
        }
        const io = typeof getIo === 'function' ? getIo() : null;
        const botsMap = typeof getConnectedBots === 'function' ? getConnectedBots() : null;
        const botSocketId = botsMap ? botsMap.get(instanceId) : null;
        if (!io || !botSocketId) {
          return res.status(503).json({
            success: false,
            error: `La instancia ${instanceId} no está conectada. Podés copiar el mensaje y registrar el contacto manual.`
          });
        }

        io.to(botSocketId).emit('bot_command', {
          command: 'send_whatsapp_message',
          payload: {
            phone: lead.phone,
            message: cleanMessage
          }
        });
        dispatchedViaWhatsApp = true;
      }

      const nextStatus = (!lead.radar?.commercialStatus || lead.radar.commercialStatus === 'pendiente')
        ? 'revisado'
        : lead.radar.commercialStatus;

      const effectiveChannel = dispatchedViaWhatsApp ? 'whatsapp' : (VALID_CHANNELS.has(channel) ? channel : 'manual_copy');
      const setUpdate = {
        'radar.lastRadarContactAt': new Date(),
        'radar.lastRadarContactChannel': effectiveChannel,
        'radar.lastDraftMessage': cleanMessage,
        'radar.commercialStatus': nextStatus
      };
      if (eligibility.chosenProduct) {
        setUpdate['radar.preferredProduct'] = eligibility.chosenProduct;
      }
      // Si el operador realizó contacto individual por WhatsApp, pausar el bot automático de Systems para evitar colisión
      if (dispatchedViaWhatsApp) {
        setUpdate.botPaused = true;
        setUpdate.manualIntervention = true;
      }

      const updated = await Lead.findByIdAndUpdate(
        id,
        {
          $set: setUpdate,
          $inc: { 'radar.radarContactCount': 1 },
          $push: {
            'radar.statusHistory': {
              status: nextStatus,
              at: new Date(),
              note: dispatchedViaWhatsApp
                ? `Contacto individual autorizado por WhatsApp (${eligibility.chosenProduct || 'RADAR'})`
                : `Contacto individual registrado manualmente (${effectiveChannel} · ${eligibility.chosenProduct || 'RADAR'})`
            }
          }
        },
        { new: true }
      ).lean();

      res.json({
        success: true,
        dispatchedViaWhatsApp,
        lead: {
          ...updated,
          _id: updated._id.toString(),
          radarEligibility: checkRadarContactEligibility(updated)
        }
      });
    } catch (error) {
      console.error('❌ [Radar API] Error en POST /api/radar/leads/:id/contact:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // =========================================================================
  // 🗺️ SEGMENTACIÓN INDEPENDIENTE: «Radar Buenos Aires»
  //    CABA, GBA Norte, GBA Oeste, GBA Sur, La Plata e Interior Bonaerense
  //    (Acero Inoxidable, Refrigeración Com./Ind. y Equipamiento Gastronómico)
  //    Conserva leads originales · Evita duplicados · Sin envíos automáticos
  // =========================================================================

  /**
   * POST /api/radar/segments/buenos-aires/build
   * Construye o actualiza la segmentación «Radar Buenos Aires» sobre la base de leads existente
   * sin duplicar registros, sin modificar campañas actuales y sin iniciar envíos automáticos.
   */
  router.post('/segments/buenos-aires/build', async (req, res) => {
    try {
      const {
        limit = 25000,
        onlyUnevaluated = false,
        useAiOnAmbiguous = false,
        maxAiCalls = 15,
        forceReclassify = false
      } = req.body || {};

      const safeLimit = Math.min(50000, Math.max(1, parseInt(limit, 10) || 25000));
      const parsedMaxAi = Number.isFinite(Number(maxAiCalls)) ? parseInt(maxAiCalls, 10) : 15;
      const safeMaxAi = Math.min(50, Math.max(0, parsedMaxAi));

      const filter = onlyUnevaluated
        ? {
            $or: [
              { 'radar.buenosAiresSegment.evaluatedAt': { $exists: false } },
              { 'radar.buenosAiresSegment.evaluatedAt': null }
            ]
          }
        : {};

      const leads = await Lead.find(filter)
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .select('name phone address website hasWebsite category description keyword location province scannedZoneName placeKey lat lng webAudit dossier tags labels radar')
        .lean();

      let aiCallsUsed = 0;
      const bulkOps = [];
      const evaluatedDocs = [];

      for (const lead of leads) {
        // Respetar revisiones manuales previas del operador salvo que se pida forceReclassify explícito
        if (lead.radar?.buenosAiresSegment?.manualReviewed && !forceReclassify) {
          evaluatedDocs.push(lead);
          continue;
        }

        const allowAiNow = Boolean(useAiOnAmbiguous && aiCallsUsed < safeMaxAi);
        const { radar, buenosAiresSegment } = await evaluateLeadForRadarBuenosAires(lead, {
          useAi: allowAiNow,
          forceReclassify: Boolean(forceReclassify)
        });
        if (radar.method === 'rules+ai') aiCallsUsed++;

        const prevRadar = lead.radar || {};
        const setObj = {
          'radar.buenosAiresSegment': buenosAiresSegment
        };

        // Si el lead no tenía clasificación Radar previa (o se forzó), persistir también la clasificación Radar
        if (!prevRadar.classification || prevRadar.classification === 'UNCLASSIFIED' || forceReclassify) {
          setObj['radar.analyzedAt'] = radar.analyzedAt;
          setObj['radar.classification'] = radar.classification;
          setObj['radar.niche'] = radar.niche;
          setObj['radar.nicheLabel'] = radar.nicheLabel;
          setObj['radar.rubro'] = radar.rubro;
          setObj['radar.productsSold'] = radar.productsSold;
          setObj['radar.businessRole'] = radar.businessRole;
          setObj['radar.confidence'] = radar.confidence;
          setObj['radar.confidenceBand'] = radar.confidenceBand;
          setObj['radar.reason'] = radar.reason;
          setObj['radar.systemsFitReason'] = radar.systemsFitReason;
          setObj['radar.evidenceSources'] = radar.evidenceSources;
          setObj['radar.evidenceFacts'] = radar.evidenceFacts;
          setObj['radar.method'] = radar.method;
          setObj['radar.needsHumanReview'] = radar.needsHumanReview;
          setObj['radar.commercialStatus'] = prevRadar.commercialStatus || 'pendiente';
        }

        bulkOps.push({
          updateOne: {
            filter: { _id: lead._id },
            update: { $set: setObj }
          }
        });

        evaluatedDocs.push({
          ...lead,
          radar: {
            ...prevRadar,
            ...radar,
            commercialStatus: prevRadar.commercialStatus || 'pendiente',
            buenosAiresSegment
          }
        });
      }

      if (bulkOps.length > 0) {
        const CHUNK = 400;
        for (let i = 0; i < bulkOps.length; i += CHUNK) {
          await Lead.bulkWrite(bulkOps.slice(i, i + CHUNK));
        }
      }

      const summary = buildRadarBuenosAiresSummary(evaluatedDocs);
      res.json({
        success: true,
        segmentName: SEGMENT_NAME,
        processedRecords: leads.length,
        aiCallsUsed,
        summary
      });
    } catch (error) {
      console.error('❌ [Radar BA] Error en build:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * Helper interno: obtiene y deduplica los leads ya evaluados para «Radar Buenos Aires» con filtros.
   */
  async function fetchFilteredBuenosAiresSegment(queryParams = {}) {
    const {
      segmentStatus = 'CALIFICADO_PROVEEDOR', // CALIFICADO_PROVEEDOR | EN_REVISION | COMPRADOR_OPORTUNIDAD | NO_APLICA | all
      niche = 'all',
      zone = 'all',
      search = '',
      excludeOptOut = 'false'
    } = queryParams;

    const dbQuery = {
      'radar.buenosAiresSegment.segmentName': SEGMENT_NAME
    };
    const andClauses = [];

    if (segmentStatus && segmentStatus !== 'all' && VALID_BA_SEGMENT_STATUSES.has(segmentStatus)) {
      andClauses.push({ 'radar.buenosAiresSegment.status': segmentStatus });
    }
    if (niche && niche !== 'all') {
      andClauses.push({ 'radar.buenosAiresSegment.niche': niche });
    }
    if (zone && zone !== 'all' && VALID_BA_ZONES.has(zone)) {
      andClauses.push({ 'radar.buenosAiresSegment.zone': zone });
    }
    if (excludeOptOut === 'true') {
      andClauses.push({ 'radar.contactOptOut': { $ne: true } });
    }
    if (search && String(search).trim()) {
      const rx = { $regex: String(search).trim(), $options: 'i' };
      andClauses.push({
        $or: [
          { name: rx },
          { category: rx },
          { address: rx },
          { location: rx },
          { 'radar.rubro': rx },
          { 'radar.productsSold': rx },
          { 'radar.buenosAiresSegment.normalizedLocality': rx }
        ]
      });
    }
    if (andClauses.length > 0) dbQuery.$and = andClauses;

    const rawLeads = await Lead.find(dbQuery)
      .sort({ 'radar.confidence': -1, 'radar.buenosAiresSegment.evaluatedAt': -1, createdAt: -1 })
      .select('name phone address website hasWebsite category description location province scannedZoneName placeKey status tags labels botPaused dossier.targetService dossier.targetServiceLabel dossier.primaryPain dossier.consultativeHook radar createdAt')
      .lean();

    const { uniqueLeads, duplicatesSkipped } = deduplicateSegmentLeads(rawLeads);
    return { uniqueLeads, duplicatesSkipped };
  }

  /**
   * GET /api/radar/segments/buenos-aires/summary
   * Totales deduplicados de empresas calificadas por rubro y por zona (matriz Rubro × Zona).
   */
  router.get('/segments/buenos-aires/summary', async (req, res) => {
    try {
      const allEvaluated = await Lead.find({
        'radar.buenosAiresSegment.segmentName': SEGMENT_NAME
      })
        .select('name phone location placeKey radar.confidence radar.buenosAiresSegment')
        .lean();

      const summary = buildRadarBuenosAiresSummary(allEvaluated);
      res.json({
        success: true,
        niches: RADAR_BA_CORE_NICHES,
        zones: BA_ZONES,
        summary
      });
    } catch (error) {
      console.error('❌ [Radar BA] Error en summary:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * GET /api/radar/segments/buenos-aires/leads
   * Listado paginado y deduplicado para revisión humana de «Radar Buenos Aires».
   */
  router.get('/segments/buenos-aires/leads', async (req, res) => {
    try {
      const safePage = Math.max(1, parseInt(req.query.page, 10) || 1);
      const safeLimit = Math.min(250, Math.max(1, parseInt(req.query.limit, 10) || 50));

      const { uniqueLeads, duplicatesSkipped } = await fetchFilteredBuenosAiresSegment(req.query);
      const total = uniqueLeads.length;
      const slice = uniqueLeads.slice((safePage - 1) * safeLimit, safePage * safeLimit).map(l => ({
        ...l,
        _id: l._id.toString(),
        radarEligibility: checkRadarContactEligibility(l)
      }));

      res.json({
        success: true,
        segmentName: SEGMENT_NAME,
        duplicatesSkipped,
        leads: slice,
        pagination: {
          total,
          page: safePage,
          limit: safeLimit,
          totalPages: Math.max(1, Math.ceil(total / safeLimit))
        }
      });
    } catch (error) {
      console.error('❌ [Radar BA] Error en leads:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * PATCH /api/radar/segments/buenos-aires/leads/:id
   * Revisión humana individual de zona, localidad normalizada, rubro y estado del segmento
   * sin alterar el lead original ni campañas de NatoH Systems.
   */
  router.patch('/segments/buenos-aires/leads/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const { status, zone, normalizedLocality, niche } = req.body || {};

      const lead = await Lead.findById(id).lean();
      if (!lead) return res.status(404).json({ success: false, error: 'Empresa no encontrada' });

      const setFields = {
        'radar.buenosAiresSegment.segmentName': SEGMENT_NAME,
        'radar.buenosAiresSegment.manualReviewed': true,
        'radar.buenosAiresSegment.evaluatedAt': new Date()
      };

      if (status !== undefined) {
        if (!VALID_BA_SEGMENT_STATUSES.has(status)) {
          return res.status(400).json({ success: false, error: `Estado de segmento inválido: ${status}` });
        }
        setFields['radar.buenosAiresSegment.status'] = status;
        if (status === 'CALIFICADO_PROVEEDOR') {
          setFields['radar.buenosAiresSegment.roleType'] = 'PROVEEDOR_RADAR';
          setFields['radar.buenosAiresSegment.activityNeedsReview'] = false;
          setFields['radar.buenosAiresSegment.reviewReasons'] = [];
        } else if (status === 'COMPRADOR_OPORTUNIDAD') {
          setFields['radar.buenosAiresSegment.roleType'] = 'COMPRADOR_POTENCIAL';
        } else if (status === 'NO_APLICA') {
          setFields['radar.buenosAiresSegment.roleType'] = 'NO_RELACIONADO';
        }
      }

      if (zone !== undefined) {
        if (!VALID_BA_ZONES.has(zone)) {
          return res.status(400).json({ success: false, error: `Zona inválida: ${zone}` });
        }
        setFields['radar.buenosAiresSegment.zone'] = zone;
        setFields['radar.buenosAiresSegment.zoneLabel'] = BA_ZONE_LABEL_MAP[zone];
        const isInBA = ['CABA', 'GBA_NORTE', 'GBA_OESTE', 'GBA_SUR', 'LA_PLATA', 'INTERIOR_PBA'].includes(zone);
        setFields['radar.buenosAiresSegment.inBuenosAiresScope'] = isInBA;
        setFields['radar.buenosAiresSegment.locationNeedsReview'] = zone === 'POR_REVISAR';
      }

      if (normalizedLocality !== undefined) {
        setFields['radar.buenosAiresSegment.normalizedLocality'] = String(normalizedLocality || '').trim().slice(0, 120);
      }

      if (niche !== undefined && ['', 'acero_inoxidable', 'refrigeracion', 'equipamiento_gastronomico'].includes(niche)) {
        setFields['radar.buenosAiresSegment.niche'] = niche;
        const foundN = RADAR_BA_CORE_NICHES.find(n => n.id === niche);
        setFields['radar.buenosAiresSegment.nicheLabel'] = foundN ? foundN.label : '';
        if (niche) {
          setFields['radar.niche'] = niche;
          setFields['radar.nicheLabel'] = foundN.label;
        }
      }

      const updated = await Lead.findByIdAndUpdate(id, { $set: setFields }, { new: true }).lean();
      res.json({
        success: true,
        lead: {
          ...updated,
          _id: updated._id.toString(),
          radarEligibility: checkRadarContactEligibility(updated)
        }
      });
    } catch (error) {
      console.error('❌ [Radar BA] Error actualizando revisión manual:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  /**
   * GET /api/radar/segments/buenos-aires/export
   * Exporta la segmentación deduplicada «Radar Buenos Aires» en CSV (Excel UTF-8) o JSON.
   */
  router.get('/segments/buenos-aires/export', async (req, res) => {
    try {
      const format = String(req.query.format || 'csv').toLowerCase();
      const { uniqueLeads, duplicatesSkipped } = await fetchFilteredBuenosAiresSegment(req.query);

      const dateTag = new Date().toISOString().slice(0, 10);
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="radar-buenos-aires-${dateTag}.json"`);
        return res.json({
          success: true,
          segmentName: SEGMENT_NAME,
          exportedAt: new Date().toISOString(),
          totalUnique: uniqueLeads.length,
          duplicatesSkipped,
          leads: uniqueLeads.map(l => ({
            id: l._id.toString(),
            name: l.name,
            phone: l.phone,
            website: l.website,
            address: l.address,
            category: l.category,
            radarClassification: l.radar?.classification || '',
            confidence: l.radar?.confidence ?? null,
            productsSold: l.radar?.productsSold || [],
            commercialStatus: l.radar?.commercialStatus || 'pendiente',
            contactOptOut: Boolean(l.radar?.contactOptOut),
            buenosAiresSegment: l.radar?.buenosAiresSegment || {}
          }))
        });
      }

      const csv = exportSegmentToCsv(uniqueLeads);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="radar-buenos-aires-${dateTag}.csv"`);
      return res.send(csv);
    } catch (error) {
      console.error('❌ [Radar BA] Error en export:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  return router;
}

module.exports = { createRadarRouter };

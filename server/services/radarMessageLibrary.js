/**
 * 💬 NATOH RADAR — BIBLIOTECA INDEPENDIENTE DE MENSAJES Y CUMPLIMIENTO
 *
 * Completamente separada de los mensajes y campañas actuales de NatoH Systems.
 * Principios comerciales:
 *  - En el primer contacto NO se intenta vender suscripción ni precios.
 *  - Se presenta el valor de recibir una muestra de proyectos reales/verificables
 *    detectados por NatoH Radar (https://radar.nexteweb.com/) según el nicho.
 *  - Solo usa información empresarial verificable del registro (sin inventar datos).
 *  - Para empresas clasificadas como BOTH, presenta ambas opciones por separado para
 *    que el operador humano elija cuál presentar primero (jamás envía ambas juntas).
 *  - Respeta exclusiones (opt-out, etiquetas de exclusión, preferencias de contacto)
 *    y exige autorización explícita para contacto individual permitido.
 */

const axios = require('axios');
const path = require('path');

try {
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
  require('dotenv').config({ path: path.join(__dirname, '../../.env') });
  require('dotenv').config({ path: path.join(__dirname, '../../bot/.env') });
} catch (_) {}

const EXCLUDED_TAG_PATTERNS = [
  /no[\s_-]?responder/i,
  /no[\s_-]?contactar/i,
  /no[\s_-]?molestar/i,
  /opt[\s_-]?out/i,
  /excluid/i,
  /baja/i,
  /spam/i,
  /bloquead/i
];

const RADAR_COMMERCIAL_STATUSES = [
  { id: 'pendiente', label: 'Pendiente', color: '#8696a0' },
  { id: 'revisado', label: 'Revisado', color: '#53bdeb' },
  { id: 'interesado', label: 'Interesado', color: '#a855f7' },
  { id: 'demo_agendada', label: 'Demo agendada', color: '#f59e0b' },
  { id: 'muestra_entregada', label: 'Muestra entregada', color: '#38bdf8' },
  { id: 'cliente', label: 'Cliente', color: '#00a884' },
  { id: 'no_interesado', label: 'No interesado', color: '#ef4444' }
];

/**
 * Determina la zona verificable a mencionar en el mensaje sin inventar ubicaciones.
 */
function resolveVerifiedZoneLabel(lead = {}) {
  const raw = `${lead.province || ''} ${lead.location || ''} ${lead.address || ''}`.toLowerCase();
  if (!raw.trim()) return 'Buenos Aires';
  if (/buenos aires|caba|capital federal|gba|palermo|belgrano|recoleta|caballito|mor[oó]n|ramos mej|quilmes|lan[uú]s|lomas|san isidro|vicente l[oó]pez|tigre|pilar|la plata|mar del plata|avellaneda|san mart[ií]n|castelar|ituzaing|haedo|merlo|moreno/.test(raw)) {
    return 'Buenos Aires';
  }
  if (/c[oó]rdoba/.test(raw)) return 'Córdoba y Buenos Aires';
  if (/rosario|santa fe/.test(raw)) return 'Santa Fe y Buenos Aires';
  if (/mendoza/.test(raw)) return 'Mendoza y Buenos Aires';
  if (/neuqu[eé]n|r[ií]o negro|bariloche/.test(raw)) return 'Patagonia y Buenos Aires';
  if (/tucum[aá]n|salta|jujuy/.test(raw)) return 'NOA y Buenos Aires';
  return 'Argentina (principalmente Buenos Aires)';
}

/**
 * Biblioteca independiente por nicho de NatoH Radar.
 * Basada en el tono consultivo de Martin (ofrecer muestra de oportunidades reales, sin venta agresiva).
 */
const RADAR_MESSAGE_LIBRARY = {
  acero_inoxidable: {
    niche: 'acero_inoxidable',
    nicheLabel: 'Acero Inoxidable',
    variants: [
      {
        id: 'muestra_martin_inox',
        title: 'Primer contacto — Muestra de proyectos (Recomendado)',
        goal: 'Ofrecer muestra gratuita de oportunidades verificables sin vender suscripción.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires', productFocus = 'equipamiento de acero inoxidable' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Estamos desarrollando una plataforma que detecta nuevos supermercados, restaurantes y plantas en expansión que podrían necesitar ${productFocus}. Ya tenemos algunos proyectos identificados en ${zone}. ¿Te gustaría que te comparta una muestra para que veas si les puede servir comercialmente?`
      },
      {
        id: 'directo_mesadas_inox',
        title: 'Variante corta — Mesadas, campanas y mobiliario inox',
        goal: 'Mensaje breve orientado a fabricantes de mesadas, bachas y campanas.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Armamos NatoH Radar para detectar obras, aperturas y ampliaciones verificables de locales gastronómicos, supermercados y plantas alimenticias antes de que salgan a pedir presupuestos de mesadas y equipamiento en acero inoxidable. Ya relevamos proyectos recientes en ${zone}. ¿Querés que te pase una muestra gratuita para ver si les suma comercialmente?`
      },
      {
        id: 'seguimiento_muestra_inox',
        title: 'Seguimiento suave — Entrega de muestra',
        goal: 'Para cuando el contacto confirmó interés en recibir la muestra.',
        build: ({ companyName = 'tu empresa', zone = 'Buenos Aires' }) =>
          `Perfecto, te armé una selección breve de proyectos recientes y verificables en ${zone} con potencial necesidad de trabajos en acero inoxidable para que veas el formato de ficha (hecho verificado, ubicación, etapa de obra y fuente oficial). Decime si preferís que te la pase por acá o por correo para revisarla con el equipo de ${companyName}.`
      }
    ]
  },
  refrigeracion: {
    niche: 'refrigeracion',
    nicheLabel: 'Refrigeración Comercial e Industrial',
    variants: [
      {
        id: 'muestra_martin_frio',
        title: 'Primer contacto — Muestra de proyectos de frío (Recomendado)',
        goal: 'Ofrecer muestra de aperturas y ampliaciones que podrían requerir cámaras o frío comercial/industrial.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires', productFocus = 'cámaras frigoríficas y refrigeración comercial o industrial' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Estamos desarrollando una plataforma que detecta nuevos supermercados, depósitos, frigoríficos y plantas en expansión que podrían necesitar ${productFocus}. Ya tenemos algunos proyectos identificados en ${zone}. ¿Te gustaría que te comparta una muestra para que veas si les puede servir comercialmente?`
      },
      {
        id: 'directo_camaras_frio',
        title: 'Variante corta — Cámaras frigoríficas y paneles',
        goal: 'Enfoque específico en detección temprana antes de pedido de cotización.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Creamos NatoH Radar para identificar aperturas, ampliaciones y obras verificables de supermercados, centros logísticos y plantas alimenticias en ${zone} que suelen requerir cámaras frigoríficas o equipos de frío. ¿Te sirve que te comparta una muestra sin compromiso para ver si les aporta oportunidades comerciales?`
      },
      {
        id: 'seguimiento_muestra_frio',
        title: 'Seguimiento suave — Entrega de muestra',
        goal: 'Para enviar fichas verificadas una vez confirmado el interés.',
        build: ({ companyName = 'tu empresa', zone = 'Buenos Aires' }) =>
          `Genial, ya preparé una muestra corta con obras y ampliaciones verificables en ${zone} relevantes para refrigeración comercial/industrial, separando el hecho verificado de la inferencia comercial y con enlace a la fuente pública. ¿Por qué canal preferís que te la comparta para ${companyName}?`
      }
    ]
  },
  equipamiento_gastronomico: {
    niche: 'equipamiento_gastronomico',
    nicheLabel: 'Equipamiento Gastronómico y Cocinas Industriales',
    variants: [
      {
        id: 'muestra_martin_gastro',
        title: 'Primer contacto — Muestra de aperturas gastronómicas (Recomendado)',
        goal: 'Ofrecer muestra de restaurantes, hoteles, panaderías y locales en obra o expansión.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires', productFocus = 'cocinas industriales y equipamiento gastronómico' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Estamos desarrollando una plataforma que detecta nuevos restaurantes, hoteles, panaderías y locales en expansión que podrían necesitar ${productFocus}. Ya tenemos algunos proyectos identificados en ${zone}. ¿Te gustaría que te comparta una muestra para que veas si les puede servir comercialmente?`
      },
      {
        id: 'directo_cocinas_gastro',
        title: 'Variante corta — Obras y aperturas antes de licitar',
        goal: 'Enfoque breve en llegar antes que la competencia.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Con NatoH Radar detectamos permisos de obra, aperturas y ampliaciones verificables de locales gastronómicos, hoteles y cadenas de alimentos en ${zone} antes de que salgan a pedir presupuestos de equipamiento gastronómico. ¿Te gustaría recibir una muestra para evaluar si les sirve comercialmente?`
      },
      {
        id: 'seguimiento_muestra_gastro',
        title: 'Seguimiento suave — Entrega de muestra',
        goal: 'Seguimiento para entregar fichas de muestra.',
        build: ({ companyName = 'tu empresa', zone = 'Buenos Aires' }) =>
          `Buenísimo, preparé una muestra de proyectos verificados en ${zone} (aperturas y ampliaciones gastronómicas con etapa y fuente oficial) para que evalúen si encaja con el perfil comercial de ${companyName}. Decime si te la paso por acá o por mail.`
      }
    ]
  },
  servicios_relacionados: {
    niche: 'servicios_relacionados',
    nicheLabel: 'Instalaciones Térmicas, Extracción y Montaje B2B',
    variants: [
      {
        id: 'muestra_martin_servicios',
        title: 'Primer contacto — Muestra de obras y ampliaciones (Recomendado)',
        goal: 'Ofrecer muestra de proyectos en obra/expansión para instalaciones técnicas.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires', productFocus = 'instalaciones térmicas, extracción o montaje industrial' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Estamos desarrollando una plataforma que detecta nuevas obras, ampliaciones comerciales y plantas en expansión que podrían necesitar ${productFocus}. Ya tenemos algunos proyectos identificados en ${zone}. ¿Te gustaría que te comparta una muestra para que veas si les puede servir comercialmente?`
      },
      {
        id: 'directo_montaje',
        title: 'Variante corta — Detección temprana de obras',
        goal: 'Mensaje breve orientado a contratistas técnicos B2B.',
        build: ({ senderName = 'Martin', zone = 'Buenos Aires' }) =>
          `Hola, ¿cómo estás? Soy ${senderName}, de NatoH Systems. Estamos armando NatoH Radar para detectar permisos de obra, ampliaciones e inversiones verificables en ${zone} para proveedores de instalaciones técnicas y montaje comercial/industrial. ¿Te paso una muestra breve para ver si les resulta útil?`
      }
    ]
  }
};

function getLibraryCatalog() {
  return Object.values(RADAR_MESSAGE_LIBRARY).map(group => ({
    niche: group.niche,
    nicheLabel: group.nicheLabel,
    variants: group.variants.map(v => ({
      id: v.id,
      title: v.title,
      goal: v.goal,
      sample: v.build({ senderName: 'Martin', zone: 'Buenos Aires', companyName: '[Empresa]' })
    }))
  }));
}

/**
 * Verifica elegibilidad de contacto individual para NatoH Radar respetando:
 *  - Registros de exclusión (opt-out explícito, etiquetas CRM/WhatsApp de exclusión)
 *  - Prevención de duplicados en Radar
 *  - Elección explícita de producto cuando la empresa es BOTH
 *  - Autorización verificada para envío individual
 */
function checkRadarContactEligibility(lead = {}, options = {}) {
  const { allowFollowUp = false, preferredProduct = '' } = options;
  const radar = lead.radar || {};
  const blockers = [];
  const warnings = [];

  // 1. Exclusiones explícitas (opt-out o etiquetas de exclusión)
  if (radar.contactOptOut === true) {
    blockers.push('La empresa figura en el registro de exclusión (opt-out) de NatoH Radar.');
  }

  const allTags = [
    ...(Array.isArray(lead.tags) ? lead.tags : []),
    ...(Array.isArray(lead.labels) ? lead.labels : [])
  ];
  const matchedExclusionTags = allTags.filter(t => EXCLUDED_TAG_PATTERNS.some(rx => rx.test(String(t || ''))));
  if (matchedExclusionTags.length > 0) {
    blockers.push(`Contacto excluido por etiqueta/preferencia existente: ${matchedExclusionTags.join(', ')}.`);
  }

  if (radar.commercialStatus === 'no_interesado') {
    blockers.push('El estado comercial en NatoH Radar es "No interesado".');
  }

  if (lead.rejectionCategory === 'molesto_o_spam') {
    blockers.push('El contacto manifestó rechazo por contacto no deseado en el CRM.');
  }

  // 2. Prevención de duplicados
  if ((radar.radarContactCount || 0) > 0 && !allowFollowUp) {
    warnings.push(`Ya existe ${radar.radarContactCount} contacto(s) registrado(s) en NatoH Radar (último: ${radar.lastRadarContactAt ? new Date(radar.lastRadarContactAt).toLocaleDateString('es-AR') : 'reciente'}). Evitá duplicar el primer contacto.`);
  }

  // 3. Empresas UNKNOWN / SYSTEMS: advertir antes de enviar propuesta de Radar
  if (radar.classification === 'UNKNOWN' || radar.classification === 'UNCLASSIFIED') {
    blockers.push('Empresa sin clasificar o con información insuficiente (UNKNOWN): requiere revisión humana antes de contactar.');
  }
  if (radar.classification === 'SYSTEMS') {
    warnings.push('Esta empresa clasificó como SYSTEMS (no como cliente de Radar). Revisá antes de presentar Radar.');
  }

  // 4. Empresas BOTH: exigir elección explícita del producto a presentar primero
  const chosenProduct = preferredProduct || radar.preferredProduct || '';
  if (radar.classification === 'BOTH' && !chosenProduct) {
    warnings.push('Empresa clasificada como BOTH: elegí primero si presentar NatoH Radar o NatoH Systems (nunca enviar ambas propuestas juntas).');
  }

  // 5. Autorización de canal para envío individual
  const authorizedForDirectSend = Boolean(
    blockers.length === 0 &&
    radar.contactAuthorized === true &&
    radar.authorizedChannel &&
    (radar.classification !== 'BOTH' || Boolean(chosenProduct))
  );

  return {
    excluded: blockers.length > 0,
    canDraftForHumanReview: blockers.length === 0,
    authorizedForDirectSend,
    hasPreviousRadarContact: (radar.radarContactCount || 0) > 0,
    needsProductChoice: radar.classification === 'BOTH' && !chosenProduct,
    chosenProduct,
    blockers,
    warnings
  };
}

/**
 * Construye el borrador de mensaje de NatoH Radar usando la biblioteca independiente
 * y únicamente información verificable del registro.
 */
function buildRadarMessageDraft(lead = {}, options = {}) {
  const radar = lead.radar || {};
  const niche = RADAR_MESSAGE_LIBRARY[radar.niche]
    ? radar.niche
    : (RADAR_MESSAGE_LIBRARY[options.niche] ? options.niche : 'acero_inoxidable');

  const group = RADAR_MESSAGE_LIBRARY[niche];
  const variant = (options.variantId && group.variants.find(v => v.id === options.variantId)) || group.variants[0];
  const zone = resolveVerifiedZoneLabel(lead);
  const senderName = String(options.senderName || 'Martin').trim() || 'Martin';

  // Usar producto concreto SOLO si fue verificado por el clasificador
  let productFocus;
  if (Array.isArray(radar.productsSold) && radar.productsSold.length > 0) {
    productFocus = radar.productsSold.slice(0, 2).join(' y ');
  }

  const text = variant.build({
    senderName,
    zone,
    companyName: lead.name || 'tu empresa',
    ...(productFocus ? { productFocus } : {})
  });

  return {
    product: 'RADAR',
    niche: group.niche,
    nicheLabel: group.nicheLabel,
    variantId: variant.id,
    variantTitle: variant.title,
    zoneUsed: zone,
    text,
    personalizedWithAi: false,
    availableVariants: group.variants.map(v => ({
      id: v.id,
      title: v.title,
      goal: v.goal
    }))
  };
}

/**
 * Opcionalmente personaliza un borrador de Radar con IA usando ÚNICAMENTE datos verificables.
 * Nunca agrega precios de suscripción en el primer contacto ni inventa hechos.
 */
async function personalizeRadarDraftWithAI(lead = {}, baseDraft, options = {}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || apiKey === 'your-api-key') {
    return baseDraft;
  }

  const radar = lead.radar || {};
  const verifiedContext = {
    companyName: lead.name || '',
    rubro: radar.rubro || lead.category || '',
    productsSold: Array.isArray(radar.productsSold) ? radar.productsSold : [],
    niche: baseDraft.nicheLabel,
    zone: baseDraft.zoneUsed,
    senderName: options.senderName || 'Martin'
  };

  const prompt = `Reescribí ligeramente este borrador de primer contacto para NatoH Radar adaptándolo de forma natural al rubro verificable de la empresa.

BORRADOR BASE:
"${baseDraft.text}"

DATOS VERIFICABLES (ÚNICA FUENTE PERMITIDA):
${JSON.stringify(verifiedContext, null, 2)}

REGLAS ESTRICTAS:
1. Español rioplatense profesional y cercano (voseo suave: "¿cómo estás?", "¿te gustaría que te comparta...?").
2. NO inventes ningún dato, proyecto, cliente ni producto que no figure en los datos verificables.
3. NO intentes vender suscripción ni mencionar precios ni planes en este primer contacto; ofrecé únicamente compartir una muestra de proyectos identificados para evaluar si les sirve comercialmente.
4. NO incluyas links ni URLs.
5. Máximo 3-4 oraciones breves (menos de 420 caracteres).
6. Devolvé SOLO el texto del mensaje, sin comillas ni encabezados.`;

  try {
    const response = await axios.post(
      'https://api.openai.com/v1/chat/completions',
      {
        model: process.env.RADAR_AI_MODEL || 'gpt-4o-mini',
        temperature: 0.35,
        max_tokens: 220,
        messages: [
          { role: 'system', content: 'Sos un redactor comercial B2B consultivo, veraz y breve. Nunca inventás información.' },
          { role: 'user', content: prompt }
        ]
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        timeout: 12000
      }
    );

    const aiText = (response.data?.choices?.[0]?.message?.content || '').trim().replace(/^["«“]+|["»”]+$/g, '');
    if (!aiText || aiText.length < 40) return baseDraft;

    // Sanitización de seguridad: evitar URLs en primer contacto y evitar mención de precios/suscripción
    if (/https?:\/\/|www\.|\$\s*\d|usd\s*\d|suscripci[oó]n/i.test(aiText)) {
      return baseDraft;
    }

    return {
      ...baseDraft,
      text: aiText,
      personalizedWithAi: true
    };
  } catch (err) {
    console.warn('⚠️ [RadarMessageLibrary] Fallback a plantilla verificada:', err.message);
    return baseDraft;
  }
}

/**
 * Construye la vista previa completa para el operador humano:
 * - Si el lead es BOTH, entrega la opción de Radar y la opción existente de NatoH Systems
 *   por separado para que el operador elija cuál presentar primero.
 */
async function buildMessagePreviewForLead(lead = {}, options = {}) {
  const { variantId = '', useAiPersonalization = false, senderName = 'Martin', niche = '' } = options;
  const radar = lead.radar || {};
  const eligibility = checkRadarContactEligibility(lead);

  let radarDraft = buildRadarMessageDraft(lead, { variantId, senderName, niche });
  if (useAiPersonalization && !eligibility.excluded) {
    radarDraft = await personalizeRadarDraftWithAI(lead, radarDraft, { senderName });
  }

  let systemsOption = null;
  if (radar.classification === 'BOTH' || radar.classification === 'SYSTEMS') {
    systemsOption = {
      product: 'SYSTEMS',
      targetService: lead.dossier?.targetService || 'ia_natoh',
      targetServiceLabel: lead.dossier?.targetServiceLabel || 'NatoH Systems (Web / Agente IA / Sistema)',
      reason: radar.systemsFitReason || lead.dossier?.primaryPain || 'Flujo comercial independiente de NatoH Systems.',
      suggestedHook: lead.dossier?.consultativeHook || `Hola, ¿cómo estás? Vi a ${lead.name || 'tu empresa'} y quería consultarte cómo están gestionando hoy las consultas y presupuestos de clientes.`,
      note: 'Esta opción corresponde al flujo existente de NatoH Systems y NO se envía automáticamente junto con Radar.'
    };
  }

  return {
    classification: radar.classification || 'UNCLASSIFIED',
    preferredProduct: radar.preferredProduct || '',
    dualProductChoiceRequired: radar.classification === 'BOTH',
    radarDraft,
    systemsOption,
    eligibility
  };
}

module.exports = {
  RADAR_COMMERCIAL_STATUSES,
  RADAR_MESSAGE_LIBRARY,
  resolveVerifiedZoneLabel,
  getLibraryCatalog,
  checkRadarContactEligibility,
  buildRadarMessageDraft,
  personalizeRadarDraftWithAI,
  buildMessagePreviewForLead
};

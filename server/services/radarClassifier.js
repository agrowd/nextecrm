/**
 * 📡 NATOH RADAR — CLASIFICADOR COMERCIAL HÍBRIDO (REGLAS VERIFICABLES + IA)
 *
 * Módulo 100% independiente del pipeline de NatoH Systems.
 * Objetivo: Identificar qué vende concretamente cada empresa existente en la base
 * usando únicamente datos verificables (nombre, categoría, descripción, sitio web,
 * webAudit y ubicación) para clasificarla en:
 *   - RADAR: fabricante o proveedor B2B de acero inoxidable, equipamiento gastronómico,
 *     refrigeración comercial/industrial, cámaras frigoríficas, cocinas industriales
 *     o servicios industriales relacionados.
 *   - SYSTEMS: negocio orientado a consumidor/operación (ej. restaurantes, clínicas,
 *     comercios, panaderías, hoteles) potencial cliente de NatoH Systems — NO de Radar.
 *   - BOTH: proveedor B2B apto para Radar que ADEMÁS presenta brechas digitales claras
 *     para NatoH Systems (sin web propia, solo redes, sin automatización de consultas).
 *   - UNKNOWN: información insuficiente o ambigua → queda para revisión humana.
 *
 * REGLAS DE ORO:
 *  1. Nunca inventar información ni asumir productos no presentes en la evidencia.
 *  2. Nunca clasificar empresas desconocidas automáticamente como RADAR.
 *  3. Un comprador final (ej. restaurante, pizzería, supermercado, hotel) JAMÁS
 *     se clasifica como RADAR solo por pertenecer al rubro gastronomía/alimentos.
 */

const axios = require('axios');
const path = require('path');

try {
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
  require('dotenv').config({ path: path.join(__dirname, '../../.env') });
  require('dotenv').config({ path: path.join(__dirname, '../../bot/.env') });
} catch (_) {}

const RADAR_NICHES = {
  acero_inoxidable: {
    id: 'acero_inoxidable',
    label: 'Acero Inoxidable',
    shortLabel: 'Acero Inox'
  },
  refrigeracion: {
    id: 'refrigeracion',
    label: 'Refrigeración Comercial e Industrial',
    shortLabel: 'Refrigeración'
  },
  equipamiento_gastronomico: {
    id: 'equipamiento_gastronomico',
    label: 'Equipamiento Gastronómico y Cocinas Industriales',
    shortLabel: 'Equip. Gastronómico'
  },
  servicios_relacionados: {
    id: 'servicios_relacionados',
    label: 'Instalaciones Térmicas, Extracción y Montaje B2B',
    shortLabel: 'Servicios B2B'
  },
  otro: {
    id: 'otro',
    label: 'Otro / No Radar',
    shortLabel: 'Otro'
  }
};

function normalizeText(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function getConfidenceBand(confidence) {
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) return 'BAJA';
  if (confidence >= 75) return 'ALTA';
  if (confidence >= 45) return 'MEDIA';
  return 'BAJA';
}

/**
 * Extrae únicamente hechos verificables de los campos autorizados del registro.
 * No inventa ni completa con suposiciones.
 */
function extractVerifiedEvidence(lead = {}) {
  const sources = [];
  const facts = [];

  const name = String(lead.name || '').trim();
  const category = String(lead.category || '').trim();
  const description = String(lead.description || '').trim();
  const keyword = String(lead.keyword || '').trim();
  const website = String(lead.website || '').trim();
  const webTitle = String(lead.webAudit?.title || '').trim();
  const webInsights = Array.isArray(lead.webAudit?.insights) ? lead.webAudit.insights.filter(Boolean) : [];
  const location = String(lead.location || '').trim();
  const province = String(lead.province || '').trim();
  const address = String(lead.address || '').trim();

  if (name) {
    sources.push('name');
    facts.push(`Nombre registrado: "${name}"`);
  }
  if (category) {
    sources.push('category');
    facts.push(`Categoría verificada: "${category}"`);
  }
  if (description) {
    sources.push('description');
    facts.push(`Descripción empresarial: "${description.slice(0, 240)}"`);
  }
  if (website) {
    sources.push('website');
    facts.push(`Sitio web: ${website}`);
  }
  if (webTitle) {
    sources.push('webAudit.title');
    facts.push(`Título web verificado: "${webTitle.slice(0, 140)}"`);
  }
  if (location || province || address) {
    sources.push('location');
    const locLabel = [location, province].filter(Boolean).join(', ') || address;
    facts.push(`Ubicación: ${locLabel}`);
  }
  if (keyword && !category) {
    sources.push('keyword');
  }

  // Texto principal verificable (nombre + categoría + descripción + título web + dominio)
  // Nota: `keyword` se pondera aparte para evitar que una búsqueda genérica contamine la clasificación
  let domainTokens = '';
  if (website) {
    try {
      const host = new URL(website.startsWith('http') ? website : `https://${website}`).hostname;
      domainTokens = host.replace(/^www\./, '').replace(/\.(com|net|org|ar|com\.ar|gob\.ar|io|co)+$/g, '').replace(/[-_.]/g, ' ');
    } catch (_) {}
  }

  const primaryText = normalizeText([name, category, description, webTitle, domainTokens].filter(Boolean).join(' | '));
  const fullText = normalizeText([primaryText, keyword].filter(Boolean).join(' | '));

  return {
    name,
    category,
    description,
    keyword,
    website,
    webTitle,
    webInsights,
    location,
    province,
    address,
    sources: Array.from(new Set(sources)),
    facts,
    primaryText,
    fullText
  };
}

// Patrones de PROVEEDOR / FABRICANTE B2B apto para NatoH Radar
const RADAR_SUPPLIER_RULES = [
  {
    niche: 'acero_inoxidable',
    weight: 38,
    product: 'mesadas de acero inoxidable',
    regex: /\b(mesadas?\s+(de\s+)?acero(\s+inoxidable|\s+inox)?|bachas?\s+(de\s+)?acero(\s+inoxidable|\s+inox)?|fabricante\s+de\s+mesadas|fabrica\s+de\s+mesadas|mesadas\s+industriales|mesadas\s+gastronomicas)\b/
  },
  {
    niche: 'acero_inoxidable',
    weight: 36,
    product: 'fabricación en acero inoxidable',
    regex: /\b(acero\s+inoxidable|aceros?\s+inoxidables?|carpinteria\s+(en\s+)?acero\s+inoxidable|trabajos?\s+en\s+acero\s+inoxidable|amoblamientos?\s+(en\s+)?acero\s+inoxidable|mobiliario\s+(en\s+)?acero\s+inoxidable|tanques?\s+(de\s+)?acero\s+inoxidable|campanas?\s+(extractoras?\s+)?(de\s+)?acero\s+inoxidable|inox\b)/
  },
  {
    niche: 'acero_inoxidable',
    weight: 28,
    product: 'metalúrgica en inoxidable',
    regex: /\b(metalurgica.*inoxidable|inoxidable.*metalurgica|caldereria\s+inoxidable|plegado.*inoxidable)\b/
  },
  {
    niche: 'refrigeracion',
    weight: 40,
    product: 'cámaras frigoríficas',
    regex: /\b(camaras?\s+frigorificas?|camara\s+de\s+frio|paneles?\s+isotermicos?|paneles?\s+frigorificos?|puertas?\s+frigorificas?|tunel(es)?\s+de\s+congelado|centrales?\s+frigorificas?)\b/
  },
  {
    niche: 'refrigeracion',
    weight: 36,
    product: 'refrigeración comercial e industrial',
    regex: /\b(refrigeracion\s+(comercial|industrial)|frio\s+(comercial|industrial|alimentario)|equipos?\s+de\s+refrigeracion|equipos?\s+frigorificos?|equipamiento\s+frigorifico|heladeras?\s+comerciales?|exhibidoras?\s+refrigeradas?|vitrinas?\s+refrigeradas?|condensadoras?|evaporadores?|ingenieria\s+frigorifica)\b/
  },
  {
    niche: 'refrigeracion',
    weight: 24,
    product: 'equipos de refrigeración comercial',
    regex: /\b(proveedor(es)?\s+de\s+refrigeracion|venta\s+de\s+equipos\s+de\s+frio|instalacion\s+de\s+camaras|frio\s+comercial)\b/
  },
  {
    niche: 'equipamiento_gastronomico',
    weight: 40,
    product: 'equipamiento gastronómico',
    regex: /\b(equipamiento\s+gastronomico|equipos?\s+gastronomicos?|maquinaria\s+gastronomica|maquinas?\s+gastronomicas?|articulos?\s+gastronomicos?\s+industriales?|bazar\s+gastronomico\s+mayorista|proveedor(es)?\s+de\s+equipamiento\s+gastronomico)\b/
  },
  {
    niche: 'equipamiento_gastronomico',
    weight: 38,
    product: 'cocinas industriales',
    regex: /\b(cocinas?\s+industriales?|hornos?\s+(industriales?|convectores?|rotativos?|pizzeros?\s+industriales?|de\s+panaderia)|freidoras?\s+industriales?|amasadoras?\s+industriales?|sobadoras?|equipamiento\s+para\s+(restaurantes?|gastronomia|panaderias?|supermercados?|hoteles?)|mobiliario\s+gastronomico)\b/
  },
  {
    niche: 'servicios_relacionados',
    weight: 30,
    product: 'extracción y montaje para cocinas e industria',
    regex: /\b(extraccion\s+(de\s+cocinas?\s+industriales?|gastronomica|industrial)|campanas?\s+y\s+conductos?\s+industriales?|instalaciones?\s+termicas?\s+industriales?|montaje\s+(de\s+)?(plantas?\s+alimenticias?|frigorificos?|supermercados?)|climatizacion\s+industrial|ductos?\s+de\s+extraccion\s+gastronomica)\b/
  }
];

// Indicadores explícitos de rol PROVEEDOR / FABRICANTE B2B
const SUPPLIER_ROLE_REGEX = /\b(fabricante|fabrica\b|fabricacion|fabricamos|proveedor|proveemos|distribuidor(a)?\s+(mayorista|industrial|de\s+equipos|de\s+maquinaria)|importador(a)?\s+de\s+(equipos|maquinaria)|taller\s+(metalurgico|de\s+acero|de\s+inoxidable)|venta\s+(de\s+equipos|mayorista|a\s+comercios|a\s+empresas|a\s+restaurantes|a\s+supermercados)|instalador(es)?\s+de\s+camaras|equipamos\s+(tu|su|locales|restaurantes|supermercados|cocinas))\b/;

// Indicadores fuertes de COMPRADOR FINAL (clientes que Radar detecta, NO clientes de Radar)
const END_BUYER_REGEX = /\b(restauran[a-z]*|resto\b|resto\s*bar|parrill[a-z]*|pizzeri[a-z]*|hamburgueseri[a-z]*|bar\b|bares\b|cerveceri[a-z]*|cafeteri[a-z]*|cafe\b|bistro|bodegon|cantina|trattoria|sushi|rotiseri[a-z]*|empanadas|panaderi[a-z]*|confiteri[a-z]*|pasteleri[a-z]*|heladeri[a-z]*|supermercad[a-z]*|hipermercad[a-z]*|autoservicio|almacen\b|carniceri[a-z]*|verduleri[a-z]*|pescaderi[a-z]*|fiambreri[a-z]*|hotel[a-z]*|hostel\b|apart\s*hotel|cabanas\b|catering\b|salon\s+de\s+eventos|odontolog[a-z]*|dentist[a-z]*|dental\b|ortodoncia|implantolog[a-z]*|clinic[a-z]*|consultori[a-z]*|psicolog[a-z]*|psiquiatr[a-z]*|kinesiolog[a-z]*|kineseolog[a-z]*|fisioterap[a-z]*|centro\s+medico|policonsultori[a-z]*|medicina\s+estetica|estetic[a-z]*|depilac[a-z]*|depilasi[a-z]*|spa\b|peluqueri[a-z]*|barberi[a-z]*|veterinari[a-z]*|gimnasi[a-z]*|crossfit|pilates|cancha\s+de\s+futbol|predio\s+de\s+futbol|padel\b|inmobiliari[a-z]*|estudio\s+juridico|abogad[a-z]*|estudio\s+contable|contador[a-z]*|taller\s+mecanico|lubricentro|gomeria|concesionari[a-z]*|tienda\s+de\s+ropa|indumentari[a-z]*|showroom|muebleri[a-z]*|farmaci[a-z]*|asociacion\s+civil|club\s+social|escuela|instituto|academia|colegio)\b/;

// Categorías genéricas que por sí solas NO permiten inferir qué vende una empresa
const VAGUE_CATEGORY_REGEX = /^(empresa|negocio|comercio|local|servicios?|servicios\s+generales|tienda|oficina|corporativo|establecimiento|sociedad|s\.?r\.?l\.?|s\.?a\.?|general|otros?|sin\s+categoria)$/i;

/**
 * Evalúa si la empresa además tiene brechas verificables para NatoH Systems
 * (para distinguir RADAR puro vs BOTH).
 */
function evaluateSystemsFitSignals(lead = {}) {
  const reasons = [];
  const hasRealWeb = Boolean(lead.hasWebsite && lead.website && !lead.webAudit?.isSocialOnly);
  const extPlat = String(lead.externalPlatform || lead.webAudit?.externalPlatform || '').toLowerCase();

  if (!hasRealWeb) {
    if (extPlat === 'instagram' || extPlat === 'facebook') {
      reasons.push(`Sin sitio web propio (solo usa ${extPlat})`);
    } else if (!lead.website) {
      reasons.push('Sin sitio web registrado en la ficha');
    }
  } else if (lead.webAudit && lead.webAudit.auditedAt) {
    if (!lead.webAudit.hasWhatsAppWidget && !lead.webAudit.hasChatWidget) {
      reasons.push('Web sin canal automatizado de consultas/WhatsApp');
    }
    if (lead.webAudit.isMobileResponsive === false) {
      reasons.push('Sitio web no optimizado para móviles');
    }
  }

  if (lead.dossier && lead.dossier.primaryPain && lead.dossier.targetService) {
    reasons.push(`Dossier NatoH Systems existente (${lead.dossier.targetServiceLabel || lead.dossier.targetService})`);
  }

  return {
    hasSystemsOpportunity: reasons.length > 0,
    systemsFitReason: reasons.join(' · ')
  };
}

/**
 * Clasificación determinista por reglas estrictas basadas solo en evidencia verificable.
 */
function classifyByRules(lead = {}) {
  const ev = extractVerifiedEvidence(lead);
  const primary = ev.primaryText;

  // 1. Detectar coincidencias de proveedor B2B para NatoH Radar
  const nicheScores = {
    acero_inoxidable: 0,
    refrigeracion: 0,
    equipamiento_gastronomico: 0,
    servicios_relacionados: 0
  };
  const matchedProducts = new Set();
  const matchedSignals = [];

  for (const rule of RADAR_SUPPLIER_RULES) {
    if (rule.regex.test(primary)) {
      nicheScores[rule.niche] += rule.weight;
      matchedProducts.add(rule.product);
      matchedSignals.push(rule.product);
    }
  }

  // Determinar mejor nicho Radar
  const sortedNiches = Object.entries(nicheScores).sort((a, b) => b[1] - a[1]);
  const [topNicheId, topNicheScore] = sortedNiches[0];
  const totalRadarScore = Object.values(nicheScores).reduce((acc, v) => acc + v, 0);

  const hasExplicitSupplierRole = SUPPLIER_ROLE_REGEX.test(primary);
  // Para descartar compradores finales claros en leads históricos sin `category`, también se evalúa `keyword`
  // (NUNCA se usa `keyword` para promover una empresa a RADAR, evitando falsos positivos).
  const hasEndBuyerInPrimary = END_BUYER_REGEX.test(primary);
  const hasEndBuyerInKeyword = Boolean(!ev.category && ev.keyword && END_BUYER_REGEX.test(normalizeText(ev.keyword)));
  const hasEndBuyerMatch = hasEndBuyerInPrimary || (hasEndBuyerInKeyword && totalRadarScore === 0);

  // Protección especial: reparaciones domésticas (heladeras de casa, lavarropas) NO son Radar B2B
  const isDomesticRepairOnly =
    /\b(heladeras?\s+familiares?|heladeras?\s+domesticas?|lavarropas|microondas|electrodomesticos\s+del\s+hogar|service\s+hogar|reparacion\s+de\s+heladeras\s+familiares)\b/.test(primary) &&
    !/\b(comercial|industrial|camaras?\s+frigorificas?|supermercados?|restaurantes?)\b/.test(primary);

  // Protección especial: un restaurante/panadería/supermercado/frigorífico minorista que compra equipamiento
  // NO debe clasificarse como RADAR a menos que diga explícitamente que FABRICA/VENDE equipos B2B.
  const isPureEndBuyer =
    hasEndBuyerMatch &&
    (totalRadarScore === 0);

  // Caso especial: restaurante/gastronomía que menciona palabras como "cocina" o "horno" sin ser fabricante/proveedor
  const isBuyerWithAmbiguousEquipmentMention =
    hasEndBuyerMatch &&
    !hasExplicitSupplierRole &&
    !/\b(equipamiento\s+gastronomico|cocinas?\s+industriales?|camaras?\s+frigorificas?|mesadas?\s+(de\s+)?acero|acero\s+inoxidable|refrigeracion\s+(comercial|industrial)|maquinaria\s+gastronomica)\b/.test(primary);

  // A) PROVEEDOR B2B CLARO DE RADAR (o BOTH)
  if (!isDomesticRepairOnly && !isBuyerWithAmbiguousEquipmentMention && totalRadarScore >= 30) {
    // Si tiene rol de comprador final Y TAMBIÉN señales de proveedor sin rol explícito de fabricante,
    // bajar confianza y pedir revisión o IA para no mezclar públicos.
    if (hasEndBuyerMatch && !hasExplicitSupplierRole) {
      return {
        decided: false,
        ambiguous: true,
        classification: 'UNKNOWN',
        niche: topNicheId,
        nicheLabel: RADAR_NICHES[topNicheId].label,
        rubro: ev.category || RADAR_NICHES[topNicheId].label,
        productsSold: Array.from(matchedProducts),
        businessRole: 'UNKNOWN',
        confidence: 42,
        confidenceBand: 'BAJA',
        reason: `Aparecen términos compatibles con ${RADAR_NICHES[topNicheId].label} junto con términos de comercio/comprador final; requiere validación para confirmar si fabrica/vende B2B.`,
        systemsFitReason: '',
        evidenceSources: ev.sources,
        evidenceFacts: ev.facts,
        method: 'rules',
        needsHumanReview: true
      };
    }

    const baseConf = Math.min(96, 58 + Math.min(28, Math.round(totalRadarScore * 0.45)) + (hasExplicitSupplierRole ? 10 : 0) + (ev.description || ev.webTitle ? 5 : 0));
    const sysFit = evaluateSystemsFitSignals(lead);
    const isBoth = sysFit.hasSystemsOpportunity && Boolean(lead.phone || lead.website || lead.dossier?.targetService);

    const nicheMeta = RADAR_NICHES[topNicheId];
    const productsList = Array.from(matchedProducts);
    const reason = isBoth
      ? `Proveedor B2B verificado en ${nicheMeta.label} (${productsList.join(', ')}): puede aprovechar alertas tempranas de obras, aperturas y ampliaciones en NatoH Radar. Además presenta oportunidad para NatoH Systems (${sysFit.systemsFitReason}).`
      : `Proveedor/fabricante B2B verificado en ${nicheMeta.label} (${productsList.join(', ')}): cliente ideal para NatoH Radar porque sus potenciales compradores son aperturas, ampliaciones y obras de supermercados, gastronomía y plantas.`;

    return {
      decided: true,
      ambiguous: false,
      classification: isBoth ? 'BOTH' : 'RADAR',
      niche: topNicheId,
      nicheLabel: nicheMeta.label,
      rubro: ev.category || nicheMeta.label,
      productsSold: productsList,
      businessRole: isBoth ? 'DUAL' : 'B2B_SUPPLIER',
      confidence: baseConf,
      confidenceBand: getConfidenceBand(baseConf),
      reason,
      systemsFitReason: isBoth ? sysFit.systemsFitReason : '',
      evidenceSources: ev.sources,
      evidenceFacts: ev.facts,
      method: 'rules',
      needsHumanReview: false
    };
  }

  // B) COMPRADOR FINAL CLARO (restaurante, hotel, clínica, comercio, servicio doméstico, etc.) → SYSTEMS (NO RADAR)
  if (isPureEndBuyer || isBuyerWithAmbiguousEquipmentMention || isDomesticRepairOnly) {
    const buyerTextForFood = hasEndBuyerInPrimary ? primary : normalizeText(`${primary} ${ev.keyword}`);
    const detectedBuyerActivity = ev.category || (hasEndBuyerInKeyword ? ev.keyword : '') || (isDomesticRepairOnly ? 'Servicio técnico doméstico' : 'Comercio / Servicio al consumidor final');
    const isFoodBuyer = /\b(restaurante|resto|parrilla|pizzeria|bar|cerveceria|cafeteria|panaderia|confiteria|pasteleria|heladeria|rotiseria|supermercado|carniceria|hotel|catering|gastronom)\b/.test(buyerTextForFood);
    const reason = isFoodBuyer
      ? `Actividad detectada como comprador final (${detectedBuyerActivity}): este perfil es el tipo de negocio que NatoH Radar detecta como potencial comprador, NO un proveedor que contrataría Radar. Encaja únicamente con NatoH Systems.`
      : isDomesticRepairOnly
        ? `Servicio orientado a reparación doméstica (${detectedBuyerActivity}), no a provisión B2B industrial/comercial para Radar. Encaja en NatoH Systems.`
        : `Negocio orientado a clientes/pacientes/consumidores finales (${detectedBuyerActivity}), fuera de los nichos de proveedores B2B de NatoH Radar. Corresponde al flujo de NatoH Systems.`;

    const conf = ev.category || ev.description ? 88 : 78;
    return {
      decided: true,
      ambiguous: false,
      classification: 'SYSTEMS',
      niche: 'otro',
      nicheLabel: RADAR_NICHES.otro.label,
      rubro: detectedBuyerActivity,
      productsSold: ev.category ? [ev.category] : [],
      businessRole: 'END_BUYER',
      confidence: conf,
      confidenceBand: getConfidenceBand(conf),
      reason,
      systemsFitReason: evaluateSystemsFitSignals(lead).systemsFitReason || 'Apto para flujo comercial de NatoH Systems (Web, Turnero, Carta QR o Agente IA).',
      evidenceSources: ev.sources,
      evidenceFacts: ev.facts,
      method: 'rules',
      needsHumanReview: false
    };
  }

  // C) Otros rubros B2B o industriales que NO están en los nichos actuales de Radar pero tienen datos claros
  const nonRadarB2bClear = /\b(corralon|ferreteria|pintureria|maderera|vidrieria|electricidad\s+automotor|imprenta|grafica|logistica|transporte\s+de\s+cargas|fletes|constructora|arquitectura|distribuidora\s+de\s+bebidas|distribuidora\s+mayorista\s+de\s+alimentos|agencia\s+de\s+marketing|software)\b/.test(primary);
  if (nonRadarB2bClear) {
    return {
      decided: true,
      ambiguous: false,
      classification: 'SYSTEMS',
      niche: 'otro',
      nicheLabel: RADAR_NICHES.otro.label,
      rubro: ev.category || 'Empresa comercial / PyME',
      productsSold: ev.category ? [ev.category] : [],
      businessRole: 'END_BUYER',
      confidence: 76,
      confidenceBand: 'ALTA',
      reason: `Actividad identificada (${ev.category || ev.name}) fuera de los nichos activos de NatoH Radar (acero inoxidable, equipamiento gastronómico y refrigeración). Mantener en NatoH Systems.`,
      systemsFitReason: evaluateSystemsFitSignals(lead).systemsFitReason || 'Potencial cliente de software/web/automatización NatoH Systems.',
      evidenceSources: ev.sources,
      evidenceFacts: ev.facts,
      method: 'rules',
      needsHumanReview: false
    };
  }

  // D) INFORMACIÓN INSUFICIENTE → UNKNOWN (NO adivinar ni marcar como RADAR)
  const hasMeaningfulCategory = Boolean(ev.category && !VAGUE_CATEGORY_REGEX.test(ev.category));
  const hasMeaningfulContext = Boolean(ev.description && ev.description.length >= 20) || Boolean(ev.webTitle && ev.webTitle.length >= 12);
  const insufficientInfo = !hasMeaningfulCategory && !hasMeaningfulContext;

  if (insufficientInfo) {
    return {
      decided: true,
      ambiguous: false,
      classification: 'UNKNOWN',
      niche: '',
      nicheLabel: '',
      rubro: ev.category || 'Sin especificar',
      productsSold: [],
      businessRole: 'UNKNOWN',
      confidence: 25,
      confidenceBand: 'BAJA',
      reason: 'Información insuficiente en nombre, categoría, descripción y sitio web para determinar qué vende la empresa. Queda en revisión humana sin asignar a Radar.',
      systemsFitReason: '',
      evidenceSources: ev.sources,
      evidenceFacts: ev.facts,
      method: 'rules',
      needsHumanReview: true
    };
  }

  // E) Hay contexto empresarial (categoría o descripción/web) pero las reglas deterministas no alcanzaron → candidato a IA
  return {
    decided: false,
    ambiguous: true,
    classification: 'UNKNOWN',
    niche: '',
    nicheLabel: '',
    rubro: ev.category || 'Por confirmar',
    productsSold: [],
    businessRole: 'UNKNOWN',
    confidence: 38,
    confidenceBand: 'BAJA',
    reason: 'Las reglas deterministas no fueron concluyentes con la evidencia disponible; requiere análisis con IA o revisión humana.',
    systemsFitReason: '',
    evidenceSources: ev.sources,
    evidenceFacts: ev.facts,
    method: 'rules',
    needsHumanReview: true
  };
}

/**
 * Refinamiento con IA (OpenAI gpt-4o-mini) SOLO cuando las reglas son insuficientes o se solicita explícitamente.
 * Nunca inventa datos y aplica guardas post-IA para impedir falsos positivos de RADAR.
 */
async function classifyWithAI(lead = {}, ruleResult = null) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || apiKey === 'your-api-key') {
    return null;
  }

  const ev = extractVerifiedEvidence(lead);
  const payload = {
    name: ev.name || null,
    category: ev.category || null,
    description: ev.description || null,
    website: ev.website || null,
    websiteTitle: ev.webTitle || null,
    location: [ev.location, ev.province].filter(Boolean).join(', ') || ev.address || null
  };

  const systemPrompt = `Sos un analista comercial B2B estricto para NatoH Systems y NatoH Radar (https://radar.nexteweb.com/).
Tu tarea es identificar QUÉ VENDE concretamente la empresa usando ÚNICAMENTE la información verificable recibida en el JSON.

REGLAS CRÍTICAS (PROHIBIDO VIOLAR):
1. NO inventes productos, clientes ni servicios que no surjan de los datos entregados.
2. Si la información es insuficiente o ambigua para saber qué vende la empresa, devolvé SIEMPRE classification="UNKNOWN" y needsHumanReview=true. JAMÁS clasifiques una empresa desconocida como "RADAR".
3. Diferenciá estrictamente PROVEEDOR B2B vs COMPRADOR FINAL:
   - "RADAR": fabricante, taller o proveedor B2B que VENDE acero inoxidable (mesadas, bachas, campanas, mobiliario inox), equipamiento gastronómico (cocinas industriales, hornos, maquinaria gastronómica), refrigeración comercial/industrial (cámaras frigoríficas, frío alimentario, exhibidoras) o servicios industriales relacionados (extracción, montaje frigorífico/térmico).
   - "SYSTEMS": negocios que atienden al público o son COMPRADORES de ese equipamiento (restaurantes, bares, panaderías, supermercados, hoteles, clínicas, odontólogos, comercios minoristas, servicios profesionales) o empresas B2B de otros rubros sin relación con Radar. Un restaurante JAMÁS es RADAR.
   - "BOTH": proveedor B2B confirmado para RADAR que ADEMÁS tiene brechas digitales verificables para NatoH Systems (sin web propia, solo redes sociales o sin automatización de atención).
   - "UNKNOWN": datos insuficientes para saber con certeza qué vende.

Devolvé ÚNICAMENTE un JSON válido con esta estructura exacta:
{
  "classification": "RADAR" | "SYSTEMS" | "BOTH" | "UNKNOWN",
  "niche": "acero_inoxidable" | "refrigeracion" | "equipamiento_gastronomico" | "servicios_relacionados" | "otro" | "",
  "rubro": "string breve y factual",
  "productsSold": ["lista corta solo con productos/servicios verificables"],
  "businessRole": "B2B_SUPPLIER" | "END_BUYER" | "DUAL" | "UNKNOWN",
  "confidence": 0-100,
  "reason": "explicación breve basada solo en evidencia verificable",
  "systemsFitReason": "breve motivo si aplica SYSTEMS o BOTH, sino string vacío",
  "needsHumanReview": true | false
}`;

  try {
    const response = await axios.post(
      'https://api.openai.com/v1/chat/completions',
      {
        model: process.env.RADAR_AI_MODEL || 'gpt-4o-mini',
        temperature: 0.1,
        max_tokens: 450,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Datos verificables de la empresa:\n${JSON.stringify(payload, null, 2)}` }
        ]
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    );

    const rawContent = response.data?.choices?.[0]?.message?.content;
    if (!rawContent) return null;
    const parsed = JSON.parse(rawContent);

    const validClasses = new Set(['RADAR', 'SYSTEMS', 'BOTH', 'UNKNOWN']);
    const validNiches = new Set(['', 'acero_inoxidable', 'refrigeracion', 'equipamiento_gastronomico', 'servicios_relacionados', 'otro']);
    const validRoles = new Set(['', 'B2B_SUPPLIER', 'END_BUYER', 'DUAL', 'UNKNOWN']);

    let classification = validClasses.has(parsed.classification) ? parsed.classification : 'UNKNOWN';
    let niche = validNiches.has(parsed.niche) ? parsed.niche : '';
    let businessRole = validRoles.has(parsed.businessRole) ? parsed.businessRole : 'UNKNOWN';
    let confidence = Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 40)));
    let needsHumanReview = Boolean(parsed.needsHumanReview);

    // Guardas deterministas post-IA contra falsos positivos:
    // 1. Nunca clasificar como RADAR/BOTH si la confianza es baja (<55) o si es un comprador final claro sin rol proveedor
    const hasEndBuyer = END_BUYER_REGEX.test(ev.primaryText);
    const hasSupplier = SUPPLIER_ROLE_REGEX.test(ev.primaryText);
    if ((classification === 'RADAR' || classification === 'BOTH') && hasEndBuyer && !hasSupplier && (!niche || niche === 'otro')) {
      classification = 'SYSTEMS';
      businessRole = 'END_BUYER';
      niche = 'otro';
    }
    if ((classification === 'RADAR' || classification === 'BOTH') && confidence < 55) {
      classification = 'UNKNOWN';
      businessRole = 'UNKNOWN';
      needsHumanReview = true;
    }
    if (classification === 'UNKNOWN') {
      needsHumanReview = true;
    }

    const nicheLabel = niche && RADAR_NICHES[niche] ? RADAR_NICHES[niche].label : '';

    return {
      classification,
      niche,
      nicheLabel,
      rubro: String(parsed.rubro || ruleResult?.rubro || ev.category || '').trim(),
      productsSold: Array.isArray(parsed.productsSold)
        ? parsed.productsSold.map(s => String(s || '').trim()).filter(Boolean).slice(0, 8)
        : [],
      businessRole,
      confidence,
      confidenceBand: getConfidenceBand(confidence),
      reason: String(parsed.reason || '').trim(),
      systemsFitReason: String(parsed.systemsFitReason || '').trim(),
      evidenceSources: ev.sources,
      evidenceFacts: ev.facts,
      method: 'rules+ai',
      needsHumanReview
    };
  } catch (err) {
    console.warn('⚠️ [RadarClassifier] Error en clasificación IA, conservando resultado de reglas:', err.message);
    return null;
  }
}

/**
 * Punto de entrada principal: clasifica un lead con reglas verificables primero
 * y consulta IA únicamente cuando las reglas sean insuficientes (o `forceAi: true`).
 */
async function classifyLeadForRadar(lead = {}, options = {}) {
  const { useAi = true, forceAi = false } = options;
  const ruleResult = classifyByRules(lead);

  // Si hay evidencia claramente insuficiente (sin categoría ni descripción/web), NO llamar a IA para inventar
  const hasMinimalContextForAi =
    ruleResult.evidenceSources.includes('category') ||
    ruleResult.evidenceSources.includes('description') ||
    ruleResult.evidenceSources.includes('webAudit.title') ||
    ruleResult.evidenceSources.includes('website');

  const shouldCallAi = Boolean(
    useAi &&
    hasMinimalContextForAi &&
    (forceAi || !ruleResult.decided || ruleResult.ambiguous)
  );

  let finalResult = ruleResult;
  if (shouldCallAi) {
    const aiResult = await classifyWithAI(lead, ruleResult);
    if (aiResult) {
      finalResult = aiResult;
    }
  }

  return {
    analyzedAt: new Date(),
    classification: finalResult.classification,
    niche: finalResult.niche || '',
    nicheLabel: finalResult.nicheLabel || (finalResult.niche && RADAR_NICHES[finalResult.niche]?.label) || '',
    rubro: finalResult.rubro || '',
    productsSold: Array.isArray(finalResult.productsSold) ? finalResult.productsSold : [],
    businessRole: finalResult.businessRole || 'UNKNOWN',
    confidence: typeof finalResult.confidence === 'number' ? finalResult.confidence : 0,
    confidenceBand: finalResult.confidenceBand || getConfidenceBand(finalResult.confidence),
    reason: finalResult.reason || '',
    systemsFitReason: finalResult.systemsFitReason || '',
    evidenceSources: Array.isArray(finalResult.evidenceSources) ? finalResult.evidenceSources : [],
    evidenceFacts: Array.isArray(finalResult.evidenceFacts) ? finalResult.evidenceFacts : [],
    method: finalResult.method || 'rules',
    needsHumanReview: Boolean(finalResult.needsHumanReview)
  };
}

module.exports = {
  RADAR_NICHES,
  normalizeText,
  getConfidenceBand,
  extractVerifiedEvidence,
  classifyByRules,
  classifyWithAI,
  classifyLeadForRadar
};

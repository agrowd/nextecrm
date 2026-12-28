/**
 * 🧪 SUITE DE VALIDACIÓN — MÓDULO COMERCIAL INDEPENDIENTE NATOH RADAR
 *
 * Verifica sin tocar bases reales ni activar envíos reales:
 *  1. Clasificación de empresas ficticias y casos representativos (RADAR, SYSTEMS, BOTH, UNKNOWN).
 *  2. Protección contra falsos positivos (restaurantes/compradores y servicio doméstico NO son RADAR;
 *     empresas sin información suficiente quedan en UNKNOWN para revisión humana).
 *  3. Biblioteca independiente de mensajes (variantes por nicho, estilo Martin enfocado en muestra,
 *     sin precios/suscripción en primer contacto, sin URLs en frío).
 *  4. Reglas de cumplimiento, exclusiones (opt-out / tags), prevención de duplicados, elección
 *     obligatoria en empresas BOTH y aislamiento total del estado de NatoH Systems.
 *  5. Integración de rutas Express `/api/radar/*` en memoria (mock Lead model, cero envíos reales).
 */

const assert = require('assert');
const http = require('http');
const express = require('express');
const {
  classifyLeadForRadar
} = require('../services/radarClassifier');
const {
  buildMessagePreviewForLead,
  checkRadarContactEligibility,
  getLibraryCatalog
} = require('../services/radarMessageLibrary');
const { createRadarRouter } = require('../routes/radarRoutes');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     → ${err.message}`);
  }
}

// =========================================================================
// CASOS FICTICIOS REPRESENTATIVOS (SIN DATOS PERSONALES REALES)
// =========================================================================
const FICTIONAL_COMPANIES = {
  fabricanteMesadas: {
    _id: '507f1f77bcf86cd799439011',
    name: 'InoxSur Fabricación de Mesadas y Campanas',
    category: 'Fabricante de equipamiento en acero inoxidable',
    description: 'Fabricamos mesadas de acero inoxidable a medida, bachas industriales y campanas extractoras para restaurantes y plantas alimenticias.',
    website: 'https://inoxsur-demo.com.ar',
    hasWebsite: true,
    webAudit: {
      auditedAt: new Date(),
      hasWebsite: true,
      isSocialOnly: false,
      hasWhatsAppWidget: true,
      isMobileResponsive: true,
      title: 'InoxSur — Mesadas de Acero Inoxidable Industriales'
    },
    location: 'Avellaneda',
    province: 'Buenos Aires',
    phone: '5491100001001',
    status: 'pending'
  },

  restauranteComprador: {
    _id: '507f1f77bcf86cd799439012',
    name: 'La Esquina del Fuego Parrilla y Restaurante',
    category: 'Restaurante',
    description: 'Cocina de autor, parrilla a las brasas, horno de barro y gastronomía artesanal. Renovamos nuestra cocina y salón.',
    website: 'https://laesquinadelfuego-demo.com.ar',
    hasWebsite: true,
    location: 'Palermo',
    province: 'CABA',
    phone: '5491100001002',
    status: 'pending'
  },

  proveedorCamaras: {
    _id: '507f1f77bcf86cd799439013',
    name: 'FríoPampa Cámaras Frigoríficas y Paneles',
    category: 'Proveedor de equipos de refrigeración industrial',
    description: 'Venta e instalación de cámaras frigoríficas modulares, paneles isotérmicos y centrales de frío comercial e industrial para supermercados y frigoríficos.',
    website: 'https://friopampa-demo.com.ar',
    hasWebsite: true,
    webAudit: {
      auditedAt: new Date(),
      hasWebsite: true,
      isSocialOnly: false,
      hasWhatsAppWidget: true,
      isMobileResponsive: true,
      title: 'FríoPampa — Cámaras Frigoríficas y Frío Industrial'
    },
    location: 'La Plata',
    province: 'Buenos Aires',
    phone: '5491100001003',
    status: 'pending'
  },

  equipamientoGastroBoth: {
    _id: '507f1f77bcf86cd799439014',
    name: 'GastroEquip Fábrica de Cocinas Industriales',
    category: 'Proveedor de equipamiento gastronómico',
    description: 'Fabricamos cocinas industriales, hornos convectores y freidoras industriales para hoteles, panaderías y locales gastronómicos.',
    website: 'https://instagram.com/gastroequip_demo',
    hasWebsite: false,
    externalPlatform: 'instagram',
    location: 'Córdoba Capital',
    province: 'Córdoba',
    phone: '5493510001004',
    status: 'pending',
    dossier: {
      targetService: 'web_express',
      targetServiceLabel: 'Web SEO + Agente IA',
      primaryPain: 'Sin sitio web propio (solo usa Instagram)',
      consultativeHook: 'Hola, vi que hoy muestran sus cocinas industriales solo en Instagram.'
    }
  },

  serviceHeladerasDomestico: {
    _id: '507f1f77bcf86cd799439015',
    name: 'Service Rápido Heladeras Familiares y Lavarropas',
    category: 'Servicio de reparación de electrodomésticos',
    description: 'Reparación a domicilio de heladeras domésticas, lavarropas y microondas del hogar.',
    website: '',
    hasWebsite: false,
    location: 'Morón',
    province: 'Buenos Aires',
    phone: '5491100001005',
    status: 'pending'
  },

  sinInfoSuficiente: {
    _id: '507f1f77bcf86cd799439016',
    name: 'Establecimiento San Jorge SRL',
    category: 'Empresa',
    description: '',
    website: '',
    hasWebsite: false,
    location: 'Quilmes',
    province: 'Buenos Aires',
    phone: '5491100001006',
    status: 'pending'
  },

  excluidoPorTag: {
    _id: '507f1f77bcf86cd799439017',
    name: 'AceroBaires Mesadas Inoxidables',
    category: 'Fabricante de mesadas de acero inoxidable',
    description: 'Fabricamos mesadas y campanas en acero inoxidable.',
    website: 'https://acerobaires-demo.com.ar',
    hasWebsite: true,
    webAudit: { auditedAt: new Date(), hasWebsite: true, hasWhatsAppWidget: true, isMobileResponsive: true },
    location: 'San Martín',
    province: 'Buenos Aires',
    phone: '5491100001007',
    tags: ['no_responder'],
    status: 'paused'
  }
};

// Mock ligero en memoria de Mongoose Lead Model para validar rutas /api/radar/* sin tocar BD real
function createInMemoryLeadModel(seedDocs) {
  const store = new Map();
  for (const d of seedDocs) {
    store.set(d._id, JSON.parse(JSON.stringify(d)));
  }

  function applyUpdate(doc, update) {
    const next = JSON.parse(JSON.stringify(doc));
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        const parts = k.split('.');
        let cur = next;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = v;
      }
    }
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        const parts = k.split('.');
        let cur = next;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = (cur[parts[parts.length - 1]] || 0) + v;
      }
    }
    if (update.$push) {
      for (const [k, v] of Object.entries(update.$push)) {
        const parts = k.split('.');
        let cur = next;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        if (!Array.isArray(cur[parts[parts.length - 1]])) cur[parts[parts.length - 1]] = [];
        cur[parts[parts.length - 1]].push(v);
      }
    }
    store.set(next._id, next);
    return next;
  }

  function wrapDoc(raw) {
    if (!raw) return null;
    const obj = JSON.parse(JSON.stringify(raw));
    obj.toObject = () => JSON.parse(JSON.stringify(raw));
    return obj;
  }

  return {
    _store: store,
    findById(id) {
      const raw = store.get(String(id)) || null;
      const promise = Promise.resolve(wrapDoc(raw));
      promise.lean = () => Promise.resolve(raw ? JSON.parse(JSON.stringify(raw)) : null);
      return promise;
    },
    findByIdAndUpdate(id, update) {
      const existing = store.get(String(id));
      const updated = existing ? applyUpdate(existing, update) : null;
      const promise = Promise.resolve(wrapDoc(updated));
      promise.lean = () => Promise.resolve(updated ? JSON.parse(JSON.stringify(updated)) : null);
      return promise;
    },
    countDocuments() {
      return Promise.resolve(store.size);
    }
  };
}

function httpJson(port, method, path, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(data) });
        } catch (e) {
          reject(new Error(`Invalid JSON (${res.statusCode}): ${data}`));
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

(async () => {
  console.log('\n🧪 === VALIDACIÓN MÓDULO NATOH RADAR ===\n');

  // --- BLOQUE 1: CLASIFICACIÓN DE EMPRESAS FICTICIAS ---
  console.log('1. Clasificación de casos representativos (useAi: false para validación determinista reproducible):');

  const resMesadas = await classifyLeadForRadar(FICTIONAL_COMPANIES.fabricanteMesadas, { useAi: false });
  await test('Fabricante de mesadas de acero inoxidable → clasifica como RADAR (acero_inoxidable)', async () => {
    assert.strictEqual(resMesadas.classification, 'RADAR', `Esperado RADAR, recibido ${resMesadas.classification}`);
    assert.strictEqual(resMesadas.niche, 'acero_inoxidable');
    assert.strictEqual(resMesadas.businessRole, 'B2B_SUPPLIER');
    assert.ok(resMesadas.confidence >= 75, `Confianza esperada >=75, recibida ${resMesadas.confidence}`);
    assert.ok(resMesadas.productsSold.some(p => /mesada|acero/i.test(p)), 'Debe identificar mesadas/acero en productsSold');
    assert.ok(resMesadas.evidenceSources.includes('name') && resMesadas.evidenceSources.includes('category'));
  });

  const resResto = await classifyLeadForRadar(FICTIONAL_COMPANIES.restauranteComprador, { useAi: false });
  await test('Restaurante que compra equipamiento → NO clasifica como RADAR (clasifica SYSTEMS / END_BUYER)', async () => {
    assert.strictEqual(resResto.classification, 'SYSTEMS', `Esperado SYSTEMS, recibido ${resResto.classification}`);
    assert.notStrictEqual(resResto.classification, 'RADAR');
    assert.notStrictEqual(resResto.classification, 'BOTH');
    assert.strictEqual(resResto.businessRole, 'END_BUYER');
    assert.ok(/comprador final/i.test(resResto.reason), 'El motivo debe explicar que es comprador final');
  });

  const resCamaras = await classifyLeadForRadar(FICTIONAL_COMPANIES.proveedorCamaras, { useAi: false });
  await test('Proveedor de cámaras frigoríficas → clasifica como RADAR (refrigeracion)', async () => {
    assert.strictEqual(resCamaras.classification, 'RADAR', `Esperado RADAR, recibido ${resCamaras.classification}`);
    assert.strictEqual(resCamaras.niche, 'refrigeracion');
    assert.strictEqual(resCamaras.businessRole, 'B2B_SUPPLIER');
    assert.ok(resCamaras.confidence >= 75);
    assert.ok(resCamaras.productsSold.some(p => /cámaras frigoríficas|refrigeración/i.test(p)));
  });

  const resBoth = await classifyLeadForRadar(FICTIONAL_COMPANIES.equipamientoGastroBoth, { useAi: false });
  await test('Fabricante de cocinas industriales sin web propia (solo Instagram) → clasifica como BOTH', async () => {
    assert.strictEqual(resBoth.classification, 'BOTH', `Esperado BOTH, recibido ${resBoth.classification}`);
    assert.strictEqual(resBoth.niche, 'equipamiento_gastronomico');
    assert.strictEqual(resBoth.businessRole, 'DUAL');
    assert.ok(resBoth.systemsFitReason.length > 0, 'Debe informar también por qué aplica NatoH Systems');
  });

  const resDomestico = await classifyLeadForRadar(FICTIONAL_COMPANIES.serviceHeladerasDomestico, { useAi: false });
  await test('Service de heladeras domésticas/lavarropas → NO clasifica como RADAR (clasifica SYSTEMS)', async () => {
    assert.strictEqual(resDomestico.classification, 'SYSTEMS');
    assert.notStrictEqual(resDomestico.classification, 'RADAR');
  });

  const resUnknown = await classifyLeadForRadar(FICTIONAL_COMPANIES.sinInfoSuficiente, { useAi: false });
  await test('Negocio sin información suficiente → queda como UNKNOWN para revisión humana (nunca RADAR)', async () => {
    assert.strictEqual(resUnknown.classification, 'UNKNOWN', `Esperado UNKNOWN, recibido ${resUnknown.classification}`);
    assert.strictEqual(resUnknown.needsHumanReview, true);
    assert.strictEqual(resUnknown.productsSold.length, 0, 'No debe inventar productos');
    assert.ok(resUnknown.confidence < 45);
  });

  const resHistKeyword = await classifyLeadForRadar({
    name: 'Dra. Gómez Consultorio',
    category: '',
    keyword: 'odontologia',
    location: 'Palermo',
    province: 'CABA'
  }, { useAi: false });
  await test('Lead histórico sin category pero con keyword "odontologia" → SYSTEMS sin contaminar UNKNOWN/RADAR', async () => {
    assert.strictEqual(resHistKeyword.classification, 'SYSTEMS');
    assert.strictEqual(resHistKeyword.businessRole, 'END_BUYER');
  });

  // --- BLOQUE 2: BIBLIOTECA DE MENSAJES Y REGLAS COMERCIALES ---
  console.log('\n2. Biblioteca independiente de mensajes y política de primer contacto:');

  await test('Biblioteca contiene variantes independientes para acero inoxidable, refrigeración y equipamiento gastronómico', async () => {
    const catalog = getLibraryCatalog();
    const niches = catalog.map(c => c.niche);
    assert.ok(niches.includes('acero_inoxidable'));
    assert.ok(niches.includes('refrigeracion'));
    assert.ok(niches.includes('equipamiento_gastronomico'));
    for (const grp of catalog) {
      assert.ok(grp.variants.length >= 2, `Nicho ${grp.niche} debe tener múltiples variantes`);
      const firstSample = grp.variants[0].sample;
      assert.ok(/Martin/i.test(firstSample) && /muestra/i.test(firstSample), 'Primer contacto debe seguir estilo Martin ofreciendo muestra');
      assert.ok(!/USD|\$\s*\d|suscripci[oó]n/i.test(firstSample), 'Primer contacto NO debe vender suscripción ni precio');
      assert.ok(!/https?:\/\/|www\./i.test(firstSample), 'Primer contacto NO debe incluir URLs en frío');
    }
  });

  await test('Vista previa BOTH expone ambas opciones separadas y exige elegir producto primero', async () => {
    const bothLead = { ...FICTIONAL_COMPANIES.equipamientoGastroBoth, radar: resBoth };
    const preview = await buildMessagePreviewForLead(bothLead, { useAiPersonalization: false });
    assert.strictEqual(preview.dualProductChoiceRequired, true);
    assert.ok(preview.radarDraft && preview.radarDraft.text.includes('muestra'));
    assert.ok(preview.systemsOption && preview.systemsOption.product === 'SYSTEMS');
    assert.strictEqual(preview.eligibility.needsProductChoice, true);
  });

  await test('Contacto con etiqueta no_responder queda bloqueado automáticamente en NatoH Radar', async () => {
    const resExcl = await classifyLeadForRadar(FICTIONAL_COMPANIES.excluidoPorTag, { useAi: false });
    const elig = checkRadarContactEligibility({ ...FICTIONAL_COMPANIES.excluidoPorTag, radar: resExcl });
    assert.strictEqual(elig.excluded, true);
    assert.strictEqual(elig.authorizedForDirectSend, false);
    assert.ok(elig.blockers.some(b => /no_responder/i.test(b)));
  });

  // --- BLOQUE 3: INTEGRACIÓN DE ROUTER EXPRESS (/api/radar/*) EN MEMORIA ---
  console.log('\n3. Rutas Express /api/radar/* (en memoria, sin DB real y sin envíos reales):');

  const mockLeadModel = createInMemoryLeadModel(Object.values(FICTIONAL_COMPANIES));
  let emittedCommands = 0;
  const mockIo = { to: () => ({ emit: () => { emittedCommands++; } }) };
  const app = express();
  app.use(express.json());
  app.use('/api/radar', createRadarRouter({
    Lead: mockLeadModel,
    getIo: () => mockIo,
    getConnectedBots: () => new Map()
  }));

  const server = await new Promise(resolve => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const port = server.address().port;

  try {
    await test('POST /api/radar/classify/:id clasifica sin alterar Lead.status de NatoH Systems ni duplicar registros', async () => {
      const beforeCount = mockLeadModel._store.size;
      const r = await httpJson(port, 'POST', `/api/radar/classify/${FICTIONAL_COMPANIES.fabricanteMesadas._id}`, { useAi: false });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.classification.classification, 'RADAR');
      assert.strictEqual(mockLeadModel._store.size, beforeCount, 'No debe duplicar empresas');
      assert.strictEqual(r.json.lead.status, 'pending', 'Lead.status de NatoH Systems debe quedar intacto');
    });

    await test('POST /api/radar/leads/:id/contact bloquea contacto sin autorización explícita (403)', async () => {
      const r = await httpJson(port, 'POST', `/api/radar/leads/${FICTIONAL_COMPANIES.fabricanteMesadas._id}/contact`, {
        mode: 'log_manual',
        channel: 'manual_copy',
        message: 'Hola prueba'
      });
      assert.strictEqual(r.status, 403);
      assert.strictEqual(emittedCommands, 0);
    });

    await test('PATCH /api/radar/leads/:id/tracking registra estados comerciales y autoriza contacto manual sin disparar bots', async () => {
      const tr = await httpJson(port, 'PATCH', `/api/radar/leads/${FICTIONAL_COMPANIES.fabricanteMesadas._id}/tracking`, {
        commercialStatus: 'interesado',
        contactAuthorized: true,
        authorizedChannel: 'manual_copy',
        commercialNotes: 'Contacto validado manualmente por operador'
      });
      assert.strictEqual(tr.status, 200);
      assert.strictEqual(tr.json.lead.radar.commercialStatus, 'interesado');
      assert.strictEqual(tr.json.lead.status, 'pending', 'No debe tocar Lead.status de NatoH Systems');

      const ct = await httpJson(port, 'POST', `/api/radar/leads/${FICTIONAL_COMPANIES.fabricanteMesadas._id}/contact`, {
        mode: 'log_manual',
        channel: 'manual_copy',
        message: 'Hola, ¿cómo estás? Soy Martin...'
      });
      assert.strictEqual(ct.status, 200);
      assert.strictEqual(ct.json.dispatchedViaWhatsApp, false);
      assert.strictEqual(ct.json.lead.radar.radarContactCount, 1);
      assert.strictEqual(emittedCommands, 0, 'log_manual jamás debe emitir comandos de bot');

      // Segundo contacto sin allowFollowUp debe bloquear duplicado (409)
      const dup = await httpJson(port, 'POST', `/api/radar/leads/${FICTIONAL_COMPANIES.fabricanteMesadas._id}/contact`, {
        mode: 'log_manual',
        channel: 'manual_copy',
        message: 'Segundo mensaje accidental'
      });
      assert.strictEqual(dup.status, 409, 'Debe prevenir envíos duplicados con HTTP 409');
    });

    await test('Empresa BOTH exige elegir preferredProduct antes de contactar (HTTP 400)', async () => {
      await httpJson(port, 'POST', `/api/radar/classify/${FICTIONAL_COMPANIES.equipamientoGastroBoth._id}`, { useAi: false });
      await httpJson(port, 'PATCH', `/api/radar/leads/${FICTIONAL_COMPANIES.equipamientoGastroBoth._id}/tracking`, {
        contactAuthorized: true,
        authorizedChannel: 'manual_copy'
      });
      const noChoice = await httpJson(port, 'POST', `/api/radar/leads/${FICTIONAL_COMPANIES.equipamientoGastroBoth._id}/contact`, {
        mode: 'log_manual',
        channel: 'manual_copy',
        message: 'Borrador sin elegir producto'
      });
      assert.strictEqual(noChoice.status, 400, 'BOTH sin elección de producto debe rechazarse con 400');
    });

    await test('Empresa UNKNOWN queda bloqueada para contacto hasta revisión humana (HTTP 403)', async () => {
      await httpJson(port, 'POST', `/api/radar/classify/${FICTIONAL_COMPANIES.sinInfoSuficiente._id}`, { useAi: false });
      const blocked = await httpJson(port, 'POST', `/api/radar/leads/${FICTIONAL_COMPANIES.sinInfoSuficiente._id}/contact`, {
        mode: 'log_manual',
        channel: 'manual_copy',
        message: 'Intento sobre UNKNOWN'
      });
      assert.strictEqual(blocked.status, 403);
    });

    await test('Empresa con etiqueta de exclusión (no_responder) queda bloqueada incluso tras clasificar (HTTP 403)', async () => {
      await httpJson(port, 'POST', `/api/radar/classify/${FICTIONAL_COMPANIES.excluidoPorTag._id}`, { useAi: false });
      const blocked = await httpJson(port, 'POST', `/api/radar/leads/${FICTIONAL_COMPANIES.excluidoPorTag._id}/contact`, {
        mode: 'log_manual',
        channel: 'manual_copy',
        message: 'Intento sobre excluido'
      });
      assert.strictEqual(blocked.status, 403);
    });
  } finally {
    server.close();
  }

  console.log(`\n📊 RESULTADO FINAL: ${passed} pasadas | ${failed} fallidas | Comandos reales WhatsApp emitidos: ${emittedCommands}\n`);
  if (failed > 0) {
    process.exit(1);
  }
})();

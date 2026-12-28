/**
 * 🧪 SUITE DE VALIDACIÓN — SEGMENTACIÓN INDEPENDIENTE «Radar Buenos Aires»
 *
 * Verifica:
 *  1. Normalización de localidades y clasificación exacta en las 6 zonas de Buenos Aires
 *     (CABA, GBA Norte, GBA Oeste, GBA Sur, La Plata, Interior Bonaerense), evitando falsos
 *     descartes por calles como "Av. Córdoba" en Palermo.
 *  2. Exclusión de otras provincias (Córdoba, Santa Fe/Rosario, Mendoza) como FUERA_DE_ALCANCE.
 *  3. Marcado para revisión (`EN_REVISION`) cuando falta ubicación exacta ("Vista GPS" o "Buenos Aires"
 *     genérico sin partido/barrio) o cuando la actividad es indeterminada (`UNKNOWN`).
 *  4. Distinción estricta proveedor B2B (`CALIFICADO_PROVEEDOR`) vs potencial comprador
 *     (`COMPRADOR_OPORTUNIDAD`, ej. restaurante/supermercado = oportunidad para clientes de Radar).
 *  5. Conservación intacta de leads originales (`Lead.status` sin tocar), deduplicación exacta,
 *     totales por rubro × zona, exportación CSV/JSON y CERO envíos automáticos.
 */

const assert = require('assert');
const http = require('http');
const express = require('express');
const {
  SEGMENT_NAME,
  normalizeBuenosAiresLocation,
  evaluateLeadForRadarBuenosAires,
  buildRadarBuenosAiresSummary
} = require('../services/radarBuenosAiresSegmenter');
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

const FICTIONAL_LEADS = [
  // 1. Acero Inoxidable — GBA Sur (Avellaneda)
  {
    _id: '607f1f77bcf86cd799439101',
    name: 'InoxSur Mesadas y Campanas',
    category: 'Fabricante de equipamiento en acero inoxidable',
    description: 'Fabricamos mesadas de acero inoxidable, bachas y campanas extractoras.',
    address: 'Av. Mitre 1450, Avellaneda, Provincia de Buenos Aires',
    location: 'Avellaneda',
    province: 'Buenos Aires',
    phone: '5491100002001',
    website: 'https://inoxsur-demo.com.ar',
    hasWebsite: true,
    webAudit: { auditedAt: new Date(), hasWebsite: true, hasWhatsAppWidget: true, isMobileResponsive: true },
    status: 'pending'
  },
  // 2. DUPLICADO del #1 (mismo teléfono) — debe omitirse en conteos/export sin borrar el lead original
  {
    _id: '607f1f77bcf86cd799439102',
    name: 'InoxSur Mesadas Industriales (Sucursal)',
    category: 'Fabricante de mesadas de acero inoxidable',
    description: 'Mesadas de acero inoxidable a medida.',
    address: 'Av. Mitre 1450, Avellaneda',
    location: 'avellaneda centro',
    phone: '5491100002001',
    status: 'contacted'
  },
  // 3. Equipamiento Gastronómico — CABA (Palermo con calle "Av. Córdoba" -> NO confundir con provincia Córdoba!)
  {
    _id: '607f1f77bcf86cd799439103',
    name: 'GastroPro Cocinas Industriales',
    category: 'Proveedor de equipamiento gastronómico',
    description: 'Fabricamos cocinas industriales y hornos convectores para restaurantes y hoteles.',
    address: 'Av. Córdoba 4520, Palermo, CABA',
    location: '',
    province: '',
    phone: '5491100002003',
    website: 'https://gastropro-demo.com.ar',
    hasWebsite: true,
    webAudit: { auditedAt: new Date(), hasWebsite: true, hasWhatsAppWidget: true, isMobileResponsive: true },
    status: 'pending'
  },
  // 4. Refrigeración Comercial/Industrial — La Plata (City Bell)
  {
    _id: '607f1f77bcf86cd799439104',
    name: 'FríoPlatense Cámaras Frigoríficas',
    category: 'Proveedor de refrigeración industrial',
    description: 'Cámaras frigoríficas, paneles isotérmicos y equipos de frío comercial.',
    address: 'Camino Centenario 1800, City Bell, La Plata',
    location: 'City Bell',
    province: 'Buenos Aires',
    phone: '5492210002004',
    status: 'pending'
  },
  // 5. Acero Inoxidable — GBA Norte (Vicente López / Munro)
  {
    _id: '607f1f77bcf86cd799439105',
    name: 'Aceros Munro Inox',
    category: 'Taller de acero inoxidable',
    description: 'Carpintería en acero inoxidable, mesadas y tanques para industria alimentaria.',
    address: 'Av. Vélez Sarsfield 4100, Munro, Vicente López',
    location: 'Munro',
    phone: '5491100002005',
    status: 'pending'
  },
  // 6. Refrigeración — GBA Oeste (Ramos Mejía)
  {
    _id: '607f1f77bcf86cd799439106',
    name: 'ClimaFrío Oeste Refrigeración Comercial',
    category: 'Venta de equipos de refrigeración comercial',
    description: 'Heladeras comerciales, exhibidoras refrigeradas y cámaras de frío.',
    address: 'Av. Rivadavia 14200, Ramos Mejía, Provincia de Buenos Aires',
    location: 'Ramos Mejía',
    phone: '5491100002006',
    status: 'pending'
  },
  // 7. Equipamiento Gastronómico — Interior Bonaerense (Mar del Plata)
  {
    _id: '607f1f77bcf86cd799439107',
    name: 'Equipamientos Atlántica Gastronomía Industrial',
    category: 'Fábrica de maquinaria gastronómica',
    description: 'Hornos rotativos, amasadoras y cocinas industriales para hoteles y panaderías.',
    address: 'Av. Independencia 2400, Mar del Plata',
    location: 'Mar del Plata',
    province: 'Buenos Aires',
    phone: '5492230002007',
    status: 'pending'
  },
  // 8. Comprador potencial (Restaurante en Palermo) — OPORTUNIDAD para clientes de Radar, NO proveedor
  {
    _id: '607f1f77bcf86cd799439108',
    name: 'Parrilla Don Julio Demo Restaurante',
    category: 'Restaurante',
    description: 'Parrilla y cocina tradicional con salón para 120 cubiertos.',
    address: 'Guatemala 4600, Palermo, CABA',
    location: 'Palermo',
    province: 'CABA',
    phone: '5491100002008',
    status: 'pending'
  },
  // 9. Proveedor Radar con ubicación indeterminada ("Vista GPS") → EN_REVISION
  {
    _id: '607f1f77bcf86cd799439109',
    name: 'TermoFrío Cámaras Frigoríficas',
    category: 'Proveedor de cámaras frigoríficas',
    description: 'Instalación de cámaras frigoríficas comerciales e industriales.',
    address: '',
    location: 'Vista GPS',
    province: '',
    phone: '5491100002009',
    status: 'pending'
  },
  // 10. Proveedor Radar con "Buenos Aires" genérico sin partido/barrio → EN_REVISION
  {
    _id: '607f1f77bcf86cd799439110',
    name: 'MetalInox Equipamiento en Acero Inoxidable',
    category: 'Fabricante de mesadas de acero inoxidable',
    description: 'Mesadas y campanas de acero inoxidable.',
    address: 'Buenos Aires, Argentina',
    location: 'Buenos Aires',
    province: 'Buenos Aires',
    phone: '5491100002010',
    status: 'pending'
  },
  // 11. Actividad indeterminada en Quilmes (GBA Sur) → EN_REVISION
  {
    _id: '607f1f77bcf86cd799439111',
    name: 'Establecimiento San Jorge SRL',
    category: 'Empresa',
    description: '',
    address: 'Hipólito Yrigoyen 500, Quilmes',
    location: 'Quilmes',
    phone: '5491100002011',
    status: 'pending'
  },
  // 12. Proveedor Radar FUERA de Buenos Aires (Córdoba Capital) → NO_APLICA / FUERA_DE_ALCANCE
  {
    _id: '607f1f77bcf86cd799439112',
    name: 'InoxCórdoba Mesadas de Acero Inoxidable',
    category: 'Fabricante de mesadas de acero inoxidable',
    description: 'Fabricamos mesadas y bachas de acero inoxidable.',
    address: 'Av. Colón 3100, Córdoba',
    location: 'Nueva Córdoba',
    province: 'Córdoba',
    phone: '5493510002012',
    status: 'pending'
  }
];

function getNested(obj, dotPath) {
  return dotPath.split('.').reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : undefined), obj);
}

function setNested(obj, dotPath, value) {
  const parts = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function matchesQuery(doc, query = {}) {
  for (const [k, cond] of Object.entries(query)) {
    if (k === '$and') {
      if (!cond.every(sub => matchesQuery(doc, sub))) return false;
    } else if (k === '$or') {
      if (!cond.some(sub => matchesQuery(doc, sub))) return false;
    } else {
      const val = getNested(doc, k);
      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        if ('$ne' in cond && val === cond.$ne) return false;
        if ('$exists' in cond && (val !== undefined) !== cond.$exists) return false;
        if ('$in' in cond && !cond.$in.includes(val)) return false;
        if ('$regex' in cond) {
          const rx = new RegExp(cond.$regex, cond.$options || '');
          const arr = Array.isArray(val) ? val : [val];
          if (!arr.some(item => rx.test(String(item || '')))) return false;
        }
      } else if (val !== cond) {
        return false;
      }
    }
  }
  return true;
}

function createMockLeadModel(seed) {
  const store = new Map(seed.map(d => [d._id, JSON.parse(JSON.stringify(d))]));

  const makeChain = (arr) => {
    let data = arr;
    const chain = {
      sort() { return chain; },
      skip(n) { data = data.slice(n); return chain; },
      limit(n) { data = data.slice(0, n); return chain; },
      select() { return chain; },
      lean() { return Promise.resolve(data.map(d => JSON.parse(JSON.stringify(d)))); },
      then(resolve, reject) { return Promise.resolve(data).then(resolve, reject); }
    };
    return chain;
  };

  return {
    _store: store,
    find(query = {}) {
      const matched = Array.from(store.values()).filter(d => matchesQuery(d, query));
      return makeChain(matched);
    },
    findById(id) {
      const raw = store.get(String(id)) || null;
      const p = Promise.resolve(raw ? JSON.parse(JSON.stringify(raw)) : null);
      p.lean = () => Promise.resolve(raw ? JSON.parse(JSON.stringify(raw)) : null);
      return p;
    },
    findByIdAndUpdate(id, update) {
      const doc = store.get(String(id));
      if (!doc) {
        const p = Promise.resolve(null);
        p.lean = () => Promise.resolve(null);
        return p;
      }
      const next = JSON.parse(JSON.stringify(doc));
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) setNested(next, k, v);
      }
      store.set(next._id, next);
      const p = Promise.resolve(JSON.parse(JSON.stringify(next)));
      p.lean = () => Promise.resolve(JSON.parse(JSON.stringify(next)));
      return p;
    },
    async bulkWrite(ops) {
      for (const op of ops) {
        if (op.updateOne) {
          await this.findByIdAndUpdate(op.updateOne.filter._id, op.updateOne.update);
        }
      }
      return { ok: 1 };
    }
  };
}

function httpReq(port, method, reqPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

(async () => {
  console.log('\n🧪 === VALIDACIÓN SEGMENTACIÓN «Radar Buenos Aires» ===\n');

  console.log('1. Normalización de localidades y zonas BA:');
  await test('CABA con calle "Av. Córdoba" en Palermo → CABA (no confunde con prov. Córdoba)', () => {
    const r = normalizeBuenosAiresLocation(FICTIONAL_LEADS[2]);
    assert.strictEqual(r.zone, 'CABA');
    assert.strictEqual(r.normalizedLocality, 'Palermo');
    assert.strictEqual(r.inBuenosAiresScope, true);
  });

  await test('Munro / Vicente López → GBA_NORTE', () => {
    const r = normalizeBuenosAiresLocation(FICTIONAL_LEADS[4]);
    assert.strictEqual(r.zone, 'GBA_NORTE');
    assert.strictEqual(r.normalizedLocality, 'Munro');
  });

  await test('Ramos Mejía → GBA_OESTE', () => {
    const r = normalizeBuenosAiresLocation(FICTIONAL_LEADS[5]);
    assert.strictEqual(r.zone, 'GBA_OESTE');
    assert.strictEqual(r.normalizedLocality, 'Ramos Mejía');
  });

  await test('Avellaneda → GBA_SUR', () => {
    const r = normalizeBuenosAiresLocation(FICTIONAL_LEADS[0]);
    assert.strictEqual(r.zone, 'GBA_SUR');
    assert.strictEqual(r.normalizedLocality, 'Avellaneda');
  });

  await test('City Bell / La Plata → LA_PLATA', () => {
    const r = normalizeBuenosAiresLocation(FICTIONAL_LEADS[3]);
    assert.strictEqual(r.zone, 'LA_PLATA');
    assert.strictEqual(r.normalizedLocality, 'City Bell');
  });

  await test('Mar del Plata → INTERIOR_PBA', () => {
    const r = normalizeBuenosAiresLocation(FICTIONAL_LEADS[6]);
    assert.strictEqual(r.zone, 'INTERIOR_PBA');
    assert.strictEqual(r.normalizedLocality, 'Mar del Plata');
  });

  await test('Nueva Córdoba / Córdoba → FUERA_DE_ALCANCE', () => {
    const r = normalizeBuenosAiresLocation(FICTIONAL_LEADS[11]);
    assert.strictEqual(r.zone, 'FUERA_DE_ALCANCE');
    assert.strictEqual(r.inBuenosAiresScope, false);
  });

  await test('"Vista GPS" y "Buenos Aires" genérico sin partido → POR_REVISAR', () => {
    const r1 = normalizeBuenosAiresLocation(FICTIONAL_LEADS[8]);
    assert.strictEqual(r1.zone, 'POR_REVISAR');
    assert.strictEqual(r1.locationNeedsReview, true);

    const r2 = normalizeBuenosAiresLocation(FICTIONAL_LEADS[9]);
    assert.strictEqual(r2.zone, 'POR_REVISAR');
    assert.strictEqual(r2.locationNeedsReview, true);
  });

  console.log('\n2. Endpoints /api/radar/segments/buenos-aires/* (build, summary, revisión, deduplicación y export):');

  const mockLeadModel = createMockLeadModel(FICTIONAL_LEADS);
  let whatsappCommands = 0;
  const mockIo = { to: () => ({ emit: () => { whatsappCommands++; } }) };

  const app = express();
  app.use(express.json());
  app.use('/api/radar', createRadarRouter({
    Lead: mockLeadModel,
    getIo: () => mockIo,
    getConnectedBots: () => new Map()
  }));

  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const port = server.address().port;

  try {
    await test('POST /segments/buenos-aires/build evalúa 12 leads, deduce 6 proveedores únicos en 6 zonas BA y omite 1 duplicado', async () => {
      const res = await httpReq(port, 'POST', '/api/radar/segments/buenos-aires/build', { useAiOnAmbiguous: false });
      assert.strictEqual(res.status, 200);
      const data = JSON.parse(res.body);
      assert.strictEqual(data.segmentName, SEGMENT_NAME);
      assert.strictEqual(data.processedRecords, 12);

      const s = data.summary;
      assert.strictEqual(s.duplicatesSkipped, 1, `Esperado 1 duplicado omitido, recibido ${s.duplicatesSkipped}`);
      assert.strictEqual(s.qualifiedTotal, 6, `Esperados 6 proveedores únicos calificados, recibidos ${s.qualifiedTotal}`);
      assert.strictEqual(s.buyerOpportunitiesTotal, 1, 'Restaurante en Palermo debe ir a COMPRADOR_OPORTUNIDAD (no proveedor)');
      assert.strictEqual(s.reviewTotal, 3, '2 ubicaciones indeterminadas + 1 actividad indeterminada = 3 en revisión');
      assert.strictEqual(s.outOfScopeOrNotApplicable, 1, 'Proveedor en Córdoba debe quedar fuera de alcance');

      // Verificar exactamente 2 por cada uno de los 3 rubros y 1 por cada una de las 6 zonas
      const inox = s.byNiche.find(n => n.niche === 'acero_inoxidable');
      const refrig = s.byNiche.find(n => n.niche === 'refrigeracion');
      const gastro = s.byNiche.find(n => n.niche === 'equipamiento_gastronomico');
      assert.strictEqual(inox.totalQualified, 2);
      assert.strictEqual(refrig.totalQualified, 2);
      assert.strictEqual(gastro.totalQualified, 2);

      for (const zId of ['CABA', 'GBA_NORTE', 'GBA_OESTE', 'GBA_SUR', 'LA_PLATA', 'INTERIOR_PBA']) {
        const z = s.byZone.find(item => item.zone === zId);
        assert.strictEqual(z.totalQualified, 1, `Zona ${zId} debe tener exactamente 1 proveedor calificado`);
      }

      // Conservación intacta de leads originales y campañas de NatoH Systems
      assert.strictEqual(mockLeadModel._store.size, 12, 'No debe borrar ni duplicar leads originales');
      assert.strictEqual(mockLeadModel._store.get('607f1f77bcf86cd799439102').status, 'contacted', 'Lead.status original intacto');
      assert.strictEqual(whatsappCommands, 0, 'JAMÁS debe emitir envíos automáticos');
    });

    await test('GET /segments/buenos-aires/leads distingue proveedores, compradores potenciales y casos en revisión', async () => {
      const rProv = JSON.parse((await httpReq(port, 'GET', '/api/radar/segments/buenos-aires/leads?segmentStatus=CALIFICADO_PROVEEDOR')).body);
      assert.strictEqual(rProv.leads.length, 6);
      assert.strictEqual(rProv.duplicatesSkipped, 1);

      const rBuy = JSON.parse((await httpReq(port, 'GET', '/api/radar/segments/buenos-aires/leads?segmentStatus=COMPRADOR_OPORTUNIDAD')).body);
      assert.strictEqual(rBuy.leads.length, 1);
      assert.ok(/Parrilla Don Julio/i.test(rBuy.leads[0].name));

      const rRev = JSON.parse((await httpReq(port, 'GET', '/api/radar/segments/buenos-aires/leads?segmentStatus=EN_REVISION')).body);
      assert.strictEqual(rRev.leads.length, 3);
    });

    await test('PATCH /segments/buenos-aires/leads/:id permite revisión manual (asignar zona y aprobar proveedor)', async () => {
      const upd = await httpReq(port, 'PATCH', '/api/radar/segments/buenos-aires/leads/607f1f77bcf86cd799439110', {
        zone: 'GBA_NORTE',
        normalizedLocality: 'San Martín',
        status: 'CALIFICADO_PROVEEDOR'
      });
      assert.strictEqual(upd.status, 200);
      const parsed = JSON.parse(upd.body);
      assert.strictEqual(parsed.lead.radar.buenosAiresSegment.zone, 'GBA_NORTE');
      assert.strictEqual(parsed.lead.radar.buenosAiresSegment.status, 'CALIFICADO_PROVEEDOR');
      assert.strictEqual(parsed.lead.radar.buenosAiresSegment.manualReviewed, true);

      const sum = JSON.parse((await httpReq(port, 'GET', '/api/radar/segments/buenos-aires/summary')).body).summary;
      assert.strictEqual(sum.qualifiedTotal, 7);
      assert.strictEqual(sum.reviewTotal, 2);
    });

    await test('GET /segments/buenos-aires/export devuelve CSV (UTF-8 BOM) y JSON deduplicados sin activar envíos', async () => {
      const csvRes = await httpReq(port, 'GET', '/api/radar/segments/buenos-aires/export?format=csv&segmentStatus=CALIFICADO_PROVEEDOR');
      assert.strictEqual(csvRes.status, 200);
      assert.ok(csvRes.body.startsWith('\uFEFFSegmento,Estado_Segmento'), 'CSV debe incluir BOM UTF-8 y encabezados');
      const lines = csvRes.body.trim().split('\n');
      assert.strictEqual(lines.length, 8, '1 encabezado + 7 proveedores calificados únicos');
      assert.ok(csvRes.body.includes('Radar Buenos Aires'));
      assert.ok(!csvRes.body.includes('Parrilla Don Julio'), 'Compradores no deben mezclarse en exportación de proveedores');

      const jsonRes = await httpReq(port, 'GET', '/api/radar/segments/buenos-aires/export?format=json&segmentStatus=CALIFICADO_PROVEEDOR');
      assert.strictEqual(jsonRes.status, 200);
      const jsonData = JSON.parse(jsonRes.body);
      assert.strictEqual(jsonData.segmentName, SEGMENT_NAME);
      assert.strictEqual(jsonData.totalUnique, 7);
      assert.strictEqual(jsonData.duplicatesSkipped, 1);
      assert.strictEqual(whatsappCommands, 0);
    });
  } finally {
    server.close();
  }

  console.log('\n3. Catálogo de Scraper «Radar Buenos Aires» (3 rubros × 6 zonas BA) y aislamiento de NatoH Systems:');
  const geoGridScanner = require('../services/geoGridScanner');
  const ScannedZone = require('../models/ScannedZone');
  const Config = require('../models/Config');

  const origScannedFind = ScannedZone.find;
  const origConfigFindOne = Config.findOne;
  ScannedZone.find = () => ({ sort: () => ({ lean: async () => [] }), lean: async () => [] });
  Config.findOne = () => ({ lean: async () => null });

  try {
    await test('RUBROS_CATALOG expone los 3 rubros B2B de Radar y isRadarRubro los identifica', () => {
      const radarRubros = geoGridScanner.RUBROS_CATALOG.filter(r => r.productLine === 'radar');
      assert.strictEqual(radarRubros.length, 3);
      assert.deepStrictEqual(
        radarRubros.map(r => r.id).sort(),
        ['radar_acero_inoxidable', 'radar_equipamiento_gastronomico', 'radar_refrigeracion']
      );
      assert.strictEqual(geoGridScanner.isRadarRubro('radar_acero_inoxidable'), true);
      assert.strictEqual(geoGridScanner.isRadarRubro('camaras frigorificas industriales'), true);
      assert.strictEqual(geoGridScanner.isRadarRubro('odontologia'), false);
    });

    await test('getPendingTargets(buenos_aires_radar, radar_all) rota por las 6 zonas BA y SOLO usa los 3 rubros Radar', async () => {
      const res = await geoGridScanner.getPendingTargets({
        preferredCity: 'buenos_aires_radar',
        preferredRubro: 'radar_all',
        limit: 40
      });
      assert.strictEqual(res.success, true);
      assert.ok(res.pending.length >= 18, `Esperaba >= 18 targets Radar BA, obtuve ${res.pending.length}`);
      assert.ok(res.pending.every(p => p.rubro.productLine === 'radar'), 'Solo deben aparecer rubros Radar');
      const coveredCities = new Set(res.pending.slice(0, 6).map(p => p.zone.city));
      assert.deepStrictEqual(
        Array.from(coveredCities).sort(),
        ['caba', 'gba_norte', 'gba_oeste', 'gba_sur', 'la_plata', 'pba_interior'],
        'Los primeros 6 targets deben cubrir las 6 zonas de Radar Buenos Aires'
      );
    });

    await test('Modo por defecto de NatoH Systems NUNCA devuelve rubros exclusivos de Radar', async () => {
      const res = await geoGridScanner.getPendingTargets({
        preferredCity: '',
        preferredRubro: '',
        limit: 40
      });
      assert.strictEqual(res.success, true);
      assert.ok(res.pending.length > 0);
      assert.ok(res.pending.every(p => p.rubro.productLine !== 'radar'), 'NatoH Systems no debe mezclar rubros Radar');
    });
  } finally {
    ScannedZone.find = origScannedFind;
    Config.findOne = origConfigFindOne;
  }

  console.log(`\n📊 RESULTADO «Radar Buenos Aires»: ${passed} pasadas | ${failed} fallidas | Envíos automáticos emitidos: ${whatsappCommands}\n`);
  if (failed > 0) process.exit(1);
})();

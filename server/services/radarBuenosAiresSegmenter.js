/**
 * 🗺️ SEGMENTACIÓN INDEPENDIENTE: «Radar Buenos Aires»
 *
 * Reutiliza la base de leads existente SIN duplicarla, SIN modificar `Lead.status`
 * ni campañas actuales de NatoH Systems, y SIN activar envíos automáticos.
 *
 * Alcance estricto:
 *  - Rubros proveedores B2B incluidos:
 *      1. Acero inoxidable (`acero_inoxidable`)
 *      2. Refrigeración comercial e industrial (`refrigeracion`)
 *      3. Equipamiento gastronómico (`equipamiento_gastronomico`)
 *  - Geografía: CABA y Provincia de Buenos Aires, clasificada en 6 zonas normalizadas:
 *      - CABA
 *      - GBA Norte
 *      - GBA Oeste
 *      - GBA Sur
 *      - La Plata
 *      - Interior Bonaerense
 *  - Si la ubicación o la actividad no pueden determinarse → marcada para revisión (`EN_REVISION`).
 *  - Distingue proveedores B2B (clientes de Radar → `CALIFICADO_PROVEEDOR`) de potenciales
 *    compradores (restaurantes, hoteles, supermercados, panaderías, etc. → `COMPRADOR_OPORTUNIDAD`,
 *    es decir, oportunidades comerciales para los clientes de Radar).
 */

const {
  RADAR_NICHES,
  normalizeText,
  classifyLeadForRadar
} = require('./radarClassifier');

const SEGMENT_NAME = 'Radar Buenos Aires';

const RADAR_BA_CORE_NICHES = [
  { id: 'acero_inoxidable', label: 'Acero Inoxidable' },
  { id: 'refrigeracion', label: 'Refrigeración Comercial e Industrial' },
  { id: 'equipamiento_gastronomico', label: 'Equipamiento Gastronómico' }
];
const CORE_NICHE_SET = new Set(RADAR_BA_CORE_NICHES.map(n => n.id));

const BA_ZONES = [
  { id: 'CABA', label: 'CABA' },
  { id: 'GBA_NORTE', label: 'GBA Norte' },
  { id: 'GBA_OESTE', label: 'GBA Oeste' },
  { id: 'GBA_SUR', label: 'GBA Sur' },
  { id: 'LA_PLATA', label: 'La Plata' },
  { id: 'INTERIOR_PBA', label: 'Interior Bonaerense' }
];
const BA_ZONE_LABEL_MAP = {
  CABA: 'CABA',
  GBA_NORTE: 'GBA Norte',
  GBA_OESTE: 'GBA Oeste',
  GBA_SUR: 'GBA Sur',
  LA_PLATA: 'La Plata',
  INTERIOR_PBA: 'Interior Bonaerense',
  POR_REVISAR: 'Por revisar',
  FUERA_DE_ALCANCE: 'Fuera de Buenos Aires'
};
const VALID_BA_ZONE_SET = new Set(BA_ZONES.map(z => z.id));

// Catálogo exhaustivo de localidades normalizadas de CABA y Provincia de Buenos Aires
// Ordenado de coincidencias más específicas (frases largas) a más cortas.
const BA_LOCALITY_CATALOG = [
  // ─── LA PLATA (Gran La Plata) — evaluar antes de genéricos de PBA ───
  { canonical: 'City Bell', zone: 'LA_PLATA', aliases: ['city bell'] },
  { canonical: 'Villa Elisa', zone: 'LA_PLATA', aliases: ['villa elisa'] },
  { canonical: 'Gonnet', zone: 'LA_PLATA', aliases: ['manuel b gonnet', 'manuel b. gonnet', 'gonnet'] },
  { canonical: 'Los Hornos', zone: 'LA_PLATA', aliases: ['los hornos'] },
  { canonical: 'Melchor Romero', zone: 'LA_PLATA', aliases: ['melchor romero'] },
  { canonical: 'Lisandro Olmos', zone: 'LA_PLATA', aliases: ['lisandro olmos', 'olmos'] },
  { canonical: 'Villa Elvira', zone: 'LA_PLATA', aliases: ['villa elvira'] },
  { canonical: 'Tolosa', zone: 'LA_PLATA', aliases: ['tolosa'] },
  { canonical: 'Ringuelet', zone: 'LA_PLATA', aliases: ['ringuelet'] },
  { canonical: 'Berisso', zone: 'LA_PLATA', aliases: ['berisso'] },
  { canonical: 'Ensenada', zone: 'LA_PLATA', aliases: ['ensenada'] },
  { canonical: 'La Plata', zone: 'LA_PLATA', aliases: ['gran la plata', 'la plata'] },

  // ─── GBA NORTE ───
  { canonical: 'Vicente López', zone: 'GBA_NORTE', aliases: ['vicente lopez', 'vte lopez', 'vte. lopez'] },
  { canonical: 'Olivos', zone: 'GBA_NORTE', aliases: ['olivos'] },
  { canonical: 'Florida', zone: 'GBA_NORTE', aliases: ['florida oeste', 'florida'] },
  { canonical: 'Munro', zone: 'GBA_NORTE', aliases: ['munro'] },
  { canonical: 'Villa Martelli', zone: 'GBA_NORTE', aliases: ['villa martelli', 'martelli'] },
  { canonical: 'Carapachay', zone: 'GBA_NORTE', aliases: ['carapachay'] },
  { canonical: 'La Lucila', zone: 'GBA_NORTE', aliases: ['la lucila'] },
  { canonical: 'San Isidro', zone: 'GBA_NORTE', aliases: ['san isidro'] },
  { canonical: 'Martínez', zone: 'GBA_NORTE', aliases: ['martinez'] },
  { canonical: 'Acassuso', zone: 'GBA_NORTE', aliases: ['acassuso'] },
  { canonical: 'Beccar', zone: 'GBA_NORTE', aliases: ['beccar'] },
  { canonical: 'Boulogne', zone: 'GBA_NORTE', aliases: ['boulogne sur mer', 'boulogne'] },
  { canonical: 'Villa Adelina', zone: 'GBA_NORTE', aliases: ['villa adelina'] },
  { canonical: 'San Fernando', zone: 'GBA_NORTE', aliases: ['san fernando'] },
  { canonical: 'Virreyes', zone: 'GBA_NORTE', aliases: ['virreyes'] },
  { canonical: 'Victoria', zone: 'GBA_NORTE', aliases: ['victoria, buenos aires', 'victoria, provincia de buenos aires'] },
  { canonical: 'Nordelta', zone: 'GBA_NORTE', aliases: ['nordelta'] },
  { canonical: 'General Pacheco', zone: 'GBA_NORTE', aliases: ['general pacheco', 'gral pacheco', 'gral. pacheco', 'pacheco'] },
  { canonical: 'Don Torcuato', zone: 'GBA_NORTE', aliases: ['don torcuato'] },
  { canonical: 'El Talar', zone: 'GBA_NORTE', aliases: ['el talar', 'talar de pacheco'] },
  { canonical: 'Benavídez', zone: 'GBA_NORTE', aliases: ['benavidez'] },
  { canonical: 'Rincón de Milberg', zone: 'GBA_NORTE', aliases: ['rincon de milberg'] },
  { canonical: 'Tigre', zone: 'GBA_NORTE', aliases: ['tigre'] },
  { canonical: 'Villa Ballester', zone: 'GBA_NORTE', aliases: ['villa ballester', 'ballester'] },
  { canonical: 'José León Suárez', zone: 'GBA_NORTE', aliases: ['jose leon suarez', 'j l suarez'] },
  { canonical: 'Villa Lynch', zone: 'GBA_NORTE', aliases: ['villa lynch'] },
  { canonical: 'Villa Maipú', zone: 'GBA_NORTE', aliases: ['villa maipu'] },
  { canonical: 'Billinghurst', zone: 'GBA_NORTE', aliases: ['billinghurst'] },
  { canonical: 'San Andrés', zone: 'GBA_NORTE', aliases: ['san andres, buenos aires', 'san andres, provincia de buenos aires'] },
  { canonical: 'General San Martín', zone: 'GBA_NORTE', aliases: ['general san martin', 'gral san martin', 'san martin'] },
  { canonical: 'Malvinas Argentinas', zone: 'GBA_NORTE', aliases: ['malvinas argentinas'] },
  { canonical: 'Tortuguitas', zone: 'GBA_NORTE', aliases: ['tortuguitas'] },
  { canonical: 'Grand Bourg', zone: 'GBA_NORTE', aliases: ['grand bourg'] },
  { canonical: 'Los Polvorines', zone: 'GBA_NORTE', aliases: ['los polvorines'] },
  { canonical: 'Pablo Nogués', zone: 'GBA_NORTE', aliases: ['pablo nogues'] },
  { canonical: 'San Miguel', zone: 'GBA_NORTE', aliases: ['san miguel'] },
  { canonical: 'Bella Vista', zone: 'GBA_NORTE', aliases: ['bella vista'] },
  { canonical: 'Muñiz', zone: 'GBA_NORTE', aliases: ['muniz'] },
  { canonical: 'José C. Paz', zone: 'GBA_NORTE', aliases: ['jose c paz', 'jose c. paz'] },
  { canonical: 'Belén de Escobar', zone: 'GBA_NORTE', aliases: ['belen de escobar', 'escobar'] },
  { canonical: 'Ingeniero Maschwitz', zone: 'GBA_NORTE', aliases: ['ingeniero maschwitz', 'ing maschwitz', 'maschwitz'] },
  { canonical: 'Garín', zone: 'GBA_NORTE', aliases: ['garin'] },
  { canonical: 'Del Viso', zone: 'GBA_NORTE', aliases: ['del viso'] },
  { canonical: 'Presidente Derqui', zone: 'GBA_NORTE', aliases: ['presidente derqui', 'derqui'] },
  { canonical: 'Pilar', zone: 'GBA_NORTE', aliases: ['parque industrial pilar', 'pilar'] },
  { canonical: 'GBA Norte', zone: 'GBA_NORTE', aliases: ['gba norte', 'zona norte gba', 'gba zona norte'] },

  // ─── GBA OESTE ───
  { canonical: 'Ramos Mejía', zone: 'GBA_OESTE', aliases: ['ramos mejia'] },
  { canonical: 'San Justo', zone: 'GBA_OESTE', aliases: ['san justo'] },
  { canonical: 'Lomas del Mirador', zone: 'GBA_OESTE', aliases: ['lomas del mirador'] },
  { canonical: 'La Tablada', zone: 'GBA_OESTE', aliases: ['la tablada', 'tablada'] },
  { canonical: 'Tapiales', zone: 'GBA_OESTE', aliases: ['tapiales'] },
  { canonical: 'Aldo Bonzi', zone: 'GBA_OESTE', aliases: ['aldo bonzi'] },
  { canonical: 'Ciudad Madero', zone: 'GBA_OESTE', aliases: ['ciudad madero', 'villa madero'] },
  { canonical: 'Villa Luzuriaga', zone: 'GBA_OESTE', aliases: ['villa luzuriaga', 'luzuriaga'] },
  { canonical: 'Isidro Casanova', zone: 'GBA_OESTE', aliases: ['isidro casanova', 'casanova'] },
  { canonical: 'Gregorio de Laferrere', zone: 'GBA_OESTE', aliases: ['gregorio de laferrere', 'laferrere'] },
  { canonical: 'González Catán', zone: 'GBA_OESTE', aliases: ['gonzalez catan'] },
  { canonical: 'Virrey del Pino', zone: 'GBA_OESTE', aliases: ['virrey del pino'] },
  { canonical: 'Rafael Castillo', zone: 'GBA_OESTE', aliases: ['rafael castillo'] },
  { canonical: 'Ciudad Evita', zone: 'GBA_OESTE', aliases: ['ciudad evita'] },
  { canonical: 'La Matanza', zone: 'GBA_OESTE', aliases: ['la matanza'] },
  { canonical: 'Castelar', zone: 'GBA_OESTE', aliases: ['castelar'] },
  { canonical: 'Haedo', zone: 'GBA_OESTE', aliases: ['haedo'] },
  { canonical: 'El Palomar', zone: 'GBA_OESTE', aliases: ['el palomar', 'palomar'] },
  { canonical: 'Villa Sarmiento', zone: 'GBA_OESTE', aliases: ['villa sarmiento'] },
  { canonical: 'Morón', zone: 'GBA_OESTE', aliases: ['moron'] },
  { canonical: 'Tres de Febrero', zone: 'GBA_OESTE', aliases: ['tres de febrero'] },
  { canonical: 'Caseros', zone: 'GBA_OESTE', aliases: ['caseros'] },
  { canonical: 'Ciudadela', zone: 'GBA_OESTE', aliases: ['ciudadela'] },
  { canonical: 'Santos Lugares', zone: 'GBA_OESTE', aliases: ['santos lugares'] },
  { canonical: 'Villa Bosch', zone: 'GBA_OESTE', aliases: ['villa bosch'] },
  { canonical: 'Martín Coronado', zone: 'GBA_OESTE', aliases: ['martin coronado'] },
  { canonical: 'Loma Hermosa', zone: 'GBA_OESTE', aliases: ['loma hermosa'] },
  { canonical: 'Pablo Podestá', zone: 'GBA_OESTE', aliases: ['pablo podesta'] },
  { canonical: 'José Ingenieros', zone: 'GBA_OESTE', aliases: ['jose ingenieros'] },
  { canonical: 'Hurlingham', zone: 'GBA_OESTE', aliases: ['hurlingham'] },
  { canonical: 'Villa Tesei', zone: 'GBA_OESTE', aliases: ['villa tesei'] },
  { canonical: 'William C. Morris', zone: 'GBA_OESTE', aliases: ['william morris', 'william c morris'] },
  { canonical: 'Parque Leloir', zone: 'GBA_OESTE', aliases: ['parque leloir'] },
  { canonical: 'Ituzaingó', zone: 'GBA_OESTE', aliases: ['ituzaingo'] },
  { canonical: 'San Antonio de Padua', zone: 'GBA_OESTE', aliases: ['san antonio de padua'] },
  { canonical: 'Merlo', zone: 'GBA_OESTE', aliases: ['merlo'] },
  { canonical: 'Paso del Rey', zone: 'GBA_OESTE', aliases: ['paso del rey'] },
  { canonical: 'Francisco Álvarez', zone: 'GBA_OESTE', aliases: ['francisco alvarez'] },
  { canonical: 'Moreno', zone: 'GBA_OESTE', aliases: ['moreno'] },
  { canonical: 'General Rodríguez', zone: 'GBA_OESTE', aliases: ['general rodriguez', 'gral rodriguez'] },
  { canonical: 'Marcos Paz', zone: 'GBA_OESTE', aliases: ['marcos paz'] },
  { canonical: 'GBA Oeste', zone: 'GBA_OESTE', aliases: ['gba oeste', 'zona oeste gba', 'gba zona oeste'] },

  // ─── GBA SUR ───
  { canonical: 'Avellaneda', zone: 'GBA_SUR', aliases: ['avellaneda'] },
  { canonical: 'Piñeyro', zone: 'GBA_SUR', aliases: ['pineyro'] },
  { canonical: 'Gerli', zone: 'GBA_SUR', aliases: ['gerli'] },
  { canonical: 'Sarandí', zone: 'GBA_SUR', aliases: ['sarandi'] },
  { canonical: 'Villa Domínico', zone: 'GBA_SUR', aliases: ['villa dominico', 'dominico'] },
  { canonical: 'Wilde', zone: 'GBA_SUR', aliases: ['wilde'] },
  { canonical: 'Dock Sud', zone: 'GBA_SUR', aliases: ['dock sud'] },
  { canonical: 'Valentín Alsina', zone: 'GBA_SUR', aliases: ['valentin alsina'] },
  { canonical: 'Remedios de Escalada', zone: 'GBA_SUR', aliases: ['remedios de escalada'] },
  { canonical: 'Monte Chingolo', zone: 'GBA_SUR', aliases: ['monte chingolo'] },
  { canonical: 'Lanús', zone: 'GBA_SUR', aliases: ['lanus oeste', 'lanus este', 'lanus'] },
  { canonical: 'Lomas de Zamora', zone: 'GBA_SUR', aliases: ['lomas de zamora'] },
  { canonical: 'Banfield', zone: 'GBA_SUR', aliases: ['banfield'] },
  { canonical: 'Temperley', zone: 'GBA_SUR', aliases: ['temperley'] },
  { canonical: 'Turdera', zone: 'GBA_SUR', aliases: ['turdera'] },
  { canonical: 'Llavallol', zone: 'GBA_SUR', aliases: ['llavallol'] },
  { canonical: 'Quilmes', zone: 'GBA_SUR', aliases: ['quilmes oeste', 'quilmes este', 'quilmes'] },
  { canonical: 'Bernal', zone: 'GBA_SUR', aliases: ['bernal'] },
  { canonical: 'Don Bosco', zone: 'GBA_SUR', aliases: ['don bosco'] },
  { canonical: 'Ezpeleta', zone: 'GBA_SUR', aliases: ['ezpeleta'] },
  { canonical: 'San Francisco Solano', zone: 'GBA_SUR', aliases: ['san francisco solano', 'solano'] },
  { canonical: 'Almirante Brown', zone: 'GBA_SUR', aliases: ['almirante brown', 'alte brown'] },
  { canonical: 'Adrogué', zone: 'GBA_SUR', aliases: ['adrogue'] },
  { canonical: 'Burzaco', zone: 'GBA_SUR', aliases: ['parque industrial burzaco', 'burzaco'] },
  { canonical: 'Longchamps', zone: 'GBA_SUR', aliases: ['longchamps'] },
  { canonical: 'Rafael Calzada', zone: 'GBA_SUR', aliases: ['rafael calzada'] },
  { canonical: 'Claypole', zone: 'GBA_SUR', aliases: ['claypole'] },
  { canonical: 'Glew', zone: 'GBA_SUR', aliases: ['glew'] },
  { canonical: 'José Mármol', zone: 'GBA_SUR', aliases: ['jose marmol'] },
  { canonical: 'Berazategui', zone: 'GBA_SUR', aliases: ['berazategui'] },
  { canonical: 'Ranelagh', zone: 'GBA_SUR', aliases: ['ranelagh'] },
  { canonical: 'Hudson', zone: 'GBA_SUR', aliases: ['guillermo enrique hudson', 'hudson'] },
  { canonical: 'Florencio Varela', zone: 'GBA_SUR', aliases: ['florencio varela', 'fcio varela'] },
  { canonical: 'Esteban Echeverría', zone: 'GBA_SUR', aliases: ['esteban echeverria'] },
  { canonical: 'Monte Grande', zone: 'GBA_SUR', aliases: ['monte grande'] },
  { canonical: 'Luis Guillón', zone: 'GBA_SUR', aliases: ['luis guillon'] },
  { canonical: 'El Jagüel', zone: 'GBA_SUR', aliases: ['el jaguel'] },
  { canonical: 'Canning', zone: 'GBA_SUR', aliases: ['canning'] },
  { canonical: 'Ezeiza', zone: 'GBA_SUR', aliases: ['ezeiza', 'tristan suarez', 'carlos spegazzini'] },
  { canonical: 'Guernica', zone: 'GBA_SUR', aliases: ['guernica', 'presidente peron'] },
  { canonical: 'San Vicente', zone: 'GBA_SUR', aliases: ['san vicente', 'alejandro korn'] },
  { canonical: 'GBA Sur', zone: 'GBA_SUR', aliases: ['gba sur', 'zona sur gba', 'gba zona sur'] },

  // ─── INTERIOR BONAERENSE ───
  { canonical: 'Mar del Plata', zone: 'INTERIOR_PBA', aliases: ['mar del plata', 'mdp'] },
  { canonical: 'Bahía Blanca', zone: 'INTERIOR_PBA', aliases: ['bahia blanca'] },
  { canonical: 'Tandil', zone: 'INTERIOR_PBA', aliases: ['tandil'] },
  { canonical: 'Olavarría', zone: 'INTERIOR_PBA', aliases: ['olavarria'] },
  { canonical: 'Pergamino', zone: 'INTERIOR_PBA', aliases: ['pergamino'] },
  { canonical: 'Junín', zone: 'INTERIOR_PBA', aliases: ['junin'] },
  { canonical: 'San Nicolás de los Arroyos', zone: 'INTERIOR_PBA', aliases: ['san nicolas de los arroyos', 'san nicolas, buenos aires', 'san nicolas, provincia de buenos aires'] },
  { canonical: 'Zárate', zone: 'INTERIOR_PBA', aliases: ['zarate'] },
  { canonical: 'Campana', zone: 'INTERIOR_PBA', aliases: ['campana'] },
  { canonical: 'Luján', zone: 'INTERIOR_PBA', aliases: ['lujan, buenos aires', 'lujan, provincia de buenos aires', 'lujan'] },
  { canonical: 'Mercedes', zone: 'INTERIOR_PBA', aliases: ['mercedes, buenos aires', 'mercedes, provincia de buenos aires'] },
  { canonical: 'Chivilcoy', zone: 'INTERIOR_PBA', aliases: ['chivilcoy'] },
  { canonical: 'Bragado', zone: 'INTERIOR_PBA', aliases: ['bragado'] },
  { canonical: 'Nueve de Julio', zone: 'INTERIOR_PBA', aliases: ['9 de julio', 'nueve de julio'] },
  { canonical: 'Pehuajó', zone: 'INTERIOR_PBA', aliases: ['pehuajo'] },
  { canonical: 'Trenque Lauquen', zone: 'INTERIOR_PBA', aliases: ['trenque lauquen'] },
  { canonical: 'Necochea', zone: 'INTERIOR_PBA', aliases: ['necochea'] },
  { canonical: 'Azul', zone: 'INTERIOR_PBA', aliases: ['azul, buenos aires', 'azul, provincia de buenos aires'] },
  { canonical: 'Balcarce', zone: 'INTERIOR_PBA', aliases: ['balcarce'] },
  { canonical: 'Tres Arroyos', zone: 'INTERIOR_PBA', aliases: ['tres arroyos'] },
  { canonical: 'Chascomús', zone: 'INTERIOR_PBA', aliases: ['chascomus'] },
  { canonical: 'Dolores', zone: 'INTERIOR_PBA', aliases: ['dolores, buenos aires', 'dolores, provincia de buenos aires'] },
  { canonical: 'Cañuelas', zone: 'INTERIOR_PBA', aliases: ['canuelas'] },
  { canonical: 'Lobos', zone: 'INTERIOR_PBA', aliases: ['lobos'] },
  { canonical: 'San Pedro', zone: 'INTERIOR_PBA', aliases: ['san pedro, buenos aires', 'san pedro, provincia de buenos aires'] },
  { canonical: 'Baradero', zone: 'INTERIOR_PBA', aliases: ['baradero'] },
  { canonical: 'San Antonio de Areco', zone: 'INTERIOR_PBA', aliases: ['san antonio de areco'] },
  { canonical: 'Arrecifes', zone: 'INTERIOR_PBA', aliases: ['arrecifes'] },
  { canonical: 'Chacabuco', zone: 'INTERIOR_PBA', aliases: ['chacabuco'] },
  { canonical: 'Lincoln', zone: 'INTERIOR_PBA', aliases: ['lincoln'] },
  { canonical: 'Coronel Suárez', zone: 'INTERIOR_PBA', aliases: ['coronel suarez'] },
  { canonical: 'Punta Alta', zone: 'INTERIOR_PBA', aliases: ['punta alta'] },
  { canonical: 'Pinamar', zone: 'INTERIOR_PBA', aliases: ['pinamar', 'carilo', 'ostende'] },
  { canonical: 'Villa Gesell', zone: 'INTERIOR_PBA', aliases: ['villa gesell'] },
  { canonical: 'Miramar', zone: 'INTERIOR_PBA', aliases: ['miramar'] },
  { canonical: 'Partido de la Costa', zone: 'INTERIOR_PBA', aliases: ['mar de ajo', 'san bernardo', 'santa teresita', 'partido de la costa'] },
  { canonical: 'Brandsen', zone: 'INTERIOR_PBA', aliases: ['brandsen'] },
  { canonical: 'Saladillo', zone: 'INTERIOR_PBA', aliases: ['saladillo'] },
  { canonical: 'Las Flores', zone: 'INTERIOR_PBA', aliases: ['las flores'] },
  { canonical: 'Interior Bonaerense', zone: 'INTERIOR_PBA', aliases: ['interior bonaerense', 'interior pba', 'interior provincia de buenos aires'] },

  // ─── CABA (48 barrios + denominaciones de Ciudad Autónoma de Buenos Aires) ───
  { canonical: 'Palermo', zone: 'CABA', aliases: ['palermo hollywood', 'palermo soho', 'palermo chico', 'las canitas', 'palermo'] },
  { canonical: 'Belgrano', zone: 'CABA', aliases: ['belgrano'] },
  { canonical: 'Recoleta', zone: 'CABA', aliases: ['recoleta', 'barrio norte'] },
  { canonical: 'Caballito', zone: 'CABA', aliases: ['caballito'] },
  { canonical: 'Villa Urquiza', zone: 'CABA', aliases: ['villa urquiza'] },
  { canonical: 'Villa Devoto', zone: 'CABA', aliases: ['villa devoto', 'devoto'] },
  { canonical: 'Villa del Parque', zone: 'CABA', aliases: ['villa del parque'] },
  { canonical: 'Villa Crespo', zone: 'CABA', aliases: ['villa crespo'] },
  { canonical: 'Almagro', zone: 'CABA', aliases: ['almagro'] },
  { canonical: 'Chacarita', zone: 'CABA', aliases: ['chacarita'] },
  { canonical: 'Colegiales', zone: 'CABA', aliases: ['colegiales'] },
  { canonical: 'Núñez', zone: 'CABA', aliases: ['nunez'] },
  { canonical: 'Saavedra', zone: 'CABA', aliases: ['saavedra'] },
  { canonical: 'Coghlan', zone: 'CABA', aliases: ['coghlan'] },
  { canonical: 'Flores', zone: 'CABA', aliases: ['flores, caba', 'flores, ciudad autonoma', 'flores, buenos aires', 'flores'] },
  { canonical: 'Floresta', zone: 'CABA', aliases: ['floresta'] },
  { canonical: 'Liniers', zone: 'CABA', aliases: ['liniers'] },
  { canonical: 'Mataderos', zone: 'CABA', aliases: ['mataderos'] },
  { canonical: 'Boedo', zone: 'CABA', aliases: ['boedo'] },
  { canonical: 'Balvanera', zone: 'CABA', aliases: ['balvanera', 'once'] },
  { canonical: 'San Cristóbal', zone: 'CABA', aliases: ['san cristobal'] },
  { canonical: 'San Telmo', zone: 'CABA', aliases: ['san telmo'] },
  { canonical: 'Monserrat', zone: 'CABA', aliases: ['monserrat', 'montserrat'] },
  { canonical: 'Retiro', zone: 'CABA', aliases: ['retiro'] },
  { canonical: 'Puerto Madero', zone: 'CABA', aliases: ['puerto madero'] },
  { canonical: 'Microcentro', zone: 'CABA', aliases: ['microcentro', 'san nicolas, caba', 'san nicolas, ciudad autonoma'] },
  { canonical: 'Barracas', zone: 'CABA', aliases: ['barracas'] },
  { canonical: 'La Boca', zone: 'CABA', aliases: ['la boca'] },
  { canonical: 'Parque Patricios', zone: 'CABA', aliases: ['parque patricios'] },
  { canonical: 'Constitución', zone: 'CABA', aliases: ['constitucion'] },
  { canonical: 'Nueva Pompeya', zone: 'CABA', aliases: ['nueva pompeya', 'pompeya'] },
  { canonical: 'Parque Chacabuco', zone: 'CABA', aliases: ['parque chacabuco'] },
  { canonical: 'Villa Lugano', zone: 'CABA', aliases: ['villa lugano', 'lugano'] },
  { canonical: 'Villa Soldati', zone: 'CABA', aliases: ['villa soldati'] },
  { canonical: 'Villa Riachuelo', zone: 'CABA', aliases: ['villa riachuelo'] },
  { canonical: 'Villa Luro', zone: 'CABA', aliases: ['villa luro'] },
  { canonical: 'Versalles', zone: 'CABA', aliases: ['versalles'] },
  { canonical: 'Monte Castro', zone: 'CABA', aliases: ['monte castro'] },
  { canonical: 'Villa Real', zone: 'CABA', aliases: ['villa real'] },
  { canonical: 'Villa Pueyrredón', zone: 'CABA', aliases: ['villa pueyrredon'] },
  { canonical: 'Agronomía', zone: 'CABA', aliases: ['agronomia'] },
  { canonical: 'La Paternal', zone: 'CABA', aliases: ['la paternal', 'paternal'] },
  { canonical: 'Villa Ortúzar', zone: 'CABA', aliases: ['villa ortuzar'] },
  { canonical: 'Parque Chas', zone: 'CABA', aliases: ['parque chas'] },
  { canonical: 'Villa Santa Rita', zone: 'CABA', aliases: ['villa santa rita'] },
  { canonical: 'Villa General Mitre', zone: 'CABA', aliases: ['villa general mitre', 'villa gral mitre'] },
  { canonical: 'CABA', zone: 'CABA', aliases: ['ciudad autonoma de buenos aires', 'capital federal', 'caba', 'c.a.b.a'] }
];

// Otras provincias de Argentina (fuera del alcance «Radar Buenos Aires»)
const OTHER_PROVINCES = [
  { name: 'Córdoba', regex: /\b(cordoba|villa carlos paz|carlos paz|rio cuarto|villa maria|nueva cordoba)\b/ },
  { name: 'Santa Fe', regex: /\b(santa fe|rosario|rafaela|venado tuerto|funes|fisherton)\b/ },
  { name: 'Mendoza', regex: /\b(mendoza|godoy cruz|guaymallen|lujan de cuyo|maipu, mendoza|san rafael|chacras de coria)\b/ },
  { name: 'Tucumán', regex: /\b(tucuman|san miguel de tucuman|yerba buena)\b/ },
  { name: 'Salta', regex: /\b(salta|cafayate|oran, salta)\b/ },
  { name: 'Jujuy', regex: /\b(jujuy|san salvador de jujuy)\b/ },
  { name: 'Neuquén', regex: /\b(neuquen|san martin de los andes|plottier)\b/ },
  { name: 'Río Negro', regex: /\b(rio negro|bariloche|san carlos de bariloche|cipolletti|general roca|viedma)\b/ },
  { name: 'Chubut', regex: /\b(chubut|comodoro rivadavia|puerto madryn|trelew|esquel)\b/ },
  { name: 'Tierra del Fuego', regex: /\b(tierra del fuego|ushuaia|rio grande)\b/ },
  { name: 'Entre Ríos', regex: /\b(entre rios|parana|concordia|gualeguaychu)\b/ },
  { name: 'Corrientes', regex: /\b(corrientes)\b/ },
  { name: 'Misiones', regex: /\b(misiones|posadas|puerto iguazu|obera)\b/ },
  { name: 'Chaco', regex: /\b(chaco|resistencia|saenz pena, chaco)\b/ },
  { name: 'San Juan', regex: /\b(san juan)\b/ },
  { name: 'San Luis', regex: /\b(san luis|villa mercedes)\b/ },
  { name: 'La Pampa', regex: /\b(la pampa|santa rosa|general pico)\b/ },
  { name: 'Santiago del Estero', regex: /\b(santiago del estero|la banda)\b/ },
  { name: 'Catamarca', regex: /\b(catamarca)\b/ },
  { name: 'La Rioja', regex: /\b(la rioja)\b/ },
  { name: 'Formosa', regex: /\b(formosa)\b/ },
  { name: 'Santa Cruz', regex: /\b(santa cruz|rio gallegos|el calafate)\b/ }
];

// Palabras de compradores potenciales que son OPORTUNIDADES COMERCIALES para los clientes de Radar
// (NO clientes de Radar): supermercados, restaurantes, panaderías, frigoríficos minoristas, hoteles, etc.
const RADAR_BUYER_OPPORTUNITY_REGEX = /\b(restaurante|resto\b|resto\s*bar|parrilla\b|pizzeria|hamburgueseria|bar\b|cerveceria|cafeteria|cafe\b|bistro|bodegon|cantina|trattoria|sushi|rotiseria|empanadas|panaderia\b|confiteria\b|pasteleria\b|heladeria\b|supermercado|hipermercado|autoservicio|carniceria|pescaderia|fiambreria|hotel\b|apart\s*hotel|catering\b|salon\s+de\s+eventos|comedor\s+industrial|planta\s+alimenticia|frigorifico\b)\b/;

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Normaliza la ubicación verificable de un lead y la clasifica en una de las 6 zonas de Buenos Aires,
 * `FUERA_DE_ALCANCE` (otra provincia) o `POR_REVISAR` (ubicación indeterminada o demasiado genérica).
 */
function normalizeBuenosAiresLocation(lead = {}) {
  const rawParts = [
    lead.address,
    lead.location,
    lead.scannedZoneName,
    lead.province
  ].map(v => String(v || '').trim()).filter(Boolean);

  const rawJoined = rawParts.join(' , ');
  const textNorm = normalizeText(rawJoined);

  // Tokens genéricos que no alcanzan para ubicar la zona
  const cleanedTokens = textNorm.replace(/\b(vista gps|zona actual|vista maps|sin clasificar|argentina|custom)\b/g, '').replace(/[,.\s-]+/g, ' ').trim();

  if (!cleanedTokens) {
    return {
      normalizedLocality: '',
      zone: 'POR_REVISAR',
      zoneLabel: BA_ZONE_LABEL_MAP.POR_REVISAR,
      inBuenosAiresScope: false,
      locationNeedsReview: true,
      locationReason: 'Ubicación ausente o genérica (ej. "Vista GPS"); requiere revisión manual.'
    };
  }

  // 1. Verificar primero coincidencias exactas en el catálogo de localidades de CABA / GBA / La Plata / Interior PBA
  //    (Evita falsos positivos con calles tipo "Av. Córdoba" o "Av. Santa Fe" dentro de CABA/PBA)
  //    Atención especial: distinguir "Av. Córdoba, Palermo" (CABA) de "Córdoba Capital" (provincia Córdoba).
  const textWithoutStreetPrefixes = textNorm.replace(/\b(av\.?|avenida|calle|bvd\.?|boulevard|diag\.?|diagonal|pasaje|pje\.?)\s+[a-z0-9\s]{2,28}(?=\d|,|$)/g, ' ');

  // Chequear provincias fuera de Buenos Aires en los campos de provincia/localidad y dirección sin nombres de calle
  const provAndLocNorm = normalizeText([lead.province, lead.location, lead.scannedZoneName].filter(Boolean).join(' , '));
  const checkOtherScope = `${provAndLocNorm} , ${textWithoutStreetPrefixes}`;

  for (const prov of OTHER_PROVINCES) {
    // Excepción: "San Martín" en PBA vs "San Martín de los Andes"; "Luján" en PBA vs "Luján de Cuyo"; "San Nicolás" en PBA/CABA
    if (prov.regex.test(checkOtherScope)) {
      // Si explícitamente dice "Provincia de Buenos Aires" o "CABA" o código postal C1xxx/B1xxx, no descartar por nombre de calle (ej. Av. Córdoba, Av. Santa Fe)
      const explicitBA = /\b(provincia de buenos aires|buenos aires|caba|capital federal|ciudad autonoma|gba)\b/.test(textNorm) || /\b[cb]\d{4}[a-z]{0,3}\b/i.test(rawJoined);
      if (!explicitBA) {
        return {
          normalizedLocality: prov.name,
          zone: 'FUERA_DE_ALCANCE',
          zoneLabel: BA_ZONE_LABEL_MAP.FUERA_DE_ALCANCE,
          inBuenosAiresScope: false,
          locationNeedsReview: false,
          locationReason: `Ubicada fuera de CABA / Provincia de Buenos Aires (${prov.name}).`
        };
      }
    }
  }

  // 2. Buscar localidad específica en el catálogo BA (evitando coincidir con nombres de calle cuando hay mejor match)
  const searchCandidates = [
    normalizeText([lead.location, lead.scannedZoneName].filter(Boolean).join(' , ')),
    textWithoutStreetPrefixes,
    textNorm
  ].filter(Boolean);

  for (const candidateText of searchCandidates) {
    for (const item of BA_LOCALITY_CATALOG) {
      for (const alias of item.aliases) {
        const rx = new RegExp(`(^|[^a-z0-9])${escapeRegex(alias)}([^a-z0-9]|$)`, 'i');
        if (rx.test(candidateText)) {
          return {
            normalizedLocality: item.canonical,
            zone: item.zone,
            zoneLabel: BA_ZONE_LABEL_MAP[item.zone],
            inBuenosAiresScope: true,
            locationNeedsReview: false,
            locationReason: `Localidad normalizada: ${item.canonical} (${BA_ZONE_LABEL_MAP[item.zone]}).`
          };
        }
      }
    }
  }

  // 3. Código postal CPA argentino explícito (C1xxx = CABA; B1900-B1925 = La Plata)
  if (/\bc1\d{3}[a-z]{0,3}\b/i.test(rawJoined)) {
    return {
      normalizedLocality: 'CABA',
      zone: 'CABA',
      zoneLabel: BA_ZONE_LABEL_MAP.CABA,
      inBuenosAiresScope: true,
      locationNeedsReview: false,
      locationReason: 'Identificada en CABA por código postal porteño (C1xxx).'
    };
  }
  if (/\bb19[0-2]\d[a-z]{0,3}\b/i.test(rawJoined)) {
    return {
      normalizedLocality: 'La Plata',
      zone: 'LA_PLATA',
      zoneLabel: BA_ZONE_LABEL_MAP.LA_PLATA,
      inBuenosAiresScope: true,
      locationNeedsReview: false,
      locationReason: 'Identificada en Gran La Plata por código postal (B19xx).'
    };
  }

  // 4. Si menciona únicamente "Buenos Aires" / "Provincia de Buenos Aires" sin barrio ni partido,
  //    está dentro de Buenos Aires pero la sub-zona exacta no puede determinarse → POR_REVISAR.
  if (/\b(provincia de buenos aires|buenos aires|pba|bs\.?\s*as\.?)\b/.test(textNorm)) {
    return {
      normalizedLocality: 'Buenos Aires (sin localidad exacta)',
      zone: 'POR_REVISAR',
      zoneLabel: BA_ZONE_LABEL_MAP.POR_REVISAR,
      inBuenosAiresScope: true,
      locationNeedsReview: true,
      locationReason: 'Menciona Buenos Aires pero falta barrio o partido para asignar CABA, GBA, La Plata o Interior; marcada para revisión.'
    };
  }

  // 5. Fallback conservador: no se pudo determinar ubicación con certeza → POR_REVISAR
  return {
    normalizedLocality: '',
    zone: 'POR_REVISAR',
    zoneLabel: BA_ZONE_LABEL_MAP.POR_REVISAR,
    inBuenosAiresScope: false,
    locationNeedsReview: true,
    locationReason: `No se pudo determinar con certeza la localidad/zona a partir de "${rawJoined.slice(0, 80)}"; marcada para revisión.`
  };
}

/**
 * Genera clave canónica de deduplicación para evitar duplicados en «Radar Buenos Aires»
 * sin borrar ni alterar los registros originales.
 */
function buildSegmentDedupeKey(lead = {}, normalizedLocality = '') {
  const placeKey = String(lead.placeKey || '').trim().toLowerCase();
  if (placeKey && !placeKey.startsWith('lbl:')) {
    return `pk:${placeKey}`;
  }
  const cleanPhone = String(lead.phone || '').replace(/\D/g, '');
  if (cleanPhone.length >= 8) {
    return `ph:${cleanPhone.slice(-10)}`;
  }
  const normName = normalizeText(lead.name || '').replace(/[^a-z0-9]+/g, ' ').trim();
  const normLoc = normalizeText(normalizedLocality || lead.location || '').replace(/[^a-z0-9]+/g, ' ').trim();
  return `nm:${normName}::${normLoc}`;
}

/**
 * Evalúa un lead existente para la segmentación independiente «Radar Buenos Aires».
 * - Si el lead aún no tenía clasificación Radar, la calcula usando `classifyLeadForRadar`.
 * - Separa estrictamente proveedores B2B (`CALIFICADO_PROVEEDOR`), compradores potenciales
 *   (`COMPRADOR_OPORTUNIDAD`), casos para revisión (`EN_REVISION`) y fuera de segmento (`NO_APLICA`).
 */
async function evaluateLeadForRadarBuenosAires(lead = {}, options = {}) {
  const { useAi = false, forceReclassify = false } = options;

  let radarData = lead.radar && lead.radar.classification && lead.radar.classification !== 'UNCLASSIFIED' && !forceReclassify
    ? lead.radar
    : await classifyLeadForRadar(lead, { useAi, forceAi: false });

  const loc = normalizeBuenosAiresLocation(lead);
  const dedupeKey = buildSegmentDedupeKey(lead, loc.normalizedLocality);

  const cls = radarData.classification || 'UNKNOWN';
  const niche = radarData.niche || '';
  const isCoreSupplier = (cls === 'RADAR' || cls === 'BOTH') && CORE_NICHE_SET.has(niche);
  const isUnknownActivity = cls === 'UNKNOWN' || Boolean(radarData.needsHumanReview);

  // Detectar si es un potencial COMPRADOR para los clientes de Radar (restaurante, supermercado, hotel, panadería, etc.)
  const activityText = normalizeText([lead.name, lead.category, lead.description, !lead.category ? lead.keyword : '', radarData.rubro].filter(Boolean).join(' '));
  const isFoodOrHospitalityBuyer = !isCoreSupplier && (cls === 'SYSTEMS' || radarData.businessRole === 'END_BUYER') && RADAR_BUYER_OPPORTUNITY_REGEX.test(activityText);

  const reviewReasons = [];
  let status = 'NO_APLICA';
  let roleType = 'NO_RELACIONADO';
  let activityNeedsReview = false;

  if (loc.zone === 'FUERA_DE_ALCANCE') {
    status = 'NO_APLICA';
    roleType = isCoreSupplier ? 'PROVEEDOR_RADAR' : (isFoodOrHospitalityBuyer ? 'COMPRADOR_POTENCIAL' : 'NO_RELACIONADO');
  } else if (isCoreSupplier) {
    roleType = 'PROVEEDOR_RADAR';
    if (VALID_BA_ZONE_SET.has(loc.zone) && loc.inBuenosAiresScope) {
      status = 'CALIFICADO_PROVEEDOR';
    } else {
      status = 'EN_REVISION';
      reviewReasons.push(loc.locationReason);
    }
  } else if (isUnknownActivity) {
    roleType = 'INDETERMINADO';
    activityNeedsReview = true;
    status = 'EN_REVISION';
    reviewReasons.push(radarData.reason || 'Actividad insuficiente para confirmar si es proveedor B2B o comprador final.');
    if (loc.locationNeedsReview) {
      reviewReasons.push(loc.locationReason);
    }
  } else if (isFoodOrHospitalityBuyer) {
    roleType = 'COMPRADOR_POTENCIAL';
    if (VALID_BA_ZONE_SET.has(loc.zone) && loc.inBuenosAiresScope) {
      status = 'COMPRADOR_OPORTUNIDAD';
    } else if (loc.locationNeedsReview) {
      status = 'EN_REVISION';
      reviewReasons.push('Potencial comprador (oportunidad para clientes de Radar), pero ubicación pendiente de confirmar.');
    } else {
      status = 'NO_APLICA';
    }
  } else {
    status = 'NO_APLICA';
    roleType = 'NO_RELACIONADO';
  }

  const segmentRecord = {
    segmentName: SEGMENT_NAME,
    evaluatedAt: new Date(),
    status,
    roleType,
    niche: isCoreSupplier ? niche : '',
    nicheLabel: isCoreSupplier ? (RADAR_NICHES[niche]?.label || niche) : '',
    normalizedLocality: loc.normalizedLocality,
    zone: loc.zone,
    zoneLabel: loc.zoneLabel,
    inBuenosAiresScope: loc.inBuenosAiresScope,
    locationNeedsReview: loc.locationNeedsReview,
    activityNeedsReview,
    reviewReasons,
    dedupeKey,
    manualReviewed: Boolean(lead.radar?.buenosAiresSegment?.manualReviewed)
  };

  return {
    radar: radarData,
    buenosAiresSegment: segmentRecord
  };
}

/**
 * Deduplica una lista de leads evaluados para «Radar Buenos Aires» manteniendo
 * siempre la mejor versión (mayor confianza / manualReviewed) sin borrar leads originales.
 */
function deduplicateSegmentLeads(leads = []) {
  const byKey = new Map();
  let duplicatesSkipped = 0;

  for (const lead of leads) {
    const seg = lead.radar?.buenosAiresSegment || {};
    const key = seg.dedupeKey || buildSegmentDedupeKey(lead, seg.normalizedLocality);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, lead);
    } else {
      duplicatesSkipped++;
      const existingScore = (existing.radar?.buenosAiresSegment?.manualReviewed ? 1000 : 0) + (existing.radar?.confidence || 0);
      const currentScore = (seg.manualReviewed ? 1000 : 0) + (lead.radar?.confidence || 0);
      if (currentScore > existingScore) {
        byKey.set(key, lead);
      }
    }
  }

  return {
    uniqueLeads: Array.from(byKey.values()),
    duplicatesSkipped
  };
}

/**
 * Construye el resumen estadístico deduplicado por rubro y por zona de «Radar Buenos Aires».
 */
function buildRadarBuenosAiresSummary(allEvaluatedLeads = []) {
  const { uniqueLeads, duplicatesSkipped } = deduplicateSegmentLeads(allEvaluatedLeads);

  const countsByStatus = {
    CALIFICADO_PROVEEDOR: 0,
    EN_REVISION: 0,
    COMPRADOR_OPORTUNIDAD: 0,
    NO_APLICA: 0
  };

  const byZone = {};
  for (const z of BA_ZONES) {
    byZone[z.id] = {
      zone: z.id,
      zoneLabel: z.label,
      totalQualified: 0,
      acero_inoxidable: 0,
      refrigeracion: 0,
      equipamiento_gastronomico: 0,
      buyersCount: 0,
      reviewCount: 0
    };
  }

  const byNiche = {};
  for (const n of RADAR_BA_CORE_NICHES) {
    byNiche[n.id] = {
      niche: n.id,
      nicheLabel: n.label,
      totalQualified: 0,
      byZone: {
        CABA: 0,
        GBA_NORTE: 0,
        GBA_OESTE: 0,
        GBA_SUR: 0,
        LA_PLATA: 0,
        INTERIOR_PBA: 0
      }
    };
  }

  let reviewByLocation = 0;
  let reviewByActivity = 0;

  for (const lead of uniqueLeads) {
    const seg = lead.radar?.buenosAiresSegment;
    if (!seg || !seg.status) continue;

    if (Object.prototype.hasOwnProperty.call(countsByStatus, seg.status)) {
      countsByStatus[seg.status]++;
    }

    if (seg.status === 'CALIFICADO_PROVEEDOR' && byZone[seg.zone] && byNiche[seg.niche]) {
      byZone[seg.zone].totalQualified++;
      byZone[seg.zone][seg.niche]++;
      byNiche[seg.niche].totalQualified++;
      byNiche[seg.niche].byZone[seg.zone]++;
    } else if (seg.status === 'COMPRADOR_OPORTUNIDAD' && byZone[seg.zone]) {
      byZone[seg.zone].buyersCount++;
    } else if (seg.status === 'EN_REVISION') {
      if (byZone[seg.zone]) byZone[seg.zone].reviewCount++;
      if (seg.locationNeedsReview) reviewByLocation++;
      if (seg.activityNeedsReview) reviewByActivity++;
    }
  }

  return {
    segmentName: SEGMENT_NAME,
    totalEvaluatedUnique: uniqueLeads.length,
    duplicatesSkipped,
    qualifiedTotal: countsByStatus.CALIFICADO_PROVEEDOR,
    reviewTotal: countsByStatus.EN_REVISION,
    reviewBreakdown: {
      locationNeedsReview: reviewByLocation,
      activityNeedsReview: reviewByActivity
    },
    buyerOpportunitiesTotal: countsByStatus.COMPRADOR_OPORTUNIDAD,
    outOfScopeOrNotApplicable: countsByStatus.NO_APLICA,
    byNiche: Object.values(byNiche),
    byZone: Object.values(byZone)
  };
}

/**
 * Exporta la segmentación deduplicada en formato CSV (con BOM UTF-8 para Excel).
 */
function exportSegmentToCsv(uniqueLeads = []) {
  const headers = [
    'Segmento',
    'Estado_Segmento',
    'Rol',
    'Empresa',
    'Rubro_Radar',
    'Que_Vende',
    'Clasificacion_IA',
    'Confianza',
    'Localidad_Normalizada',
    'Zona_BA',
    'Direccion_Original',
    'Telefono',
    'Sitio_Web',
    'Estado_Comercial_Radar',
    'Excluido_OptOut',
    'Motivo_Evaluacion',
    'Motivos_Revision'
  ];

  const escapeCsv = (val) => {
    const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
    if (/[",;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  const rows = [headers.join(',')];
  for (const lead of uniqueLeads) {
    const r = lead.radar || {};
    const seg = r.buenosAiresSegment || {};
    rows.push([
      SEGMENT_NAME,
      seg.status || '',
      seg.roleType || '',
      lead.name || '',
      seg.nicheLabel || r.nicheLabel || '',
      Array.isArray(r.productsSold) ? r.productsSold.join(' | ') : '',
      r.classification || '',
      typeof r.confidence === 'number' ? `${r.confidence}%` : '',
      seg.normalizedLocality || '',
      seg.zoneLabel || '',
      lead.address || '',
      lead.phone || '',
      lead.website || '',
      r.commercialStatus || 'pendiente',
      r.contactOptOut ? 'SI' : 'NO',
      r.reason || '',
      Array.isArray(seg.reviewReasons) ? seg.reviewReasons.join(' | ') : ''
    ].map(escapeCsv).join(','));
  }

  return '\uFEFF' + rows.join('\n');
}

module.exports = {
  SEGMENT_NAME,
  RADAR_BA_CORE_NICHES,
  BA_ZONES,
  BA_ZONE_LABEL_MAP,
  normalizeBuenosAiresLocation,
  buildSegmentDedupeKey,
  evaluateLeadForRadarBuenosAires,
  deduplicateSegmentLeads,
  buildRadarBuenosAiresSummary,
  exportSegmentToCsv
};

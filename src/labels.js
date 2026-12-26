// Etiquetas visibles: los identificadores de categoría son slugs sin tildes.
const CATEGORY_LABELS = {
  presencia_atencion: 'Presencia y atención',
  aceptacion_malestar: 'Aceptación y malestar',
  mente_lenguaje: 'Mente y lenguaje',
  observador: 'El observador',
  valores_direccion: 'Valores y dirección',
  accion_constancia: 'Acción y constancia',
  regulacion_autocuidado: 'Regulación y autocuidado',
  control_fluidez: 'Control y fluidez',
  apego_impermanencia: 'Apego e impermanencia',
  discernimiento_no_saber: 'Discernimiento y no saber',
  humildad_ego: 'Humildad y ego',
  vinculos_limites: 'Vínculos y límites'
};

export const categoryLabel = (slug) => {
  const s = String(slug ?? '');
  if (CATEGORY_LABELS[s]) return CATEGORY_LABELS[s];
  const t = s.replaceAll('_', ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

// Resume `nota_editorial` en una línea legible: "Zhuangzi, cap. 19", "Creación original"…
export const sourceLabel = (nota) => {
  const n = String(nota ?? '').trim();
  if (!n) return '';
  if (/^creaci[oó]n original/i.test(n)) return 'Creación original';
  if (/^basado en el marco act/i.test(n)) return 'Marco ACT · Hayes, Strosahl & Wilson';
  // El punto de una abreviatura (cf., cap.) no cierra la frase.
  const guarded = n.replace(/\b(cf|caps?|vv|trad)\.\s+/gi, '$1.\u0001');
  let s = guarded.split(';')[0].split(/\.\s+(?=[A-ZÁÉÍÓÚ¿¡«])/)[0].replaceAll('\u0001', ' ');
  s = s.replace(/«[^»]*»/g, '').replace(/\([^)]*[㐀-鿿][^)]*\)/g, '').replace(/[㐀-鿿]+/g, '');
  // Restos que dejan las citas y los caracteres retirados: "()", "(Xian, )", " ,", ": (", "de (Hundun)".
  s = s.replace(/[\s,:]+\)/g, ')').replace(/\(\s*\)/g, '').replace(/\bde\s+\(([^)]*)\)/g, 'de $1')
    .replace(/:\s*(?=[(,])/g, ' ').replace(/\s+([,:.])/g, '$1');
  s = s.replace(/\s{2,}/g, ' ').replace(/[\s:,.\-]+$/, '').trim();
  if (!s) return '';
  return s.length > 120 ? `${s.slice(0, 119).trimEnd()}…` : s;
};

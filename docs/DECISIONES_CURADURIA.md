# Decisiones de curaduría

## Duplicados (se conserva la versión más cercana al texto clásico)
| Eliminada | Se conserva | Motivo |
|---|---|---|
| TAO_0451 | TAO_0452 | Misma frase; 0452 tiene fuente: *Wumenguan* caso 37 (Zhaozhou, «庭前柏树子»). |
| TAO_0568 | TAO_0137 | Mismo caso (*Wumenguan* 7, «lava tu cuenco»). 0137 es la forma más fiel; recibe la interpretación y práctica de 0568. Linaje → zen. |
| TAO_0196 | TAO_0126 | Mismo pasaje (*Zhuangzi* cap. 2, el sueño de la mariposa). 0126 pasa a linaje taoismo, categoría `identidad` y cita a Zhuangzi (antes citaba ACT, que no corresponde). |

Criterio: las colecciones de koans (*Wumenguan*, *Biyan Lu*) fijan un caso por entrada; las variantes posteriores son comentarios, no casos distintos.

## Categorías unificadas (nombres de procesos ACT; Hayes, Strosahl & Wilson, 2012)
`self_como_contexto`, `observador` → `yo_contexto` · `direccion` → `valores` · `accion` → `accion_comprometida` · `lenguaje` → `lenguaje_y_realidad`.
No se unificaron `asimetria`, `ontologia`, `continuidad`, `control`, `evitacion_experiencial`, `autocuidado` ni `energia`: son nociones distintas, no sinónimos.

## Linaje "zen"
No se añadieron valores al catálogo (rompería filtros y el catálogo canónico). La distinción entre texto clásico y formulación moderna vive en `nota_editorial`: fuente concreta si es clásico, «Creación original (sin fuente)» si es construcción en estilo zen.

## Verificación
`npm run validate` corre en modo estricto (0 errores, 0 advertencias). `npm run validate:lenient` degrada los errores editoriales a advertencias; `validate:report` genera el JSON.


# Reestructura a 12 categorías (diciembre de 2026)

El mazo activo pasa de 414 a 376 cartas y de 62 a 12 categorías. `retiradas` (en `public/dataset_taoista.js`) conserva las 38 cartas que salen del sorteo: siguen visibles en guardadas, notas e historial de quien ya las tenía.

## Duplicados retirados
| Retirada | Se conserva |
|---|---|
| TAO_0440 | TAO_0123 |
| TAO_0437 | TAO_0058 |
| TAO_0445 | TAO_0425 |
| TAO_0428 | TAO_0427 |
| TAO_0429 | TAO_0430 |
| TAO_0479 | TAO_0431 |
| TAO_0473 | TAO_0471 |
| TAO_0492 | TAO_0493 |
| TAO_0497 | TAO_0498 |
| TAO_0499 | TAO_0498 |
| TAO_0477 | TAO_0570 |
| TAO_0572 | TAO_0570 |
| TAO_0054 | TAO_0029 y TAO_0031 |
| TAO_0074 | TAO_0304 |
| TAO_0555 | TAO_0556 |

## Variantes de «yo como contexto» retiradas
TAO_0206, TAO_0207, TAO_0208, TAO_0210, TAO_0211, TAO_0215, TAO_0216, TAO_0217, TAO_0218, TAO_0219, TAO_0221, TAO_0222, TAO_0256, TAO_0259, TAO_0261, TAO_0263, TAO_0264, TAO_0266, TAO_0267, TAO_0268, TAO_0269, TAO_0272, TAO_0273.

## Estándar editorial
- Interpretación: 2 oraciones y máximo 45 palabras (regla W406).
- Acción: una conducta realizable hoy en un máximo de 10 minutos.
- Comillas « »; Daodejing, Zhuangzi, Wumenguan, Mazu.
- W304 (palabras clave por proceso ACT) pasa a informativa: las categorías nuevas reúnen cartas ACT y contemplativas.

# Cierre en 350 cartas (v1.4.0)

Segundo recorte, de 376 a 350: creaciones originales o atribuciones sin localizar cuya idea ya cubre otra carta. `retiradas` conserva ahora 64 cartas.

| Retirada | Idea cubierta por |
|---|---|
| TAO_0432 | TAO_0114 |
| TAO_0478 | TAO_0004 |
| TAO_0481 | TAO_0039 |
| TAO_0556 | TAO_0026 |
| TAO_0558 | TAO_0573 |
| TAO_0559 | TAO_0029 |
| TAO_0561 | TAO_0031 |
| TAO_0562 | TAO_0111 |
| TAO_0563 | TAO_0433 |
| TAO_0564 | TAO_0455 |
| TAO_0565 | TAO_0377 |
| TAO_0463 | TAO_0540 |
| TAO_0541 | TAO_0137 |
| TAO_0543 | TAO_0455 |
| TAO_0571 | TAO_0452 |
| TAO_0576 | TAO_0125 |
| TAO_0577 | TAO_0502 |
| TAO_0423 | TAO_0426 y TAO_0116 |
| TAO_0466 | TAO_0447 |
| TAO_0468 | TAO_0192 |
| TAO_0569 | TAO_0137 |
| TAO_0472 | TAO_0427 |
| TAO_0490 | TAO_0324 |
| TAO_0579 | TAO_0038 |
| TAO_0244 | TAO_0027 |
| TAO_0566 | TAO_0285 |

## Orden de la carta del día

La carta diaria ya no sale de un hash de la fecha: ese cálculo daba casi siempre la carta siguiente del archivo (317 de 365 días en 2027), repetía categoría uno de cada tres días y dejaba 68 cartas sin aparecer en el año.
Ahora `src/daily.js` baraja el mazo con semilla fija y lo recorre completo: sin repeticiones en 350 días y sin dos días seguidos de la misma categoría. Si cambia el número de cartas, cambia el orden a partir de ese día.

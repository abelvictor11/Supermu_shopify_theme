# Bolsa y contador — verificación del 10 de diciembre de 2026

## Regla vigente de esta entrega

Sin unidades de mercancía: **0 bolsas**. Con mercancía:

```text
bolsas = max(2, min(ceil(subtotal_original / bloque), ceil(unidades / capacidad)))
```

Defaults: bloque COP 40.000, capacidad 2 unidades. No se suman dos bolsas
adicionales al resultado anterior. La bolsa no participa en valor ni unidades.
Se conserva el subtotal original, anterior a descuentos, y el precio del producto
de bolsa configurado; este ajuste no cambia precios ni descuentos del catálogo.

| Mercancía | Subtotal original COP | Bolsas |
|---|---:|---:|
| Vacío / solo bolsas | 0 | 0 |
| 1 unidad, incluso gratuita | 0–200.000 | 2 |
| 4 unidades | 160.000 | 2 |
| 5 unidades | 122.720 | 3 |
| 5 unidades | 80.000 | 2 |
| 5 unidades | 80.001 | 3 |
| 8 unidades | 160.000 | 4 |
| 13 unidades | 120.001 | 4 |

Parámetros numéricos no positivos o no finitos usan los defaults seguros.
El switch de desactivación sigue siendo respetado.

## Cambios de protección del tema

- Una sola sincronización compartida: sus consumidores esperan la misma promesa.
- Antes del pago normal se esperan las mutaciones `fetch` de mercancía pendientes
  y se relee el carrito desde Shopify, sin confiar en datos locales.
- Se verifica otra vez la cantidad después de cada escritura, con hasta tres
  correcciones, consolidando duplicados por sus claves sin modificar mercancía.
- Un error HTTP, respuesta inválida o configuración incompleta impide continuar
  mediante los controles normales del tema y muestra estado accesible/reintento.
- El reenvío del formulario conserva validación nativa y listeners de otras apps;
  no se usa `form.submit()` ni se saltan términos de compra.
- Las cantidades escritas pero aún no guardadas se persisten por clave de línea
  antes del cálculo. El POST de checkout no vuelve a mandar `updates[]` obsoletos.
- Peticiones propias y espera de mutaciones externas tienen un timeout de 10 s,
  para que un error de red no deje el pago bloqueado indefinidamente.
- `CartViewer.updateCounter()` es el único publicador del contador; reutiliza
  `PlasticBagCart.getMerchandiseCount()` y consulta nodos actuales del header,
  incluidas copias sticky/mobile insertadas después de inicializar el carrito.
- `CartData` valida HTTP y estructura antes de reemplazar datos válidos. Un error
  no convierte el carrito en vacío; lecturas antiguas no pisan respuestas nuevas.
- Instant Cart y la bolsa usan ese mismo publicador, no `item_count` con bolsas.
  Solo un carrito válido con `items: []` publica cero. Carrito y drawer explican
  el mínimo de dos bolsas.

## Evidencia y límites de la revisión

Staging consultado: `lavaquita33.myshopify.com`, tema
`Supermu_shopify_theme/staging`, ID 154139164923. Feature habilitada, bloque
COP 40.000. Producto `bolsa-plastica`, activo, variante 49281625391355,
precio COP 200, inventario no rastreado, disponible para venta.

Prueba del tema anterior en navegador: carrito inicialmente vacío; agregar un
ARROZ ROA 2500G de COP 10.500 añadió una bolsa de COP 200. Al eliminar el arroz,
se eliminó la bolsa. El carrito se devolvió a su estado vacío; no se creó pedido.
Esta prueba confirma la línea base, no el despliegue de esta rama.

El reporte del 10 de diciembre corresponde a producción, no a staging. Para
cinco unidades con subtotal original COP122.720 (COP122.920 incluía una bolsa
anterior de COP200), corresponden tres bolsas; el header debe seguir mostrando
cinco productos. Se reprodujo el contador cero con la versión publicada:
una respuesta HTTP400 se guardaba como carrito, sin `items`, y el contador la
interpretaba como vacío. Otros publicadores sumaban bolsas y provocaban saltos.

Pruebas: `npm test`, `node --test tests/cart-state-counter.test.js
tests/plastic-bag*.test.js`, `node --check` de los JS modificados y parseo de
ambos snippets. Los resultados exactos se registran en cada PR, porque las suites
de main y staging tienen diferentes pruebas ajenas a este ajuste.
Las pruebas ejecutan módulos reales y CartData/CartViewer con jsdom; simulan
HTTP y render de carrito. Incluyen corrección 1→3 y 16→3 bolsas, errores HTTP,
respuesta fuera de orden y contadores normal/sticky/mobile. No sustituyen QA
con el tema desplegado ni alteran el carrito de clientes en producción.

**No hay garantía de cobro obligatorio en servidor.** La consulta Admin de
`validations` en staging devolvió cero reglas. El tema no puede proteger acceso
directo a `/checkout`, pagos acelerados, JS desactivado ni clientes externos.
Una validación de Shopify/app debe imponer la misma fórmula para que el cargo
sea realmente ineludible. Ver documentación oficial:
[validación de carrito/checkout](https://shopify.dev/docs/apps/build/checkout/cart-checkout-validation).

## Compuerta de producción

No fusionar staging completo: `main` ya contiene la integración original de bolsa.
El arreglo de main va en una rama dedicada basada en main, conservando su
selector de producto, límites por tags, correcciones Liquid y ocultación de
productos Bolsa. No se copian configuraciones de tienda ni cambios ajenos de
calendario/header/cobertura desde staging.
Además, `.github/workflows/sync-staging.yml` fuerza la copia de `main` a staging
tras un push a main: coordinar esa promoción para no perder trabajo exclusivo de
staging. Este ajuste no modifica ese workflow.

Antes de aprobar producción:

1. Integrar el PR en staging y verificar en navegador mínimo 2, incremento a 3,
   reducción, duplicados y vaciado, tanto en carrito como en drawer/móvil.
2. Verificar error recuperable, reintento y compatibilidad con términos de compra.
3. Confirmar producto/variante, precio, publicación y descuentos en producción:
   los IDs de staging no deben copiarse a otra tienda.
4. Si se exige cargo ineludible, activar y probar validación en servidor, incluyendo
   acceso directo y pagos acelerados. Esta entrega de tema no cubre ese requisito.
5. Aprobar expresamente despliegue; no se publicó ni fusionó producción aquí.

Rollback: revertir el commit de esta entrega restaura el cálculo previo.
El switch existente permite desactivar la función, pero no elimina bolsas ya
presentes; no usarlo como limpieza automática de carritos.

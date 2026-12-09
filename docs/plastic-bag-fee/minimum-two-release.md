# Bolsa: mínimo de dos — verificación del 9 de diciembre de 2026

## Regla vigente de esta entrega

Sin unidades de mercancía: **0 bolsas**. Con mercancía:

```text
bolsas = max(2, min(ceil(subtotal_original / bloque), ceil(unidades / capacidad)))
```

Defaults: bloque COP 40.000, capacidad 4 unidades. No se suman dos bolsas
adicionales al resultado anterior. La bolsa no participa en valor ni unidades.
Se conserva el subtotal original, anterior a descuentos, y el precio del producto
de bolsa configurado; este ajuste no cambia precios ni descuentos del catálogo.

| Mercancía | Subtotal original COP | Bolsas |
|---|---:|---:|
| Vacío / solo bolsas | 0 | 0 |
| 1 unidad, incluso gratuita | 0–200.000 | 2 |
| 8 unidades | 80.000 | 2 |
| 9 unidades | 80.000 | 2 |
| 8 unidades | 80.001 | 2 |
| 9 unidades | 80.001 | 3 |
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
- Contador del header excluye bolsas. Carrito y drawer explican el mínimo.

## Evidencia y límites de la revisión

Staging consultado: `lavaquita33.myshopify.com`, tema
`Supermu_shopify_theme/staging`, ID 154139164923. Feature habilitada, bloque
COP 40.000. Producto `bolsa-plastica`, activo, variante 49281625391355,
precio COP 200, inventario no rastreado, disponible para venta.

Prueba del tema anterior en navegador: carrito inicialmente vacío; agregar un
ARROZ ROA 2500G de COP 10.500 añadió una bolsa de COP 200. Al eliminar el arroz,
se eliminó la bolsa. El carrito se devolvió a su estado vacío; no se creó pedido.
Esta prueba confirma la línea base, no el despliegue de esta rama.

Pruebas automatizadas: `node --test tests/plastic-bag*.test.js` (47 pruebas) y `npm test`
(185 pruebas aprobadas). Ambos módulos pasan `node --check`; los dos snippets
pasan parseo Liquid y `git diff --check` no detecta errores.
Las pruebas de sincronización ejecutan el script real y simulan únicamente la
frontera HTTP/cart viewer; no sustituyen QA con el tema desplegado.

**No hay garantía de cobro obligatorio en servidor.** La consulta Admin de
`validations` en staging devolvió cero reglas. El tema no puede proteger acceso
directo a `/checkout`, pagos acelerados, JS desactivado ni clientes externos.
Una validación de Shopify/app debe imponer la misma fórmula para que el cargo
sea realmente ineludible. Ver documentación oficial:
[validación de carrito/checkout](https://shopify.dev/docs/apps/build/checkout/cart-checkout-validation).

## Compuerta de producción

No fusionar staging completo: `main` no contiene todavía los módulos de bolsa
en el momento de esta revisión. Su promoción requiere un PR dedicado que incluya
la integración original (carga de assets, configuración, presentación y contador),
no únicamente estos dos JS ni cambios ajenos de calendario/header/cobertura.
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

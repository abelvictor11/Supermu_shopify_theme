const test = require('node:test');
const assert = require('node:assert/strict');
const Bag = require('../assets/plastic-bag-cart.js');

// Montos en centavos (COP × 100): bolsa 200 COP = 20000; bloque 40.000 COP = 4000000.
// unitsPerBag por defecto = 2 (1 bolsa por cada 2 unidades de mercancía).
const config = { enabled: true, productId: 99, variantId: 999, unitPrice: 20000, blockSize: 4000000, unitsPerBag: 2 };
const line = (productId, variantId, quantity, originalLinePrice) => ({
  product_id: productId, variant_id: variantId, quantity, original_line_price: originalLinePrice
});
const merch = (qty, olpCents) => line(1, 10, qty, olpCents);   // mercancía
const bag = (qty) => line(99, 999, qty, qty * 20000);          // bolsa

// ---- identificación / conteos ----
test('identifica la bolsa por variant id numérico (no por título)', () => {
  assert.equal(Bag.isBagItem(bag(2), config), true);
  assert.equal(Bag.isBagItem(merch(1, 20000), config), false);
});
test('identifica la bolsa aunque los ids lleguen como string', () => {
  assert.equal(Bag.isBagItem(line('1', '999', 1, 20000), config), true);
});
test('excluye la bolsa del contador de mercancía', () => {
  assert.equal(Bag.getMerchandiseCount([merch(3, 6000000), bag(2)], config), 3);
});
test('con la función desactivada, el contador suma todas las unidades', () => {
  const off = Object.assign({}, config, { enabled: false });
  assert.equal(Bag.getMerchandiseCount([merch(3, 6000000), bag(2)], off), 5);
});
test('subtotal elegible usa precios originales y excluye la bolsa', () => {
  assert.equal(Bag.getEligibleSubtotal([merch(1, 5000000), bag(7)], config), 5000000);
});

// ---- fórmula: max(2, min(ceil(valor/40k), ceil(uds/2))) ----
test('cantidad respeta mínimo de dos y crece solo por valor y unidades', () => {
  const cases = [
    [merch(1, 16000000), 2],   // mínimo, no 2 bolsas adicionales
    [merch(4, 16000000), 2],
    [merch(5, 16000000), 3],
    [merch(5, 12272000), 3],   // cinco productos de la captura, sin bolsa
    [merch(8, 16000000), 4],
    [merch(8, 21391000), 4],
    [merch(20, 8000000), 2],
    [merch(2, 2000000), 2],
    [merch(4, 8000000), 2],    // fronteras exactas
    [merch(5, 8000000), 2],    // unidades suficientes, valor insuficiente
    [merch(4, 8000100), 2],    // valor suficiente, unidades insuficientes
    [merch(5, 8000100), 3],
    [merch(12, 12000000), 3],
    [merch(13, 12000100), 4],
  ];
  for (const [item, exp] of cases) {
    assert.equal(Bag.getExpectedQuantity([item], config), exp, `caso ${item.quantity}u/${item.original_line_price}`);
  }
});
test('el tope por unidades evita que 1 producto caro pida muchas bolsas', () => {
  assert.equal(Bag.getExpectedQuantity([merch(1, 20000000)], config), 2);
});
test('carrito vacío => 0 bolsas', () => {
  assert.equal(Bag.getExpectedQuantity([], config), 0);
});
test('mercancía gratuita conserva el mínimo y una línea de cantidad cero no lo activa', () => {
  assert.equal(Bag.getExpectedQuantity([merch(1, 0)], config), 2);
  assert.equal(Bag.getExpectedQuantity([merch(0, 0), bag(2)], config), 0);
});
test('configuración numérica inválida usa los valores seguros de 40.000 COP y 2 unidades', () => {
  for (const invalid of [-1, 0, Infinity, 'incorrecto']) {
    const cfg = {...config, blockSize: invalid, unitsPerBag: invalid};
    assert.equal(Bag.getExpectedQuantity([merch(5, 16000000)], cfg), 3);
  }
});
test('cualquier carrito con mercancía lleva al menos 2 bolsas (incluso < $40k)', () => {
  assert.equal(Bag.getExpectedQuantity([merch(1, 100)], config), 2);
  assert.equal(Bag.getExpectedQuantity([merch(2, 2000000)], config), 2);
});
test('la bolsa se excluye del cálculo (valor y unidades)', () => {
  // 8u mercancía $160k + 7 bolsas: min(valor 4, ⌈8/2⌉=4) = 4
  assert.equal(Bag.getExpectedQuantity([merch(8, 16000000), bag(7)], config), 4);
});
test('unitsPerBag configurable', () => {
  const cfg4 = Object.assign({}, config, { unitsPerBag: 4 });
  // 8u $160k con 1 bolsa por cada 4 uds: valor 4, ⌈8/4⌉=2 => 2
  assert.equal(Bag.getExpectedQuantity([merch(8, 16000000)], cfg4), 2);
});

// ---- getBagState ----
test('getBagState válido: 8u $60k con 2 bolsas en 1 línea', () => {
  assert.deepEqual(Bag.getBagState([merch(8, 6000000), bag(2)], config),
    { expected: 2, actual: 2, lines: 1, valid: true });
});
test('getBagState detecta líneas de bolsa duplicadas', () => {
  assert.deepEqual(Bag.getBagState([merch(8, 6000000), bag(1), bag(1)], config),
    { expected: 2, actual: 2, lines: 2, valid: false });
});

// ---- getSyncAction ----
test('sync: carrito vacío => none', () => {
  assert.deepEqual(Bag.getSyncAction([], config), { op: 'none', quantity: 0 });
});
test('sync: mercancía sin bolsa => add', () => {
  assert.deepEqual(Bag.getSyncAction([merch(8, 6000000)], config), { op: 'add', quantity: 2 });
});
test('sync: bolsa con cantidad incorrecta => update', () => {
  assert.deepEqual(Bag.getSyncAction([merch(8, 6000000), bag(1)], config), { op: 'update', quantity: 2 });
});
test('sync: solo quedaba la bolsa => remove', () => {
  assert.deepEqual(Bag.getSyncAction([bag(3)], config), { op: 'remove', quantity: 0 });
});
test('sync: cantidad ya correcta => none', () => {
  assert.deepEqual(Bag.getSyncAction([merch(8, 6000000), bag(2)], config), { op: 'none', quantity: 2 });
});
test('sync: líneas duplicadas => reset', () => {
  assert.deepEqual(Bag.getSyncAction([merch(8, 6000000), bag(1), bag(1)], config), { op: 'reset', quantity: 2 });
});
test('sync: función desactivada => none', () => {
  const off = Object.assign({}, config, { enabled: false });
  assert.deepEqual(Bag.getSyncAction([merch(8, 6000000)], off), { op: 'none', quantity: 0 });
});

test('6 productos grandes: tope por unidades = ⌈6/2⌉ = 3', () => {
  const items = Array.from({ length: 6 }, (_, i) => line(i + 1, i + 10, 1, 10000000));
  items.push(line(99, 999, 3, 60000));
  // valor ⌈60000000/4000000⌉=15, unidades ⌈6/2⌉=3 => 3
  assert.deepEqual(Bag.getSyncAction(items, config), { op: 'none', quantity: 3 });
});
test('16 productos grandes y 15 bolsas existentes: tope por unidades = ⌈16/2⌉ = 8', () => {
  const items = Array.from({ length: 16 }, (_, i) => line(i + 1, i + 10, 1, 10000000));
  items.push(line(99, 999, 15, 300000));
  assert.deepEqual(Bag.getSyncAction(items, config), { op: 'update', quantity: 8 });
});
test('al disminuir la mercancía se reducen las bolsas', () => {
  assert.deepEqual(Bag.getSyncAction([line(1, 10, 1, 4000000), line(99, 999, 40, 800000)], config), { op: 'update', quantity: 2 });
});

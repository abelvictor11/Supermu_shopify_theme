const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const Bag = require('../assets/plastic-bag-cart');
const cartController = require('./helpers/cart-controller-fixture');
const code = fs.readFileSync(require.resolve('../assets/plastic-bag-sync.js'), 'utf8');
const merch = (quantity = 1, price = 1000000) => ({product_id: 1, variant_id: 10, key: 'merch', quantity, original_line_price: price});
const bag = (quantity, key = 'bag') => ({product_id: 99, variant_id: 999, key, quantity, original_line_price: quantity * 20000});
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(items, options = {}) {
  const dom = new JSDOM('<form action="/es/cart" method="post"><button name="checkout">Pagar</button></form><a href="/es/checkout">Pagar</a><span data-js-cart-count-mobile></span>', {url: 'https://shop.test/es/cart', runScripts: 'outside-only'});
  const w = dom.window;
  if (options.onWindow) options.onWindow(w);
  if (options.fastTimeout) {
    const setTimeout = w.setTimeout.bind(w);
    w.setTimeout = (fn, delay) => setTimeout(fn, delay === 10000 ? 5 : delay);
  }
  let current = structuredClone(items), mutationHook = options.mutationHook;
  const writes = [], errors = [], navigations = [], submissions = [];
  w.console.error = (...args) => errors.push(args);
  w.PlasticBagCart = Bag;
  w.theme = {routes:{cart_url:'/es/cart'},strings:{header:{cart_count_desktop:'Carro ({{ count }})'}},plasticBag: {enabled: true, variantId: 999, productId: 99, blockSize: 4000000, unitsPerBag: 2, ...options.config}};
  w.theme.Cart = cartController(w);
  w.theme.Cart.updateCart = function () {
      if (options.stallRender) return new Promise(() => {});
      if (options.replaceForm) {
        const form = w.document.querySelector('form');
        form.replaceWith(form.cloneNode(true));
      }
      return Promise.resolve();
  };
  w.fetch = async (url, init = {}) => {
    const path = new URL(typeof url === 'string' ? url : url.url, w.location.href).pathname;
    if (path === '/es/cart.js') return {ok: true, json: async () => options.invalidCart ? {status: 500} : ({items: structuredClone(current)})};
    const payload = JSON.parse(init.body);
    writes.push({path, payload});
    if (options.stallWrites) return new Promise((resolve, reject) => {
      if (init.signal) init.signal.addEventListener('abort', () => reject(new Error('Timeout')));
    });
    if (mutationHook) await mutationHook(path, payload);
    if (options.failWrites) return {ok: false, status: 422, text: async () => 'No disponible'};
    if (path.endsWith('/add.js')) {
      for (const item of payload.items) {
        if (String(item.id) === '999') {
          const existing = current.find(item => item.key === 'bag');
          if (existing) existing.quantity += item.quantity;
          else current.push(bag(item.quantity));
        } else current.push(merch(item.quantity, item.quantity * 1000000));
      }
    } else if (path.endsWith('/change.js')) {
      const item = current.find(item => item.key === payload.id);
      if (item) {item.original_line_price = item.original_line_price / item.quantity * payload.quantity; item.quantity = payload.quantity;}
      current = current.filter(item => item.quantity > 0);
    } else if (path.endsWith('/update.js')) {
      for (const [key, qty] of Object.entries(payload.updates)) {
        const item = current.find(item => item.key === key);
        if (item) {item.original_line_price = item.original_line_price / item.quantity * qty; item.quantity = qty;}
      }
      current = current.filter(item => item.quantity > 0);
    } else if (path.endsWith('/clear.js')) current = [];
    return {ok: true, json: async () => ({items: structuredClone(current)})};
  };
  // Observe the real public form submission, never enter a payment flow.
  w.document.addEventListener('submit', event => {if (!event.defaultPrevented) {
    navigations.push('checkout');
    submissions.push(Array.from(new w.FormData(event.target).entries()));
    event.preventDefault();
  }});
  w.eval(code);
  await tick();
  await w.PlasticBagSync?.reconcile();
  return {dom, w, writes, errors, navigations, submissions, items: () => current, hook: fn => {mutationHook = fn;}, checkout() {
    const form = w.document.querySelector('form');
    return form.dispatchEvent(new w.SubmitEvent('submit', {bubbles: true, cancelable: true, submitter: form.querySelector('[name="checkout"]')}));
  }};
}

test('sync agrega dos bolsas, usa ruta localizada y excluye bolsas del contador', async () => {
  const f = await fixture([merch()]);
  try {
    assert.equal(Bag.getBagState(f.items(), f.w.theme.plasticBag).valid, true);
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 2);
    assert.equal(f.writes[0].path, '/es/cart/add.js');
    assert.equal(f.w.document.querySelector('[data-js-cart-count-mobile]').textContent, '1');
  } finally {f.dom.window.close();}
});

test('checkout conserva la bolsa pero no avanza si falla la verificación de bodega', async () => {
  let stockOK = false;
  const f = await fixture([merch(), bag(2)], {
    onWindow(w) { w.StoreLocationStock = { checkoutAllowed: async () => stockOK }; },
  });
  try {
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 2);
    stockOK = true;
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 1);
  } finally { f.dom.window.close(); }
});

test('llamadas concurrentes esperan la misma sincronización, sin resolver antes de Shopify', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    f.items().find(item => item.variant_id === 999).quantity = 1;
    let release;
    f.hook(() => new Promise(resolve => {release = resolve;}));
    const first = f.w.PlasticBagSync.reconcile();
    await tick();
    let finished = false;
    const second = f.w.PlasticBagSync.reconcile().then(() => {finished = true;});
    await tick();
    assert.equal(finished, false);
    release();
    await Promise.all([first, second]);
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 2);
  } finally {f.dom.window.close();}
});

for (const previousBags of [1, 16]) {
  test(`cinco productos por COP122.720 corrigen ${previousBags} bolsas a tres sin alterar el contador`, async () => {
    const f = await fixture([merch(5, 12272000), bag(previousBags)]);
    try {
      assert.equal(f.items().find(item => item.variant_id === 999).quantity, 3);
      assert.equal(f.items().find(item => item.variant_id === 10).quantity, 5);
      assert.equal(f.w.document.querySelector('[data-js-cart-count-mobile]').textContent, '5');
      assert.equal(await f.w.PlasticBagSync.reconcile(), true);
    } finally { f.dom.window.close(); }
  });
}

test('si Shopify rechaza corregir bolsas conserva cinco productos en el header y bloquea checkout', async () => {
  const f = await fixture([merch(5, 12272000), bag(1)], {failWrites: true});
  try {
    assert.equal(f.w.document.querySelector('[data-js-cart-count-mobile]').textContent, '5');
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
    assert.equal(f.w.document.querySelector('[data-js-cart-count-mobile]').textContent, '5');
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 1);
  } finally { f.dom.window.close(); }
});

test('checkout no valida una caché vieja cuando otra lectura se adelanta a su verificación', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    f.items()[0].quantity = 13;
    f.items()[0].original_line_price = 13000000;
    const fetch = f.w.fetch;
    const reads = [];
    f.w.fetch = (url, init) => String(url).endsWith('/cart.js') && reads.length < 2
      ? new Promise(resolve => reads.push(resolve)) : fetch(url, init);
    f.checkout();
    await tick();
    const background = f.w.theme.Cart.updateData();
    assert.equal(reads.length, 2);
    reads[0]({ok:true, json:async()=>({items:structuredClone(f.items())})});
    await tick();
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 4);
    assert.equal(f.navigations.length, 1);
    reads[1]({ok:true, json:async()=>({items:[merch(), bag(2)]})});
    await background;
    assert.equal(f.w.document.querySelector('[data-js-cart-count-mobile]').textContent, '13');
  } finally {f.dom.window.close();}
});

test('error al agregar bolsa bloquea submit y ofrece un estado accesible para reintentar', async () => {
  const f = await fixture([merch()], {failWrites: true});
  try {
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
    const status = f.w.document.querySelector('[data-plastic-bag-status]');
    assert.ok(status);
    assert.match(status.textContent, /No pudimos/);
    assert.equal(status.getAttribute('role'), 'status');
  } finally {f.dom.window.close();}
});

test('checkout válido vuelve a emitir submit para respetar otros validadores', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    f.checkout();
    assert.equal(f.navigations.length, 0);
    await tick();
    assert.equal(f.navigations.length, 1);
  } finally {f.dom.window.close();}
});

test('checkout espera una mutación de mercancía pendiente antes de calcular', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    let release;
    f.hook(path => path.endsWith('/add.js') ? new Promise(resolve => {release = resolve;}) : undefined);
    const mutation = f.w.fetch('/es/cart/add.js', {method: 'POST', body: JSON.stringify({items: [{id: 10, quantity: 12}]})});
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
    release();
    await mutation;
    await tick();
    assert.equal(Bag.getBagState(f.items(), f.w.theme.plasticBag).expected, 4);
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 4);
    assert.equal(f.navigations.length, 1);
  } finally {f.dom.window.close();}
});

test('limpia bolsas duplicadas sin tocar propiedades ni cantidades de mercancía', async () => {
  const f = await fixture([{...merch(), properties: {unidad: 'kg'}}, bag(1, 'bag:a'), bag(5, 'bag:b')]);
  try {
    assert.equal(f.items().filter(item => item.variant_id === 999).length, 1);
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 2);
    assert.deepEqual(f.items().find(item => item.variant_id === 10).properties, {unidad: 'kg'});
  } finally {f.dom.window.close();}
});

test('bolsa sola se elimina; carrito vacío no genera cobro', async () => {
  for (const items of [[bag(2)], []]) {
    const f = await fixture(items);
    try {assert.equal(f.items().length, 0);} finally {f.dom.window.close();}
  }
});

test('función desactivada no intercepta checkout ni cambia el carrito', async () => {
  const f = await fixture([merch()], {config: {enabled: false}});
  try {
    f.checkout();
    assert.equal(f.navigations.length, 1);
    assert.equal(f.writes.length, 0);
  } finally {f.dom.window.close();}
});

test('sin variante configurada no permite checkout silenciosamente', async () => {
  const f = await fixture([merch()], {config: {variantId: 0}});
  try {
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
    assert.match(f.w.document.querySelector('[data-plastic-bag-status]').textContent, /No pudimos/);
  } finally {f.dom.window.close();}
});

test('una respuesta sin items no se trata como un carrito vacío válido', async () => {
  const f = await fixture([merch()], {invalidCart: true});
  try {
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
  } finally {f.dom.window.close();}
});

test('dos intentos de checkout mientras se valida solo reenvían una vez', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    f.checkout();
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 1);
  } finally {f.dom.window.close();}
});

test('el checkbox de términos de otra app sigue pudiendo impedir checkout', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    let checked = 0;
    f.w.document.querySelector('form').addEventListener('submit', event => {checked++; event.preventDefault();});
    f.checkout();
    await tick();
    assert.equal(checked, 1);
    assert.equal(f.navigations.length, 0);
  } finally {f.dom.window.close();}
});

test('petición de bolsa sin respuesta termina en error recuperable, no espera infinita', async () => {
  let window;
  try {
    const f = await Promise.race([
      fixture([merch()], {stallWrites: true, fastTimeout: true, onWindow: w => {window = w;}}),
      new Promise((resolve, reject) => setTimeout(() => reject(new Error('Sincronización no termina')), 150))
    ]);
    assert.match(f.w.document.querySelector('[data-plastic-bag-status]').textContent, /No pudimos/);
  } finally {window?.close();}
});

test('Pagar guarda la cantidad escrita en el formulario antes de calcular bolsas', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    const input = f.w.document.createElement('input');
    input.name = 'updates[]'; input.value = '13'; input.dataset.cartLineKey = 'merch';
    f.w.document.querySelector('form').append(input);
    f.checkout();
    await tick();
    assert.equal(f.items().find(item => item.variant_id === 10).quantity, 13);
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 4);
    assert.equal(f.navigations.length, 1);
    assert.equal(f.submissions[0].some(([name]) => name === 'updates[]'), false, 'POST no debe sobrescribir cantidades verificadas');
    assert.equal(input.disabled, false, 'si otro validador cancela, el input sigue editable');
  } finally {f.dom.window.close();}
});

test('cantidad vacía no elimina mercancía ni deja pagar', async () => {
  const f = await fixture([merch(), bag(2)]);
  try {
    const input = f.w.document.createElement('input');
    input.name = 'updates[]'; input.value = ''; input.dataset.cartLineKey = 'merch';
    f.w.document.querySelector('form').append(input);
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
    assert.equal(f.items().find(item => item.variant_id === 10).quantity, 1);
  } finally {f.dom.window.close();}
});

test('si Shopify rechaza una cantidad por stock no permite checkout con el valor anterior', async () => {
  const f = await fixture([merch(), bag(2)], {failWrites: true});
  try {
    const input = f.w.document.createElement('input');
    input.name = 'updates[]'; input.value = '13'; input.dataset.cartLineKey = 'merch';
    f.w.document.querySelector('form').append(input);
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 0);
    assert.equal(f.items().find(item => item.variant_id === 10).quantity, 1);
  } finally {f.dom.window.close();}
});

test('enlaces de pago respetan los validadores click de otras apps', async () => {
  for (const href of ['/es/checkout', '/es/checkout?discount=NAVIDAD', '/es/checkout/']) {
    const f = await fixture([merch(), bag(2)]);
    try {
      const link = f.w.document.querySelector('a');
      link.href = href;
      let validations = 0;
      link.addEventListener('click', event => {validations++; event.preventDefault();});
      link.click();
      assert.equal(validations, 0, 'primero espera la verificación');
      await tick();
      assert.equal(validations, 1);
    } finally {f.dom.window.close();}
  }
});

test('tras error se puede reintentar, corregir bolsas y luego pagar', async () => {
  const options = {failWrites: true};
  const f = await fixture([merch()], options);
  try {
    assert.equal(f.items().filter(item => item.variant_id === 999).length, 0);
    options.failWrites = false;
    f.w.document.querySelector('[data-plastic-bag-status] button').click();
    await tick();
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 2);
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 1);
  } finally {f.dom.window.close();}
});

test('mutación externa sin respuesta libera el intento de checkout con mensaje, sin pagar', async () => {
  const f = await fixture([merch(), bag(2)], {fastTimeout: true});
  try {
    let release;
    f.hook(() => new Promise(resolve => {release = resolve;}));
    const mutation = f.w.fetch('/es/cart/add.js', {method: 'POST', body: JSON.stringify({items: [{id: 10, quantity: 1}]})});
    f.checkout();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.navigations.length, 0);
    assert.match(f.w.document.querySelector('[data-plastic-bag-status]').textContent, /No pudimos/);
    release();
    await mutation;
    f.hook(null);
    f.checkout();
    await tick();
    assert.equal(f.navigations.length, 1);
  } finally {f.dom.window.close();}
});

test('checkout conserva validadores ligados al formulario aunque haya cantidades escritas', async () => {
  const f = await fixture([merch(), bag(2)], {replaceForm: true});
  try {
    const form = f.w.document.querySelector('form');
    const input = f.w.document.createElement('input');
    input.name = 'updates[]'; input.value = '13'; input.dataset.cartLineKey = 'merch';
    form.append(input);
    let validations = 0;
    form.addEventListener('submit', event => {validations++; event.preventDefault();});
    f.checkout();
    await tick();
    assert.equal(validations, 1);
    assert.equal(f.navigations.length, 0);
  } finally {f.dom.window.close();}
});

test('render de carrito colgado termina en error recuperable', async () => {
  let window;
  try {
    const f = await Promise.race([
      fixture([merch()], {stallRender: true, fastTimeout: true, onWindow: w => {window = w;}}),
      new Promise((resolve, reject) => setTimeout(() => reject(new Error('Render no termina')), 150))
    ]);
    assert.match(f.w.document.querySelector('[data-plastic-bag-status]').textContent, /No pudimos/);
  } finally {window?.close();}
});

test('drawer persiste la cantidad visible y no la copia mobile/desktop oculta', async () => {
  const { Liquid } = require('liquidjs');
  const source = fs.readFileSync(require.resolve('../snippets/product-cart.liquid'), 'utf8');
  // Render the real quantity controls, including the server-emitted line key.
  const inputs = source.match(/<input[^>]*name="updates\[\]"[^>]*>/g);
  assert.equal(inputs.length, 2);
  const engine = new Liquid();
  const html = inputs.map(input => engine.parseAndRenderSync(input, {
    item: {key: 'merch'}, quantity: 1, cart_limits_enabled: false
  }));
  const f = await fixture([merch(), bag(2)]);
  try {
    const form = f.w.document.querySelector('form');
    const visible = f.w.document.createElement('div'); visible.innerHTML = html[0];
    visible.querySelector('input').value = '13';
    const hidden = f.w.document.createElement('div'); hidden.style.display = 'none'; hidden.innerHTML = html[1];
    form.append(visible, hidden);
    f.checkout();
    await tick();
    assert.equal(f.items().find(item => item.variant_id === 10).quantity, 13);
    assert.equal(f.items().find(item => item.variant_id === 999).quantity, 4);
    assert.equal(f.navigations.length, 1);
  } finally {f.dom.window.close();}
});

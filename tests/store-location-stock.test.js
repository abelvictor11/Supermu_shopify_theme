const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { Liquid } = require('liquidjs');

const asset = join(__dirname, '../assets/store-location-stock.js');
const stock = (id, quantityAvailable) => ({
  location: { id: 'gid://shopify/Location/' + id }, quantityAvailable, available: true,
});
const fixtures = {
  100: [stock('11', 2), stock('22', 0)],
  200: [stock('11', 10), stock('22', 4)],
};

function setup(t, options = {}) {
  const { window: win } = new JSDOM(`<!doctype html>
    <script data-location-stock-token="test-token" data-location-stock-bag-handle="bolsa"></script>
    <product-item data-product-variant-id="100">
      <div class="acciones" data-variant-id="100"><button data-action="add-to-cart-instant">Agregar</button>
        <div><input type="number" name="quantity" value="1" min="1" max="5"><button data-control="+">+</button></div>
      </div>
    </product-item>
    <div data-js-product data-product-variant-id="100"><form action="/cart/add">
      <input type="hidden" name="id" value="100"><input type="number" name="quantity" value="1" min="1" max="5">
      <button name="add" data-js-product-button-add-to-cart>Añadir</button>
    </form></div>
    <form action="/cart">
      <div data-location-stock-line="a"><input name="updates[]" data-cart-line-key="a" type="number" value="1"><a href="/cart/change?line=1&amp;quantity=0">Eliminar</a></div>
      <div data-location-stock-line="b"><input name="updates[]" data-cart-line-key="b" type="number" value="1"><a href="/cart/change?line=2&amp;quantity=0">Eliminar</a></div>
      <button name="checkout">Pagar</button>
    </form>`, { url: 'https://lavaquita33.myshopify.com/cart', runScripts: 'outside-only' });
  t.after(() => win.close());
  const d = win.document;
  const $ = (selector) => d.querySelector(selector);
  let lines = options.items || [];
  const line = (id, quantity, key, handle = 'producto') => ({ variant_id: id, quantity, key, handle });
  const checkouts = [];
  const inventoryRequests = [];
  win.localStorage.setItem('walmart_selected_location', '11');
  win.fetch = async (url, init) => {
    const path = new URL(url, win.location.href).pathname;
    if (path === '/cart.js') return { ok: true, json: async () => ({items: lines}) };
    assert.equal(path, '/api/2026-10/graphql.json');
    const { variables } = JSON.parse(init.body);
    inventoryRequests.push(variables.ids);
    if (options.failInventory) throw new Error('offline');
    const nodes = variables.ids.map((id) => {
      const rows = fixtures[id.split('/').at(-1)];
      return rows ? { id, storeAvailability: { nodes: rows, pageInfo: {hasNextPage: false} } } : null;
    });
    return {ok: true, json: async () => ({data: {nodes}})};
  };
  const checkout = $('button[name="checkout"]');
  checkout.form.addEventListener('submit', (event) => {
    event.preventDefault();
    checkouts.push(event.submitter);
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 55));
  const choose = async (id, name) => {
    win.localStorage.setItem('walmart_selected_location', id);
    win.dispatchEvent(new win.CustomEvent('storeSelected', {detail: { locationId: id, store: { name } }}));
    await settle();
  };
  const tryCheckout = async () => { checkout.form.requestSubmit(checkout); await settle(); };
  if (existsSync(asset)) win.eval(readFileSync(asset, 'utf8'));
  const setCart = (value) => {
    lines = value;
    d.querySelectorAll('[data-location-stock-line]').forEach((row) => {
      const item = lines.find(({key}) => key === row.dataset.locationStockLine);
      if (item) row.querySelector('input').value = item.quantity;
      else row.remove();
    });
  };
  return { $, win, settle, choose, line, tryCheckout, checkouts, inventoryRequests, setCart };
}

test('the collection and PDP disable purchase at the latest warehouse even when pickup is available', async (t) => {
  const f = setup(t);
  await f.choose('11', 'Intermedia');
  assert.equal(f.$('[data-action="add-to-cart-instant"]').disabled, false);
  assert.equal(f.$('form[action="/cart/add"] [name="quantity"]').max, '2');
  await f.choose('22', 'Sabaneta');
  assert.equal(f.$('[data-action="add-to-cart-instant"]').disabled, true);
  assert.equal(f.$('[data-js-product-button-add-to-cart]').disabled, true);
  assert.match(f.$('product-item').textContent, /Sin stock.*Sabaneta/i);
  await f.choose('11', 'Intermedia');
  assert.equal(f.$('[data-js-product-button-add-to-cart]').disabled, false);
});

test('changing warehouse keeps invalid cart lines visible and blocks normal checkout until removed', async (t) => {
  const f = setup(t);
  f.setCart([f.line(100, 1, 'a'), f.line(200, 1, 'b'), f.line(999, 2, 'c', 'bolsa')]);
  await f.choose('22', 'Sabaneta');
  const item = f.$('[data-location-stock-line="a"]');
  assert.equal(item.querySelector('input').value, '1');
  assert.match(item.textContent, /Sin stock.*Sabaneta/i);
  assert.ok(item.querySelector('a'));
  await f.tryCheckout();
  assert.equal(f.checkouts.length, 0);
  f.setCart([f.line(200, 1, 'b'), f.line(999, 2, 'c', 'bolsa')]);
  await f.tryCheckout();
  assert.equal(f.checkouts.length, 1);
});

test('checkout checks combined quantities for the same variant across split lines', async (t) => {
  const f = setup(t);
  f.setCart([f.line(200, 3, 'a'), f.line(200, 2, 'b')]);
  await f.choose('22', 'Sabaneta');
  await f.tryCheckout();
  assert.equal(f.checkouts.length, 0);
  assert.match(f.$('[data-location-stock-line="a"]').textContent, /4.*Sabaneta/i);
});

test('failed stock reads do not become unlimited stock for cards or checkout', async (t) => {
  const f = setup(t, { failInventory: true });
  f.setCart([f.line(100, 1, 'a')]);
  await f.choose('22', 'Sabaneta');
  assert.equal(f.$('[data-action="add-to-cart-instant"]').disabled, true);
  await f.tryCheckout();
  assert.equal(f.checkouts.length, 0);
});

test('typing a quantity in an existing collection card cannot raise it in a warehouse with no stock', async (t) => {
  const f = setup(t);
  f.setCart([f.line(100, 1, 'a')]);
  await f.choose('22', 'Sabaneta');
  const input = f.$('.acciones input');
  let dispatched = false;
  input.addEventListener('change', () => { dispatched = true; });
  input.value = '3';
  input.dispatchEvent(new f.win.Event('change', { bubbles: true, cancelable: true }));
  assert.equal(input.value, '1');
  assert.equal(dispatched, false);
});

test('the rendered header includes the inventory script only on staging and only when configured', async () => {
  const source = readFileSync(join(__dirname, '../sections/header.liquid'), 'utf8');
  const end = source.indexOf('{% schema %}');
  const integration = source.slice(source.lastIndexOf('{%- if shop.permanent_domain', end), end);
  const engine = new Liquid();
  engine.registerFilter('asset_url', (file) => '/assets/' + file);
  const render = (host, token, storeToken) => engine.parseAndRender(integration, {
    shop: { permanent_domain: host, metafields: { custom: {
      staging_location_stock_public_token: { value: storeToken },
    } } },
    section: { settings: { staging_location_stock_public_token: token } },
    settings: { plastic_bag_fee_enabled: true },
  });
  const configured = await render('lavaquita33.myshopify.com', 'fixture-token');
  assert.match(configured, /src="\/assets\/store-location-stock\.js"/);
  assert.match(configured, /data-location-stock-bag-handle="bolsa-plastica"/);
  assert.equal((await render('lavaquita33.myshopify.com', '')).trim(), '');
  assert.equal((await render('supervaquitacol-2.myshopify.com', 'fixture-token')).trim(), '');
  assert.match(await render('lavaquita33.myshopify.com', '', 'shop-config-token'), /data-location-stock-token="shop-config-token"/);
  assert.equal((await render('supervaquitacol-2.myshopify.com', '', 'shop-config-token')).trim(), '');
});

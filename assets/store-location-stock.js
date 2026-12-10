(() => {
  'use strict';

  const script = document.querySelector('script[data-location-stock-token]');
  if (!script?.dataset.locationStockToken) return;

  const surfaces = '.acciones[data-variant-id], form[action$="/cart/add"]:not(.installment)';
  const addButtons = '[data-action="add-to-cart-instant"], [data-js-product-button-add-to-cart]';
  const lineSelector = '[data-location-stock-line]';
  const locationKey = 'walmart_selected_location';
  const storeKey = 'walmart_selected_store';
  const bagHandle = script.dataset.locationStockBagHandle;
  const inventoryQuery = `query WarehouseStock($ids: [ID!]!) {
    nodes(ids: $ids) { ... on ProductVariant { id storeAvailability(first: 20) {
      nodes { location { id } quantityAvailable }
    } } }
  }`;
  const stockByVariant = new Map();
  const limits = new WeakMap();
  const checkoutReplays = new WeakSet();
  const cartEvents = ['cart:updated', 'theme:cart::added', 'theme:cart::removed', 'theme:cart::quantity-changed'];
  let location = '';
  let locationName = '';
  let selectionVersion = 0;
  let renderVersion = 0;
  let mutationVersion = 0;
  let snapshot = null;
  let timer = null;
  let checkingOut = false;

  function selection() {
    try {
      const id = localStorage.getItem(locationKey) || '';
      const store = JSON.parse(localStorage.getItem(storeKey) || 'null');
      return { id, name: store?.name || '' };
    } catch (_) {
      return { id: '', name: '' };
    }
  }

  function storefrontId(kind, value) {
    return String(value || '').match(new RegExp(`^(?:gid://shopify/${kind}/)?(\\d+)$`))?.[1] || '';
  }

  function variantOf(surface) {
    const value = surface.querySelector('[name="id"], [data-js-product-variant-input]')?.value;
    const product = surface.closest('[data-product-variant-id]');
    return storefrontId('ProductVariant', (surface.matches('form') ? value : product?.dataset.productVariantId) ||
      surface.dataset.variantId || product?.dataset.productVariantId);
  }

  function notice(container, text) {
    if (!container) return;
    let label = container.querySelector(':scope > [data-location-stock-status]');
    if (!label && text) {
      label = document.createElement('p');
      label.dataset.locationStockStatus = '';
      label.className = 'small mt-5 mb-0';
      label.setAttribute('role', 'status');
      container.append(label);
    }
    if (label) {
      if (label.textContent !== text) label.textContent = text;
      label.hidden = !text;
    }
  }

  function lock(button, blocked) {
    if (blocked && !button.disabled) {
      button.dataset.locationStockLock = '';
      button.disabled = true;
    } else if (!blocked && button.hasAttribute('data-location-stock-lock')) {
      delete button.dataset.locationStockLock;
      if (button.dataset.buttonStatus !== 'sold-out') button.disabled = false;
    }
  }

  function setLimit(input, quantity) {
    const before = input.getAttribute('max');
    let saved = limits.get(input);
    if (!saved || before !== saved.applied) {
      saved = { base: before, applied: before };
      limits.set(input, saved);
    }
    const original = saved.base;
    saved.applied = Number.isSafeInteger(quantity) && quantity > 0
      ? String(Math.min(quantity, original === null || original === '' ? Infinity : Number(original) || quantity))
      : original;
    if (saved.applied === null) input.removeAttribute('max');
    else if (saved.applied !== before) input.max = saved.applied;
  }

  function warehouse() {
    return locationName || 'la tienda seleccionada';
  }

  function describe(quantity, wanted) {
    if (quantity === null || quantity === undefined) return `No pudimos verificar el stock en ${warehouse()}.`;
    if (quantity === 0) return `Sin stock en ${warehouse()}.`;
    return wanted > quantity ? `Disponible: ${quantity} en ${warehouse()}. Ajusta la cantidad para continuar.` : '';
  }

  function productControls() {
    document.querySelectorAll(surfaces).forEach((surface) => {
      const id = variantOf(surface);
      if (!id) return;
      const quantity = stockByVariant.get(id)?.quantity;
      const inCart = snapshot?.totals.get(id) || 0;
      const remaining = Number.isSafeInteger(quantity) ? Math.max(0, quantity - inCart) : null;
      const isForm = surface.matches('form');
      const buttons = [...surface.querySelectorAll(addButtons)];
      if (isForm && surface.querySelector('[data-js-trigger-id="add-to-cart"]')) {
        buttons.push(...document.querySelectorAll('[data-js-product-clone="footbar"] [data-js-button-add-to-cart-clone]'));
      }
      buttons.forEach((button) => lock(button, Boolean(location && button.dataset.buttonStatus !== 'select' && !remaining)));
      surface.querySelectorAll('input[type="number"][name="quantity"]').forEach((input) => {
        setLimit(input, location ? (isForm ? remaining : quantity) : null);
      });
      const message = !location ? '' : quantity === undefined
        ? `Verificando stock en ${warehouse()}…`
        : describe(quantity, 0) || (remaining === 0 ? `Ya tienes el máximo disponible en ${warehouse()}.` : '');
      notice(surface, message);
    });
  }

  function merchandise(item) {
    return !(bagHandle && item.handle === bagHandle) && !item.gift_card && item.requires_shipping !== false;
  }

  async function quantities(ids, selected, fresh) {
    const now = Date.now();
    const found = new Map();
    const missing = [...new Set(ids.filter(Boolean))].filter((id) => {
      const cached = stockByVariant.get(id);
      if (fresh || !cached || cached.until <= now) return true;
      found.set(id, cached.quantity);
      return false;
    });
    const batches = [];
    for (let offset = 0; offset < missing.length; offset += 30) batches.push(missing.slice(offset, offset + 30));
    for (const batch of batches) {
      const response = await fetch('/api/2026-10/graphql.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': script.dataset.locationStockToken },
        signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(7000) : undefined,
        body: JSON.stringify({ query: inventoryQuery, variables: { ids: batch.map((id) => `gid://shopify/ProductVariant/${id}`) } }),
      });
      if (!response.ok) throw new Error('Inventory unavailable');
      const result = await response.json();
      if (result.errors?.length || !Array.isArray(result.data?.nodes)) throw new Error('Inventory unavailable');
      batch.forEach((id) => found.set(id, null));
      for (const node of result.data.nodes) {
        const id = storefrontId('ProductVariant', node?.id);
        const stock = node?.storeAvailability?.nodes?.find((entry) => storefrontId('Location', entry.location?.id) === selected)?.quantityAvailable;
        if (id && found.has(id) && Number.isSafeInteger(stock)) found.set(id, Math.max(0, stock));
      }
    }
    return found;
  }

  function displayCart(state) {
    document.querySelectorAll(lineSelector).forEach((row) => {
      const key = row.dataset.locationStockLine;
      const line = state?.items.find((item) => item.key === key);
      const id = storefrontId('ProductVariant', line?.variant_id);
      const quantity = state?.stock.get(id);
      notice(row, id ? describe(quantity, state.totals.get(id)) : '');
      const max = id && quantity > 0 ? quantity - (state.totals.get(id) - line.quantity) : null;
      row.querySelectorAll('input[name="updates[]"]').forEach((input) => setLimit(input, max));
    });
  }

  function checkoutNotice(text) {
    document.querySelectorAll('[name="checkout"], a[href$="/checkout"]').forEach((element) => notice(element.parentElement, text));
  }

  async function check(fresh, projected = new Map()) {
    const selected = location;
    const revision = selectionVersion;
    const version = ++renderVersion;
    const cartVersion = mutationVersion;
    if (!selected) return true;
    let items = [];
    const totals = new Map();
    let stock;
    const visibleIds = [...document.querySelectorAll(surfaces)].map(variantOf).filter(Boolean);
    try {
      const root = window.Shopify?.routes?.root || '/';
      const response = await fetch(root + 'cart.js', { cache: 'no-store' });
      if (!response.ok) throw new Error('Cart unavailable');
      const cart = await response.json();
      if (!Array.isArray(cart.items)) throw new Error('Cart unavailable');
      const itemsWithEdits = cart.items.filter(merchandise).map((item) => ({
        ...item, quantity: projected.has(item.key) ? projected.get(item.key) : item.quantity,
      }));
      if ([...projected.keys()].some((key) => !cart.items.some((item) => item.key === key))) throw new Error('Cart changed');
      items = itemsWithEdits.filter((item) => item.quantity > 0);
      items.forEach((item) => {
        const id = storefrontId('ProductVariant', item.variant_id);
        if (!id || !Number.isSafeInteger(item.quantity)) throw new Error('Cart quantity unavailable');
        totals.set(id, (totals.get(id) || 0) + item.quantity);
      });
      stock = await quantities(fresh ? [...totals.keys()] : [...totals.keys(), ...visibleIds], selected, fresh);
    } catch (_) {
      if (revision === selectionVersion && version === renderVersion) {
        if (!fresh) visibleIds.forEach((id) => stockByVariant.set(id, { quantity: null, until: 0 }));
        productControls();
        if (fresh || document.querySelector(lineSelector)) checkoutNotice(describe(null, 0));
      }
      return false;
    }
    if (revision !== selectionVersion || selected !== storefrontId('Location', selection().id) || cartVersion !== mutationVersion) return false;
    const valid = [...totals].every(([id, wanted]) => Number.isSafeInteger(stock.get(id)) && stock.get(id) >= wanted);
    if (version === renderVersion) {
      stock.forEach((quantity, id) => stockByVariant.set(id, { quantity, until: Date.now() + (quantity === null ? 0 : 15000) }));
      snapshot = { items, totals, stock };
      productControls();
      displayCart(snapshot);
      checkoutNotice(valid ? '' : `Revisa el stock de tu carrito en ${warehouse()} antes de pagar.`);
    }
    return valid;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { check(false); }, 18);
  }

  function updateSelection(store = selection()) {
    location = storefrontId('Location', store.id);
    locationName = store.name || '';
    selectionVersion++;
    stockByVariant.clear();
    snapshot = null;
    displayCart(null);
    checkoutNotice('');
    productControls();
    schedule();
  }

  function getProjection(form) {
    const projection = new Map();
    for (const input of form.querySelectorAll('[name="updates[]"][data-cart-line-key]:not([data-plastic-bag]):not(:disabled)')) {
      if (!input.value.trim() || !input.checkValidity()) return null;
      const quantity = Number(input.value);
      if (!Number.isSafeInteger(quantity) || quantity < 0) return null;
      if (!projection.has(input.dataset.cartLineKey) || input.getClientRects().length > 0) {
        projection.set(input.dataset.cartLineKey, quantity);
      }
    }
    return projection;
  }

  async function gateCheckout(event, element, proceed, project) {
    if (!location || event.defaultPrevented || window.PlasticBagSync || checkoutReplays.has(element)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (checkingOut) return;
    checkingOut = true;
    try {
      if (project === null) {
        checkoutNotice('Revisa las cantidades del carrito antes de pagar.');
      } else if (await check(true, project) && element.isConnected) {
        checkoutReplays.add(element);
        try { proceed(); } finally { checkoutReplays.delete(element); }
      }
    } finally {
      checkingOut = false;
    }
  }

  function permitProduct(surface, addition) {
    if (!location || !surface) return true;
    return canAdd(variantOf(surface), addition);
  }

  function canAdd(id, addition) {
    if (!location) return true;
    const stock = stockByVariant.get(id);
    const inCart = snapshot?.totals.get(id) || 0;
    return Number.isSafeInteger(addition) && addition > 0 && Number.isSafeInteger(stock?.quantity) &&
      stock.quantity >= addition + inCart;
  }

  function canSetCardQuantity(id, quantity) {
    if (!location || quantity === 0) return true;
    const total = snapshot?.totals.get(id) || 0;
    const first = snapshot?.items.find((item) => String(item.variant_id) === id)?.quantity || 0;
    const stock = stockByVariant.get(id);
    return Number.isSafeInteger(quantity) && quantity > 0 && Number.isSafeInteger(stock?.quantity) &&
      stock.quantity >= total - first + quantity;
  }

  function stop(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  window.StoreLocationStock = { canAdd, canSetCardQuantity, checkoutAllowed: () => check(true) };
  window.addEventListener('storeSelected', ({ detail }) => updateSelection({
    id: detail?.locationId || '', name: detail?.store?.name || '',
  }));
  window.addEventListener('storage', ({ key }) => {
    if (!key || key === locationKey || key === storeKey) updateSelection();
  });
  cartEvents.forEach((type) => document.addEventListener(type, () => { mutationVersion++; schedule(); }));
  window.addEventListener('submit', (event) => {
    const form = event.target;
    if (form.matches(surfaces) && event.submitter?.dataset.buttonStatus !== 'select' &&
        !permitProduct(form, Number(form.querySelector('[name="quantity"]')?.value || 1))) stop(event);
    const checkout = event.submitter || form.querySelector('[name="checkout"]');
    if (checkout?.name === 'checkout') gateCheckout(event, form, () => form.requestSubmit(checkout), getProjection(form));
  }, true);

  window.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (link?.origin === window.location.origin && /\/checkout\/?$/.test(link.pathname)) {
      gateCheckout(event, link, () => link.click(), new Map());
      return;
    }
    if (!location) return;
    const button = event.target.closest(addButtons);
    const variant = button?.closest(surfaces);
    if (button && button.dataset.buttonStatus !== 'select' && variant &&
        !permitProduct(variant, Number(variant.matches('form') ? variant.querySelector('[name="quantity"]')?.value || 1 : 1))) {
      stop(event);
    }
    const plus = event.target.closest('[data-control="+"]');
    const surface = plus?.closest(surfaces);
    if (surface && !(stockByVariant.get(variantOf(surface))?.quantity > 0)) stop(event);
  }, true);

  window.addEventListener('input', (event) => {
    const input = event.target;
    if (!location || !input.matches('input[type="number"]') || !input.value || !input.max ||
        !input.closest(`${surfaces}, ${lineSelector}`)) return;
    if (Number(input.value) > Number(input.max)) input.value = input.max;
  }, true);

  window.addEventListener('change', (event) => {
    const input = event.target;
    if (!location || !input.matches('input[type="number"]')) return;
    const area = input.closest('.acciones[data-variant-id]');
    if (!area) return;
    const id = variantOf(area);
    if (input.value.trim() && canSetCardQuantity(id, Number(input.value))) return;
    const first = snapshot?.items.find((item) => String(item.variant_id) === id)?.quantity;
    input.value = first ?? (area.querySelector('[data-cart-quantity]')?.dataset.cartQuantity || '1');
    stop(event);
  }, true);

  new MutationObserver((changes) => {
    const relevant = `${surfaces}, ${lineSelector}`;
    if (changes.some((change) => change.type === 'attributes' ||
      [...change.addedNodes].some((node) => node.nodeType === 1 && (node.matches(relevant) || node.querySelector(relevant))))) schedule();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-product-variant-id', 'data-variant-id'] });
  updateSelection();
})();

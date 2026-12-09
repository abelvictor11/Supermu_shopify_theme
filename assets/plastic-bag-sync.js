/**
 * Plastic Bag Sync — capa Ajax del cobro obligatorio de bolsa (modo solo-tema).
 *
 * Reutiliza la instancia de carrito del tema (`theme.cart`, un CartController)
 * para leer, mutar y re-renderizar el carrito, de modo que drawer, página de
 * carrito y contadores queden consistentes sin lógica de render propia.
 *
 * En cada cambio del carrito recalcula la cantidad esperada de bolsa con
 * `window.PlasticBagCart.getSyncAction()` y aplica add/change según haga falta.
 * Una promesa compartida evita reentradas y checkout espera las mutaciones
 * pendientes. Las peticiones propias se marcan para evitar bucles.
 *
 * Depende de: `assets/plastic-bag-cart.js` (window.PlasticBagCart) y de la
 * config emitida en `snippets/js-assets-loader.liquid` como `theme.plasticBag`.
 */
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState !== 'loading') {
      fn();
    } else {
      document.addEventListener('DOMContentLoaded', fn);
    }
  }

  // El carrito del tema se inicializa vía un module-loader asíncrono; esperamos
  // a que `theme.cart` y el módulo puro existan antes de sincronizar.
  function whenCartReady(cb, triesLeft) {
    triesLeft = triesLeft == null ? 120 : triesLeft;
    var cartReady = window.theme && theme.Cart &&
      typeof theme.Cart.updateData === 'function' &&
      typeof theme.Cart.updateCart === 'function';
    if (cartReady && window.PlasticBagCart) {
      cb();
    } else if (triesLeft > 0) {
      setTimeout(function () { whenCartReady(cb, triesLeft - 1); }, 100);
    }
  }

  ready(function () {
    var cfg = (window.theme && theme.plasticBag) || null;
    if (!cfg || !cfg.enabled) {
      return;
    }

    var Bag = window.PlasticBagCart;
    var running = null;
    var queued = false;
    var pendingMutations = 0;
    var mutationWaiters = [];
    var checkoutSelector = '[name="checkout"], a[href*="/checkout"]';
    var approvedForms = new WeakSet();
    var approvedLinks = new WeakSet();
    var checkingOut = false;
    var pendingEdits = null;

    function status(message, failed) {
      document.querySelectorAll(checkoutSelector).forEach(function (control) {
        var container = control.form || control.parentElement;
        var notice = container.querySelector('[data-plastic-bag-status]');
        if (!notice && message) {
          notice = document.createElement('div');
          notice.setAttribute('data-plastic-bag-status', '');
          notice.setAttribute('role', 'status');
          notice.setAttribute('aria-live', 'polite');
          notice.className = 'small my-10';
          control.parentElement.insertBefore(notice, control);
        }
        if (notice) {
          notice.textContent = message;
          notice.hidden = !message;
          if (failed) {
            var retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'btn-link ml-10';
            retry.textContent = 'Reintentar';
            retry.addEventListener('click', reconcile);
            notice.appendChild(retry);
          }
        }
        control.setAttribute('aria-busy', message && !failed ? 'true' : 'false');
      });
    }

    function waitForMutations() {
      return pendingMutations === 0 ? Promise.resolve() : new Promise(function (resolve, reject) {
        var done = function () { clearTimeout(timer); resolve(); };
        var timer = setTimeout(function () {
          mutationWaiters = mutationWaiters.filter(function (waiter) { return waiter !== done; });
          reject(new Error('Una actualización de mercancía no terminó a tiempo'));
        }, 10000);
        mutationWaiters.push(done);
      });
    }

    // IMPORTANTE: /cart/change.js exige el id como STRING de dígitos (o line key);
    // un id numérico devuelve 400 y el cambio falla en silencio. add.js sí acepta número.
    var variantIdStr = String(cfg.variantId);

    function request(path, payload) {
      var controller = new AbortController();
      var timer = setTimeout(function () { controller.abort(); }, 10000);
      return fetch(theme.Cart.rootURL + path, {
        method: payload ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-Plastic-Bag-Sync': '1' },
        body: payload ? JSON.stringify(payload) : undefined,
        cache: 'no-store',
        signal: controller.signal
      }).then(function (response) {
        if (!response.ok) return response.text().then(function (message) {
          throw new Error('Shopify HTTP ' + response.status + ': ' + message);
        });
        return response.json();
      }).finally(function () { clearTimeout(timer); });
    }

    function readCart() {
      return request('.js').then(function (data) {
          if (!data || !Array.isArray(data.items)) throw new Error('Respuesta de carrito inválida');
          theme.Cart.setCurrentData(data);
          return data;
        });
    }

    function applyAction(action, items) {
      if (action.op === 'add') {
        return request('/add.js', { items: [{ id: variantIdStr, quantity: action.quantity }] });
      }
      var lines = items.filter(function (item) { return Bag.isBagItem(item, cfg); });
      if (action.op === 'update' || action.op === 'remove') {
        return request('/change.js', { id: lines[0].key || variantIdStr, quantity: action.quantity });
      }
      if (action.op === 'reset') {
        return lines.reduce(function (previous, line) {
          return previous.then(function () {
            return request('/change.js', { id: line.key || variantIdStr, quantity: 0 });
          });
        }, Promise.resolve()).then(function () {
          return action.quantity > 0
            ? request('/add.js', { items: [{ id: variantIdStr, quantity: action.quantity }] })
            : null;
        });
      }
      return Promise.resolve();
    }

    function cartReady() {
      return window.theme && theme.Cart &&
        typeof theme.Cart.updateData === 'function' &&
        typeof theme.Cart.updateCart === 'function';
    }

    // Las cantidades del carrito principal no se guardan al escribir. Usar
    // claves de línea, nunca índices que cambian al añadir/quitar la bolsa.
    function persistEdits(edits) {
      return edits.reduce(function (previous, edit) {
        return previous.then(function () {
          return readCart().then(function (cart) {
            var item = cart.items.find(function (item) { return item.key === edit.key; });
            if (!item || Bag.isBagItem(item, cfg)) throw new Error('El carrito cambió; revisa las cantidades');
            if (item.quantity === edit.quantity) return;
            return request('/change.js', {id: edit.key, quantity: edit.quantity});
          });
        });
      }, Promise.resolve());
    }

    function reconcile() {
      if (running) { queued = true; return running; }
      status('Actualizando bolsas…', false);
      var changed = false;
      function ensureCorrect(retries) {
        return readCart().then(function (cart) {
          var items = cart.items || [];
          var action = Bag.getSyncAction(items, cfg);
          if (action.op === 'none') return;
          if (retries === 0) throw new Error('Bolsa desajustada después de tres intentos');
          changed = true;
          return applyAction(action, items).then(function () {
            return ensureCorrect(retries - 1);
          });
        });
      }
      function drain() {
        queued = false;
        if (!cartReady() || !window.PlasticBagCart || !cfg.variantId) {
          throw new Error('Configuración de bolsa o carrito no disponible');
        }
        Bag = window.PlasticBagCart;
        return waitForMutations().then(function () {
          if (!pendingEdits) return;
          var edits = pendingEdits;
          pendingEdits = null;
          changed = true;
          return persistEdits(edits);
        }).then(function () { return ensureCorrect(3); }).then(function () {
          if (!changed) return;
          changed = false;
          // No sustituir el formulario durante su validación: perdería los
          // listeners de términos/apps ligados a ese nodo.
          if (checkingOut) return;
          var timer;
          return Promise.race([
            theme.Cart.updateCart(),
            new Promise(function (resolve, reject) {
              timer = setTimeout(function () { reject(new Error('Render de carrito agotó el tiempo')); }, 10000);
            })
          ]).finally(function () { clearTimeout(timer); }).then(function () {
            if (typeof window.updateCartSubtotal === 'function') {
              try { window.updateCartSubtotal(); } catch (error) {}
            }
          });
        }).then(function () {
          updateCounters();
          return queued || pendingMutations > 0 ? drain() : true;
        });
      }
      running = Promise.resolve().then(drain)
        .then(function () { status('', false); return true; })
        .catch(function (error) {
          pendingEdits = null;
          if (window.console) console.error('[PlasticBag] error de sincronización:', error);
          status('No pudimos actualizar las bolsas. Intenta nuevamente antes de pagar.', true);
          return false;
        })
        .then(function (valid) {
          running = null;
          return valid;
        });
      return running;
    }

    // El contador del header no debe incluir la bolsa. El tema lo pone en
    // item_count (con bolsa) en cada update Ajax; aquí lo corregimos.
    function updateCounters() {
      if (!theme.Cart || !theme.Cart.currentData) return;
      var items = theme.Cart.currentData.items || [];
      var count = Bag.getMerchandiseCount(items, cfg);
      var deskText = (window.theme && theme.strings && theme.strings.header &&
        theme.strings.header.cart_count_desktop)
        ? theme.strings.header.cart_count_desktop.replace('{{ count }}', count)
        : String(count);
      document.querySelectorAll('[data-js-cart-count-desktop]').forEach(function (el) {
        el.setAttribute('data-js-cart-count-desktop', count);
        el.innerHTML = deskText;
      });
      document.querySelectorAll('[data-js-cart-count-mobile]').forEach(function (el) {
        el.setAttribute('data-js-cart-count-mobile', count);
        el.textContent = String(count);
      });
    }

    var scheduleTimer;
    function schedule() {
      clearTimeout(scheduleTimer);
      scheduleTimer = setTimeout(reconcile, 200);
    }

    // Corregir el contador también justo después de los eventos del tema
    // (su handler lo pone con bolsa antes de que corra reconcile).
    var scheduleCounter = function () { setTimeout(updateCounters, 250); };

    // Cambios de carrito hechos por el tema:
    document.addEventListener('cart:updated', function () { schedule(); scheduleCounter(); });
    document.addEventListener('theme:cart::added', function () { schedule(); scheduleCounter(); });
    document.addEventListener('theme:cart::removed', function () { schedule(); scheduleCounter(); });
    document.addEventListener('theme:cart::quantity-changed', function () { schedule(); scheduleCounter(); });

    // Respaldo: no todos los caminos que mutan el carrito disparan los eventos
    // de arriba (apps, scripts, rutas del tema), y la bolsa quedaba desfasada
    // hasta recargar. Reaccionamos a cualquier mutación exitosa vía fetch,
    // excepto las nuestras (marcadas con X-Plastic-Bag-Sync).
    var CART_MUTATION = /\/cart\/(add|change|update|clear)(\.js)?(\?|$)/;
    var nativeFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var headers = new Headers((init && init.headers) || (input && input.headers) || {});
      var tracked = !headers.has('X-Plastic-Bag-Sync') && CART_MUTATION.test(url);
      if (tracked) {
        pendingMutations++;
        if (running) queued = true;
      }
      var promise;
      try { promise = nativeFetch.apply(this, arguments); }
      catch (error) { if (tracked) settled(); throw error; }
      function settled() {
        pendingMutations--;
        if (pendingMutations === 0) mutationWaiters.splice(0).forEach(function (resolve) { resolve(); });
        schedule();
        scheduleCounter();
      }
      if (tracked) promise.then(settled, settled);
      return promise;
    };

    // Revalidar siempre antes del checkout normal, también con Enter.
    // requestSubmit conserva la validación y los listeners de otras apps.
    document.addEventListener('submit', function (event) {
      var form = event.target;
      if (approvedForms.has(form)) { approvedForms.delete(form); return; }
      var submitter = event.submitter;
      if (event.defaultPrevented || !form.querySelector('[name="checkout"]') ||
          (submitter && submitter.name !== 'checkout')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (checkingOut) return;
      checkingOut = true;
      var fields = Array.from(form.querySelectorAll('[name="updates[]"]:not([data-plastic-bag])')).filter(function (input) {
        // El drawer contiene copias desktop y mobile de cada cantidad.
        // Solo persistir la visible; la oculta puede conservar un valor viejo.
        for (var element = input; element && element !== form; element = element.parentElement) {
          if (getComputedStyle(element).display === 'none') return false;
        }
        return true;
      });
      pendingEdits = fields.length ? fields.map(function (input) {
        return {key: input.getAttribute('data-cart-line-key'), quantity: Number(input.value)};
      }) : null;
      if (fields.some(function (input) { return input.value.trim() === '' || !input.checkValidity(); }) ||
          (pendingEdits && pendingEdits.some(function (edit) { return !edit.key || !Number.isInteger(edit.quantity) || edit.quantity < 0; }))) {
        pendingEdits = null;
        checkingOut = false;
        status('No pudimos guardar las cantidades. Revisa el carrito e intenta nuevamente.', true);
        return;
      }
      var note = form.querySelector('[name="note"]');
      var noteValue = note && note.value;
      reconcile().then(function (valid) {
        checkingOut = false;
        if (!valid) return;
        // Si otro proceso reemplazó el form, pedir un nuevo intento: no
        // enviar automáticamente un nodo que perdió sus validadores.
        var currentForm = form.isConnected ? form : null;
        var button = currentForm && currentForm.querySelector('[name="checkout"]');
        if (!button || button.disabled) return;
        var currentNote = currentForm.querySelector('[name="note"]');
        if (note && currentNote) currentNote.value = noteValue;
        // Las cantidades ya están guardadas y verificadas: no reenviar un
        // updates[] viejo (especialmente el de bolsa) en el POST de checkout.
        var inputs = Array.from(currentForm.querySelectorAll('[name="updates[]"]:not(:disabled)'));
        inputs.forEach(function (input) { input.disabled = true; });
        approvedForms.add(currentForm);
        try { currentForm.requestSubmit(button); }
        finally {
          approvedForms.delete(currentForm);
          inputs.forEach(function (input) { input.disabled = false; });
        }
      });
    }, true);

    document.addEventListener('click', function (event) {
      var link = event.target.closest('a[href]');
      if (!link || link.origin !== window.location.origin || !/\/checkout\/?$/.test(link.pathname) || event.defaultPrevented) return;
      if (approvedLinks.has(link)) { approvedLinks.delete(link); return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (checkingOut) return;
      checkingOut = true;
      reconcile().then(function (valid) {
        checkingOut = false;
        if (!valid || !link.isConnected) return;
        approvedLinks.add(link);
        try { link.click(); } finally { approvedLinks.delete(link); }
      });
    }, true);

    // Sincronización inicial: carrito que ya tenía productos sin bolsa, o cuya
    // cantidad quedó desfasada respecto a la fórmula.
    whenCartReady(reconcile);

    // Expuesto para pruebas manuales desde la consola.
    window.PlasticBagSync = { reconcile: reconcile };
  });
})();

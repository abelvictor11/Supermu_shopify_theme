/**
 * Walmart Store Selector
 * Sistema de selección de tienda estilo Walmart
 */

class WalmartStoreSelector {
  constructor() {
    this.STORAGE_KEY = 'walmart_selected_store';
    this.DELIVERY_MODE_KEY = 'walmart_delivery_mode';
    this.DROPDOWN_CLOSED_KEY = 'walmart_dropdown_closed';
    this.BARRIO_KEY = 'walmart_selected_barrio';
    this.LOCATION_KEY = 'walmart_selected_location';
    this.COOKIE_EXPIRY_DAYS = 30; // Cookie expira en 30 días
    
    // Elementos del DOM
    this.headerBtns = Array.from(document.querySelectorAll('[data-store-selector-trigger]'));
    this.headerBtn = document.getElementById('walmart-store-trigger') || this.headerBtns[0] || null;
    this.dropdown = document.getElementById('store-selector-dropdown');
    this.modal = document.getElementById('store-selector-modal');
    this.modalOverlay = document.querySelector('.walmart-modal-overlay');
    
    // Datos
    this.stores = [];
    this.selectedStore = null;
    this.deliveryMode = 'retiro'; // envio, retiro, entrega
    this.userLocation = null;
    this.barrioIndex = []; // [{ barrio, store }]
    this.selectedBarrio = null;
    this.selectedLocationId = null;
    
    this.init();
  }

  async init() {
    // Cargar tiendas
    await this.loadStores();

    // Construir índice de barrios
    this.buildBarrioIndex();
    
    // Cargar datos guardados
    this.loadSavedData();
    
    // Actualizar UI
    this.updateHeaderButton();
    
    // Eventos
    this.attachEventListeners();

    // Aplicar filtro de inventario por location (Fase 2)
    this.applyLocationFilter();
    this.observeProductGrid();
    
    // Si no hay tienda seleccionada Y el usuario no ha cerrado el dropdown manualmente, mostrar después de 1.5 seg
    const dropdownClosedByUser = this.getCookie(this.DROPDOWN_CLOSED_KEY);
    if (!this.selectedStore && !dropdownClosedByUser) {
      setTimeout(() => {
        this.showDropdown();
      }, 1500);
    }
  }

  buildBarrioIndex() {
    // Barrios del área de cobertura (window.SUPERMU_BARRIOS), cada uno con su
    // zona y coordenada. La tienda se resuelve por cercanía al seleccionar.
    const data = window.SUPERMU_BARRIOS || [];
    this.barrioIndex = data
      .filter(b => b && b.name)
      .map(b => ({ barrio: b.name, muni: b.muni || '', zone: b.zone, lat: b.lat, lng: b.lng }));
  }

  async loadStores() {
    try {
      const url = window.STORE_DIRECTORY_URL || '/pages/store-directory';
      console.log('Cargando tiendas desde:', url);
      
      const response = await fetch(url);
      const html = await response.text();
      
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      const storeCards = doc.querySelectorAll('.store-card');
      
      console.log('Tiendas encontradas:', storeCards.length);
      
      this.stores = Array.from(storeCards).map((card, index) => {
        const logo = card.querySelector('.header-logo-card img');
        const barrios = (card.dataset.barrios || '')
          .split(/[\n,]+/)
          .map(b => b.trim())
          .filter(Boolean);
        return {
          id: index.toString(),
          name: card.querySelector('.store-card__name')?.textContent.trim() || '',
          zone: card.dataset.zone || '',
          address: card.querySelector('.store-card__address')?.textContent.trim().replace(/^\s*\n\s*/g, '').replace(/\s+/g, ' ') || '',
          phone: card.querySelector('.store-card__phone')?.textContent.trim() || '',
          latitude: parseFloat(card.dataset.lat) || 0,
          longitude: parseFloat(card.dataset.lng) || 0,
          logo: logo ? logo.src : '',
          locationId: (card.dataset.locationId || '').trim(),
          barrios: barrios,
          featured: card.classList.contains('store-card--featured')
        };
      }).filter(store => store.name && store.latitude && store.longitude);
      
      console.log('Tiendas procesadas:', this.stores.length);
      
      if (this.stores.length > 0) {
        this.renderStoresInModal();
      }
    } catch (error) {
      console.error('Error cargando tiendas:', error);
      this.stores = [];
    }
  }

  loadSavedData() {
    try {
      const savedStore = localStorage.getItem(this.STORAGE_KEY);
      const savedMode = localStorage.getItem(this.DELIVERY_MODE_KEY);
      const savedBarrio = localStorage.getItem(this.BARRIO_KEY);
      const savedLocation = localStorage.getItem(this.LOCATION_KEY);
      
      if (savedStore) {
        this.selectedStore = JSON.parse(savedStore);
      }
      
      if (savedMode) {
        this.deliveryMode = savedMode;
      }

      if (savedBarrio) {
        this.selectedBarrio = savedBarrio;
      }

      if (savedLocation) {
        this.selectedLocationId = savedLocation;
      }
    } catch (e) {
      console.error('Error cargando datos guardados:', e);
    }
  }

  saveData() {
    try {
      if (this.selectedStore) {
        localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.selectedStore));
      }
      localStorage.setItem(this.DELIVERY_MODE_KEY, this.deliveryMode);

      if (this.selectedBarrio) {
        localStorage.setItem(this.BARRIO_KEY, this.selectedBarrio);
      } else {
        localStorage.removeItem(this.BARRIO_KEY);
      }
      if (this.selectedLocationId) {
        localStorage.setItem(this.LOCATION_KEY, this.selectedLocationId);
      } else {
        localStorage.removeItem(this.LOCATION_KEY);
      }
    } catch (e) {
      console.error('Error guardando datos:', e);
    }
  }

  attachEventListeners() {
    // Botón del header
    this.headerBtns.forEach(btn => {
      btn.addEventListener('click', () => this.toggleDropdown(btn));
    });

    // Búsqueda de barrio
    const barrioInput = document.getElementById('walmart-barrio-input');
    if (barrioInput) {
      barrioInput.addEventListener('input', (e) => this.renderBarrioResults(e.target.value));
      barrioInput.addEventListener('focus', (e) => this.renderBarrioResults(e.target.value));
    }

    // Cerrar dropdown
    const dropdownClose = document.querySelector('.walmart-dropdown-close');
    if (dropdownClose) {
      dropdownClose.addEventListener('click', () => this.hideDropdown(true));
    }

    // Click fuera del dropdown
    document.addEventListener('click', (e) => {
      if (this.dropdown && this.dropdown.style.display !== 'none') {
        if (!this.dropdown.contains(e.target) && !this.headerBtns.some(btn => btn.contains(e.target))) {
          this.hideDropdown(true);
        }
      }
    });

    // Opciones de entrega
    const options = document.querySelectorAll('.walmart-option');
    options.forEach(option => {
      option.addEventListener('click', (e) => {
        const mode = option.dataset.option;
        this.selectDeliveryMode(mode);
      });
    });

    // Geolocalización (dropdown)
    const btnUseLocation = document.getElementById('walmart-use-location');
    if (btnUseLocation) {
      btnUseLocation.addEventListener('click', () => this.requestGeolocation());
    }

    // Geolocalización (modal)
    const btnUseLocationModal = document.getElementById('walmart-use-location-modal');
    if (btnUseLocationModal) {
      btnUseLocationModal.addEventListener('click', () => this.requestGeolocationModal());
    }

    // Búsqueda en modal
    const modalSearchInput = document.getElementById('walmart-modal-search-input');
    if (modalSearchInput) {
      modalSearchInput.addEventListener('input', (e) => this.filterStores(e.target.value));
    }

    // Cerrar modal
    const modalClose = document.querySelector('.walmart-modal-close');
    if (modalClose) {
      modalClose.addEventListener('click', () => this.closeStoreModal());
    }

    if (this.modalOverlay) {
      this.modalOverlay.addEventListener('click', () => this.closeStoreModal());
    }

    // Guardar tienda seleccionada
    const btnSave = document.getElementById('walmart-save-store');
    if (btnSave) {
      btnSave.addEventListener('click', () => this.saveSelectedStore());
    }
  }

  showDropdown(trigger = null) {
    if (this.dropdown) {
      this.dropdown.style.display = 'block';
      // En móvil la franja va bajo el buscador: abrir justo debajo de ella.
      if (trigger && trigger.classList.contains('walmart-store-btn--mobile')) {
        this.dropdown.style.top = Math.round(trigger.getBoundingClientRect().bottom + 8) + 'px';
      } else {
        this.dropdown.style.top = '';
      }
      this.setTriggersExpanded(true);
      
      // Limpiar cookie de cierre cuando el usuario abre manualmente
      this.deleteCookie(this.DROPDOWN_CLOSED_KEY);
      
      // Si hay tienda seleccionada, mostrarla
      if (this.selectedStore) {
        this.showSuggestedStore(this.selectedStore);
      }
    }
  }

  hideDropdown(closedByUser = false) {
    if (this.dropdown) {
      this.dropdown.style.display = 'none';
      this.setTriggersExpanded(false);
      
      // Si fue cerrado por el usuario (click en X o fuera del dropdown), guardar en cookie
      if (closedByUser) {
        this.setCookie(this.DROPDOWN_CLOSED_KEY, 'true', this.COOKIE_EXPIRY_DAYS);
      }
    }
  }

  setTriggersExpanded(expanded) {
    (this.headerBtns || []).forEach(btn => btn.setAttribute('aria-expanded', expanded ? 'true' : 'false'));
  }

  toggleDropdown(trigger = null) {
    if (this.dropdown.style.display === 'none' || !this.dropdown.style.display) {
      this.showDropdown(trigger);
    } else {
      this.hideDropdown();
    }
  }

  selectDeliveryMode(mode) {
    this.deliveryMode = mode;
    
    // Actualizar UI
    const options = document.querySelectorAll('.walmart-option');
    options.forEach(opt => {
      if (opt.dataset.option === mode) {
        opt.classList.add('walmart-option-selected');
      } else {
        opt.classList.remove('walmart-option-selected');
      }
    });
    
    this.saveData();
  }

  openStoreModal() {
    if (this.modal) {
      this.modal.style.display = 'flex';
      document.body.style.overflow = 'hidden';
      this.hideDropdown();
    }
  }

  closeStoreModal() {
    if (this.modal) {
      this.modal.style.display = 'none';
      document.body.style.overflow = '';
    }
  }

  renderStoresInModal() {
    const container = document.getElementById('walmart-modal-stores');
    if (!container || this.stores.length === 0) return;

    const html = this.stores.map(store => `
      <div class="walmart-store-item" data-store-id="${store.id}" onclick="window.storeSelector.selectStoreFromModal('${store.id}')">
        <div class="walmart-store-item-icon">
          ${store.logo ? 
            `<img src="${store.logo}" alt="${store.name}">` :
            `<svg width="40" height="40" viewBox="0 0 24 24" fill="var(--walmart-blue)">
              <path d="M12 2l9 4v6c0 5.55-3.84 10.74-9 12-5.16-1.26-9-6.45-9-12V6l9-4z"/>
            </svg>`
          }
        </div>
        <div class="walmart-store-item-info">
          <h3 class="walmart-store-item-name">${store.name}</h3>
          <p class="walmart-store-item-address">${store.address}</p>
          ${store.zone ? `<p class="walmart-store-item-zone">Zona ${this.capitalizeZone(store.zone)}</p>` : ''}
        </div>
      </div>
    `).join('');

    container.innerHTML = html;
  }

  selectStoreFromModal(storeId) {
    const store = this.stores.find(s => s.id === storeId);
    if (!store) return;

    // Marcar como seleccionada en la UI
    const items = document.querySelectorAll('.walmart-store-item');
    items.forEach(item => {
      if (item.dataset.storeId === storeId) {
        item.classList.add('selected');
      } else {
        item.classList.remove('selected');
      }
    });

    // Habilitar botón de guardar
    const btnSave = document.getElementById('walmart-save-store');
    if (btnSave) {
      btnSave.disabled = false;
      btnSave.dataset.storeId = storeId;
    }
  }

  saveSelectedStore() {
    const btnSave = document.getElementById('walmart-save-store');
    const storeId = btnSave?.dataset.storeId;
    
    if (!storeId) return;

    const store = this.stores.find(s => s.id === storeId);
    if (!store) return;

    this.selectedStore = store;
    this.selectedLocationId = store.locationId || '';
    this.saveData();
    this.updateHeaderButton();
    this.showSuggestedStore(store);
    this.applyLocationFilter();
    this.closeStoreModal();

    // Disparar evento
    window.dispatchEvent(new CustomEvent('storeSelected', {
      detail: { store: store, barrio: this.selectedBarrio, locationId: this.selectedLocationId }
    }));
  }

  getCoverageZone() {
    try {
      const raw = localStorage.getItem('walmart_coverage');
      if (raw) { const c = JSON.parse(raw); return c && c.zone ? c.zone : null; }
    } catch (e) {}
    return null;
  }

  updateHeaderButton() {
    const textEls = document.querySelectorAll('[data-store-selector-text], #walmart-header-store-text');
    if (textEls.length) {
      const zone = this.getCoverageZone();
      let label = 'Selecciona una tienda';
      if (this.selectedBarrio && this.selectedStore) {
        label = `${this.selectedBarrio} • ${this.selectedStore.name}`;
      } else if (this.selectedStore) {
        const suffix = zone || this.selectedStore.zone || '';
        label = suffix ? `${this.selectedStore.name} • ${suffix}` : this.selectedStore.name;
      }
      textEls.forEach(el => { el.textContent = label; });
    }
    this.updateSelectedLocationDisplay();
  }

  // Muestra barrio/zona/tienda dentro del bloque del selector.
  updateSelectedLocationDisplay() {
    const box = document.getElementById('walmart-selected-location');
    const val = document.getElementById('walmart-selected-location-value');
    const hint = document.getElementById('walmart-geo-hint');
    if (!box || !val) return;
    const zone = this.getCoverageZone();
    const parts = [];
    if (this.selectedBarrio) parts.push(this.selectedBarrio);
    if (zone) parts.push(zone);
    if (this.selectedStore) parts.push(`Tienda: ${this.selectedStore.name}`);
    if (parts.length) {
      val.textContent = parts.join(' • ');
      box.style.display = 'block';
      if (hint) hint.style.display = 'none';
    } else {
      box.style.display = 'none';
      if (hint) hint.style.display = 'block';
    }
  }

  // ===== BARRIOS =====
  renderBarrioResults(term) {
    const list = document.getElementById('walmart-barrio-results');
    if (!list) return;

    const q = (term || '').toLowerCase().trim();
    let matches = this.barrioIndex;
    if (q) {
      matches = this.barrioIndex.filter(item => item.barrio.toLowerCase().includes(q));
    }
    matches = matches.slice(0, 8);

    if (matches.length === 0) {
      list.innerHTML = this.barrioIndex.length === 0
        ? '<div class="walmart-barrio-empty">No se pudo cargar la lista de barrios</div>'
        : '<div class="walmart-barrio-empty">No encontramos ese barrio en cobertura</div>';
      list.style.display = 'block';
      return;
    }

    list.innerHTML = matches.map(item => {
      const zoneShort = (item.zone || '').replace('Cobertura ', '');
      const sub = [item.muni, zoneShort].filter(Boolean).join(' · ');
      return `
      <div class="walmart-barrio-item" role="option"
          data-barrio="${item.barrio.replace(/"/g, '&quot;')}">
        <span class="walmart-barrio-item-name">${item.barrio}</span>
        <span class="walmart-barrio-item-store">${sub}</span>
      </div>`;
    }).join('');
    list.style.display = 'block';

    list.querySelectorAll('.walmart-barrio-item').forEach(el => {
      el.addEventListener('click', () => {
        this.selectBarrio(el.dataset.barrio);
      });
    });
  }

  // Selección por barrio (fallback sin GPS): usa la coordenada del barrio para
  // marcar cobertura y elegir la tienda más cercana (misma lógica que geoloc.).
  selectBarrio(barrioName) {
    const b = this.barrioIndex.find(x => x.barrio === barrioName);
    if (!b) return;

    const loc = { latitude: b.lat, longitude: b.lng };
    this.userLocation = loc;
    this.selectedBarrio = b.barrio;

    // Cobertura: el barrio ya está dentro de una zona (por eso está en la lista).
    const cov = { covered: true, zone: b.zone };
    this.persistCoverage(cov, loc);

    const nearest = this.findNearestStore(loc);
    if (nearest) {
      this.applyStoreSelection(nearest.store, b.barrio);
    } else {
      this.updateHeaderButton();
    }

    // UI
    const input = document.getElementById('walmart-barrio-input');
    if (input) input.value = b.barrio;
    const list = document.getElementById('walmart-barrio-results');
    if (list) list.style.display = 'none';

    this.hideDropdown();
  }

  // ===== FILTRO DE INVENTARIO POR LOCATION (Fase 2) =====
  applyLocationFilter() {
    if (window.StoreLocationStock) return;
    const locId = this.selectedLocationId;
    const items = document.querySelectorAll('product-item[data-available-locations], [data-available-locations].product-collection');

    items.forEach(item => {
      // Sin location seleccionada: mostrar todo
      if (!locId) {
        item.classList.remove('is-unavailable-at-store');
        return;
      }
      const raw = item.getAttribute('data-available-locations') || '';
      const locs = raw.split(',').map(s => s.trim()).filter(Boolean);
      // Si el producto no declara locations, no lo filtramos (fallback seguro)
      if (locs.length === 0) {
        item.classList.remove('is-unavailable-at-store');
        return;
      }
      if (locs.indexOf(locId) === -1) {
        item.classList.add('is-unavailable-at-store');
      } else {
        item.classList.remove('is-unavailable-at-store');
      }
    });
  }

  observeProductGrid() {
    if (window.StoreLocationStock) return;
    // Re-aplicar el filtro cuando se cargan productos por AJAX (filtros, paginación infinita)
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        this.applyLocationFilter();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  showSuggestedStore(store) {
    const container = document.getElementById('walmart-suggested-store');
    const nameEl = document.getElementById('walmart-store-name');
    const addressEl = document.getElementById('walmart-store-address');

    if (container && nameEl && addressEl) {
      nameEl.textContent = store.name;
      addressEl.textContent = store.address;
      container.style.display = 'flex';
    }
  }

  // ===== COBERTURA (punto-en-polígono con las zonas del KML) =====
  checkCoverage(location) {
    const fc = window.SUPERMU_COVERAGE;
    if (!fc || !window.CoverageCheck || !location) return { covered: null, zone: null };
    const zone = window.CoverageCheck.findZone(location.longitude, location.latitude, fc);
    return { covered: zone !== null, zone: zone };
  }

  persistCoverage(cov, location) {
    try {
      localStorage.setItem('walmart_coverage', JSON.stringify({
        covered: cov.covered,
        zone: cov.zone,
        latitude: location ? location.latitude : null,
        longitude: location ? location.longitude : null,
        ts: Date.now()
      }));
    } catch (e) {}
    // Avisar a otros scripts (p. ej. la alerta del carrito).
    window.dispatchEvent(new CustomEvent('coverageChecked', { detail: cov }));
  }

  // Selección de tienda centralizada (reusada por barrio y geolocalización):
  // fija tienda + location, persiste, actualiza header y filtra inventario.
  applyStoreSelection(store, barrio) {
    if (!store) return;
    this.selectedStore = store;
    this.selectedLocationId = store.locationId || '';
    // Si viene sin barrio (p. ej. geolocalización), limpiar el barrio previo
    // para no mostrar un barrio de otra zona con la tienda nueva.
    this.selectedBarrio = barrio || null;
    this.saveData();
    this.updateHeaderButton();
    this.showSuggestedStore(store);
    this.applyLocationFilter();
    window.dispatchEvent(new CustomEvent('storeSelected', {
      detail: { store: store, barrio: this.selectedBarrio, locationId: this.selectedLocationId }
    }));
  }

  showCoverageResult(covered, zone, store) {
    if (!this.dropdown) return;
    let el = document.getElementById('walmart-coverage-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'walmart-coverage-banner';
      const suggested = document.getElementById('walmart-suggested-store');
      if (suggested && suggested.parentNode) {
        suggested.parentNode.insertBefore(el, suggested);
      } else {
        const content = this.dropdown.querySelector('.walmart-dropdown-content');
        if (content) content.appendChild(el);
      }
    }
    if (covered) {
      el.className = 'walmart-coverage-banner is-covered';
      el.innerHTML = '✓ Estás dentro de cobertura' + (zone ? ' · ' + zone : '') +
        (store ? '. Tienda: <strong>' + store.name + '</strong>' : '');
    } else {
      el.className = 'walmart-coverage-banner is-out';
      el.innerHTML = '✗ Tu ubicación está fuera de nuestra zona de cobertura.';
    }
    el.style.display = 'block';
  }

  requestGeolocation() {
    if (!navigator.geolocation) {
      alert('Tu navegador no soporta geolocalización');
      return;
    }

    const btn = document.getElementById('walmart-use-location');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Obteniendo ubicación...';
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        this.userLocation = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude
        };

        const cov = this.checkCoverage(this.userLocation);
        this.persistCoverage(cov, this.userLocation);
        const nearest = this.findNearestStore(this.userLocation);

        if (cov.covered === false) {
          this.showCoverageResult(false, cov.zone, null);
        } else if (nearest) {
          this.applyStoreSelection(nearest.store);
          this.showCoverageResult(cov.covered === true, cov.zone, nearest.store);
        }

        if (btn) {
          btn.disabled = false;
          btn.innerHTML = `
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"></circle>
              <circle cx="12" cy="12" r="3"></circle>
            </svg>
            Usar mi ubicación actual
          `;
        }
      },
      (error) => {
        console.error('Error de geolocalización:', error);
        alert('No pudimos obtener tu ubicación');
        
        if (btn) {
          btn.disabled = false;
        }
      }
    );
  }

  requestGeolocationModal() {
    if (!navigator.geolocation) {
      this.showGeoStatus('Tu navegador no soporta geolocalización', 'error');
      return;
    }

    this.showGeoStatus('Obteniendo tu ubicación...', 'loading');

    navigator.geolocation.getCurrentPosition(
      (position) => {
        this.userLocation = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude
        };

        const cov = this.checkCoverage(this.userLocation);
        this.persistCoverage(cov, this.userLocation);
        const nearest = this.findNearestStore(this.userLocation);

        if (cov.covered === false) {
          this.showGeoStatus('Tu ubicación está fuera de nuestra zona de cobertura.', 'error');
        } else if (nearest) {
          this.applyStoreSelection(nearest.store);
          this.sortStoresByDistance();
          const zoneTxt = cov.zone ? ` · ${cov.zone}` : '';
          this.showGeoStatus(`✓ En cobertura${zoneTxt}. Tienda: ${nearest.store.name} (${nearest.distance.toFixed(1)} km)`, 'success');
        } else {
          this.showGeoStatus('No encontramos tiendas cercanas', 'error');
        }
      },
      (error) => {
        console.error('Error de geolocalización:', error);
        this.showGeoStatus('No pudimos obtener tu ubicación', 'error');
      }
    );
  }

  showGeoStatus(message, type) {
    const status = document.getElementById('walmart-geo-status');
    if (!status) return;

    status.textContent = message;
    status.className = `walmart-geolocation-status ${type}`;
    status.style.display = 'block';

    if (type === 'success' || type === 'error') {
      setTimeout(() => {
        status.style.display = 'none';
      }, 5000);
    }
  }

  findNearestStore(location) {
    if (!location || this.stores.length === 0) return null;

    let nearest = null;
    let minDistance = Infinity;

    this.stores.forEach(store => {
      const distance = this.calculateDistance(
        location.latitude,
        location.longitude,
        store.latitude,
        store.longitude
      );

      if (distance < minDistance) {
        minDistance = distance;
        nearest = store;
      }
    });

    return nearest ? { store: nearest, distance: minDistance } : null;
  }

  sortStoresByDistance() {
    if (!this.userLocation) return;

    const storesWithDistance = this.stores.map(store => ({
      ...store,
      distance: this.calculateDistance(
        this.userLocation.latitude,
        this.userLocation.longitude,
        store.latitude,
        store.longitude
      )
    })).sort((a, b) => a.distance - b.distance);

    this.stores = storesWithDistance;
    this.renderStoresInModal();
  }

  calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; // Radio de la Tierra en km
    const dLat = this.toRad(lat2 - lat1);
    const dLon = this.toRad(lon2 - lon1);
    
    const a = 
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.toRad(lat1)) * Math.cos(this.toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  toRad(degrees) {
    return degrees * (Math.PI / 180);
  }

  filterStores(searchTerm) {
    const term = searchTerm.toLowerCase().trim();
    const items = document.querySelectorAll('.walmart-store-item');
    let visibleCount = 0;

    items.forEach(item => {
      const name = item.querySelector('.walmart-store-item-name')?.textContent.toLowerCase() || '';
      const address = item.querySelector('.walmart-store-item-address')?.textContent.toLowerCase() || '';
      
      if (name.includes(term) || address.includes(term) || !term) {
        item.style.display = '';
        visibleCount++;
      } else {
        item.style.display = 'none';
      }
    });

    // Mostrar mensaje si no hay resultados
    const container = document.getElementById('walmart-modal-stores');
    const noResults = container.querySelector('.walmart-no-results');
    
    if (visibleCount === 0 && term) {
      if (!noResults) {
        const div = document.createElement('div');
        div.className = 'walmart-no-results';
        div.innerHTML = '<p>No se encontraron tiendas con ese criterio</p>';
        container.appendChild(div);
      }
    } else if (noResults) {
      noResults.remove();
    }
  }

  capitalizeZone(zone) {
    const zones = {
      'norte': 'Norte',
      'sur': 'Sur',
      'este': 'Oriente',
      'oeste': 'Occidente',
      'centro': 'Centro'
    };
    return zones[zone] || zone;
  }

  // ========== FUNCIONES DE COOKIES ==========
  
  setCookie(name, value, days) {
    let expires = '';
    if (days) {
      const date = new Date();
      date.setTime(date.getTime() + (days * 24 * 60 * 60 * 1000));
      expires = '; expires=' + date.toUTCString();
    }
    document.cookie = name + '=' + (value || '') + expires + '; path=/';
  }

  getCookie(name) {
    const nameEQ = name + '=';
    const ca = document.cookie.split(';');
    for (let i = 0; i < ca.length; i++) {
      let c = ca[i];
      while (c.charAt(0) === ' ') c = c.substring(1, c.length);
      if (c.indexOf(nameEQ) === 0) return c.substring(nameEQ.length, c.length);
    }
    return null;
  }

  deleteCookie(name) {
    document.cookie = name + '=; Max-Age=-99999999; path=/';
  }
}

// Inicializar cuando el DOM esté listo
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    window.storeSelector = new WalmartStoreSelector();
  });
} else {
  window.storeSelector = new WalmartStoreSelector();
}

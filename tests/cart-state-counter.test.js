const test = require('node:test');
const assert = require('node:assert/strict');
const {JSDOM} = require('jsdom');
const Bag = require('../assets/plastic-bag-cart');
const cartController = require('./helpers/cart-controller-fixture');
const fs = require('node:fs');
const config = {enabled:true, productId:99, variantId:999, unitsPerBag:2, blockSize:4000000};
const merchandise = {product_id:1,variant_id:10,quantity:5,original_line_price:12272000};
const bag = quantity => ({product_id:99,variant_id:999,quantity,original_line_price:quantity*20000});
const cart = (bags=3) => ({items:[merchandise,bag(bags)],item_count:5+bags});

function fixture() {
  const dom = new JSDOM('<span data-js-cart-count-desktop="5">Carro (5)</span><span data-js-cart-count-mobile="5">5</span>', {url:'https://shop.test',runScripts:'outside-only'});
  const w=dom.window;
  w.console.error=()=>{};
  w.PlasticBagCart=Bag;
  w.theme={routes:{cart_url:'/cart'},plasticBag:config,strings:{header:{cart_count_desktop:'Carro ({{ count }})'}}};
  const controller=cartController(w);
  w.theme.Cart=controller;
  return {dom,w,controller,count:()=>w.document.querySelector('[data-js-cart-count-mobile]').textContent};
}

test('el contador siempre excluye bolsas y actualiza también copias sticky insertadas después', () => {
  const f=fixture();
  try {
    f.w.document.body.insertAdjacentHTML('beforeend','<span data-js-cart-count-desktop="0">Carro (0)</span><span data-js-cart-count-mobile="0">0</span>');
    f.controller.setCurrentData(cart());
    f.controller.updateCounter();
    assert.deepEqual(Array.from(f.w.document.querySelectorAll('[data-js-cart-count-mobile]'),e=>e.textContent),['5','5']);
    assert.deepEqual(Array.from(f.w.document.querySelectorAll('[data-js-cart-count-desktop]'),e=>e.textContent),['Carro (5)','Carro (5)']);
  } finally {f.dom.window.close();}
});

test('error HTTP al cambiar cantidad conserva datos válidos y no convierte cinco productos en cero', async () => {
  const f=fixture();
  try {
    f.controller.setCurrentData(cart(1));
    f.controller.updateCounter();
    f.w.fetch=async()=>({ok:false,status:400,json:async()=>({status:'bad_request',message:'Rejected'})});
    await f.controller.changeItemById(999,3);
    f.controller.updateCounter();
    assert.equal(f.count(),'5');
    assert.equal(f.controller.currentData.items.length,2);
  } finally {f.dom.window.close();}
});

test('respuesta sin items y caché inválida no borran un carrito válido; vacío real sí muestra cero', async () => {
  const f=fixture();
  try {
    f.controller.setCurrentData(cart());
    f.w.fetch=async()=>({ok:true,json:async()=>({status:500})});
    await f.controller.updateData();
    f.controller.setCurrentData({status:400});
    assert.equal(f.controller.currentData.items.length,2);
    f.controller.setCurrentData({items:[],item_count:0});
    assert.equal(f.count(),'0');
  } finally {f.dom.window.close();}
});

test('Instant Cart publica mercancía sin bolsas mediante el mismo contador, en add y change', async () => {
  const f=fixture();
  try {
    f.w.document.body.insertAdjacentHTML('beforeend','<span data-js-cart-count-mobile="0">0</span><div class="acciones" data-variant-id="10"><button data-action="add-to-cart-instant">Agregar</button><div class="product-collection__quantity-wrapper"><input type="number" value="1" max="5"></div></div>');
    f.w.fetch=async()=>({ok:true,json:async()=>cart()});
    const source=fs.readFileSync(require.resolve('../assets/custom.js'),'utf8');
    const start=source.indexOf('// Funcionalidad para el botón "Agregar"');
    f.w.eval(source.slice(start,source.indexOf('})();',start)+5));
    f.w.document.querySelector('[data-action]').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(Array.from(f.w.document.querySelectorAll('[data-js-cart-count-mobile]'),e=>e.textContent),['5','5']);
    const input=f.w.document.querySelector('input'); input.value='4';
    input.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(Array.from(f.w.document.querySelectorAll('[data-js-cart-count-mobile]'),e=>e.textContent),['5','5']);
  } finally {f.dom.window.close();}
});

test('una lectura vieja vacía no sobrescribe el carrito más reciente', async () => {
  const f=fixture();
  try {
    let resolveOld;
    f.w.fetch=()=>new Promise(resolve=>{resolveOld=resolve;});
    const old=f.controller.updateData();
    f.w.fetch=async()=>({ok:true,json:async()=>cart()});
    await f.controller.updateData();
    resolveOld({ok:true,json:async()=>({items:[],item_count:0})});
    await old;
    assert.equal(f.count(),'5');
  } finally {f.dom.window.close();}
});

test('bolsa desactivada cuenta todas las unidades y falta de módulo conserva el valor visible', () => {
  const f=fixture();
  try {
    f.w.theme.plasticBag={...config,enabled:false};
    f.controller.setCurrentData(cart());
    assert.equal(f.count(),'8');
    f.w.theme.plasticBag=config;
    f.controller.setCurrentData(cart());
    delete f.w.PlasticBagCart;
    f.controller.setCurrentData({items:[],item_count:0});
    assert.equal(f.count(),'5');
  } finally {f.dom.window.close();}
});

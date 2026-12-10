const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

// Exercise the actual sticky overrides, excluding unrelated legacy CSS.
const source = fs.readFileSync(require.resolve('../assets/custom.css'), 'utf8');
const start = source.indexOf('.header__content--sticky .container {');
const rules = source.slice(start, source.indexOf('.custom-pum {', start));

function fixture(width, sticky, type = 6) {
  const parsed = new JSDOM(`<style>${rules}</style>`);
  function atWidth(cssRules) {
    return Array.from(cssRules).map(rule => {
      if (!rule.media) return rule.cssText;
      const minimum = /min-width:\s*(\d+)px/.exec(rule.conditionText);
      const maximum = /max-width:\s*(\d+)px/.exec(rule.conditionText);
      return (!minimum || width >= Number(minimum[1])) && (!maximum || width <= Number(maximum[1]))
        ? atWidth(rule.cssRules) : '';
    }).join('\n');
  }
  const css = atWidth(parsed.window.document.styleSheets[0].cssRules);
  parsed.window.close();
  return new JSDOM(`<style>.container{display:flex}.justify-content-lg-center{justify-content:center!important}${css}</style>
    <header class="header--type-${type}">
      <div class="header__content${sticky ? ' header__content--sticky' : ''}">
        <div class="header__line-top"><div class="container" id="search">Buscador</div></div>
        <div class="header__line-bottom"><div class="container justify-content-lg-center" id="menu">Categorías</div></div>
      </div>
    </header>`);
}

for (const width of [1025, 1280, 1512, 1920]) {
  test(`desktop ${width}px mantiene el menú centrado antes y después de sticky`, () => {
    for (const sticky of [false, true]) {
      const dom = fixture(width, sticky);
      try {assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('#menu')).justifyContent, 'center');}
      finally {dom.window.close();}
    }
  });
}

test('el ajuste no cambia la alineación sticky del buscador', () => {
  const dom = fixture(1280, true);
  try {assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('#search')).justifyContent, 'right');}
  finally {dom.window.close();}
});

test('mobile y tablet conservan el comportamiento anterior', () => {
  for (const width of [390, 768, 1024]) {
    const dom = fixture(width, true);
    try {assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('#menu')).justifyContent, 'right');}
    finally {dom.window.close();}
  }
});

test('otros tipos de header no reciben el override del tipo 6', () => {
  const dom = fixture(1280, true, 7);
  try {assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('#menu')).justifyContent, 'right');}
  finally {dom.window.close();}
});

const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.resolve(__dirname, '../../assets/theme.js'), 'utf8');

// Boot the real cart data/viewer classes and bundled jQuery, not unrelated UI.
module.exports = function cartController(w) {
  w.eval(source.split('(function($){')[0]);
  const classes = source.slice(source.indexOf('class CartData {'), source.indexOf('class CartController extends CartViewer'));
  w.eval(`(function($){${classes};window.FixtureCartViewer=CartViewer;})(window.jQuery);`);
  return new w.FixtureCartViewer();
};

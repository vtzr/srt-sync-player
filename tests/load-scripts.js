const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadScripts(files, names) {
  const source = files.map((file) => fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8')).join('\n');
  const context = vm.createContext({ TextDecoder, setTimeout });
  return vm.runInContext(`${source}\n;({ ${names.join(', ')} })`, context);
}

module.exports = { loadScripts };

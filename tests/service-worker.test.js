const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('caches every file the page loads', () => {
  const worker = read('service-worker.js');
  const listed = [...worker.matchAll(/^ {2}'([^']+)',$/gm)].map((match) => match[1]);
  const used = [...read('index.html').matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(used.length > 15);
  for (const file of used) assert.ok(listed.includes(file), `${file} is not cached`);
  for (const file of listed) assert.ok(fs.existsSync(path.join(root, file)), `${file} does not exist`);
});

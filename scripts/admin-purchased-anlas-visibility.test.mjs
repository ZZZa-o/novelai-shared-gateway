import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/admin/members.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/admin/members.html', import.meta.url), 'utf8');
const lineContaining = fragment => source.split(/\r?\n/).find(line => line.includes(fragment));

for (const id of ['hidePurchasedAnlas', 'savePurchasedAnlasVisibility', 'overviewPurchased', 'memberPurchasedHeader', 'previewPurchasedHeader', 'purchasedTransferOption']) {
  assert.match(html, new RegExp(`id="${id}"`), `admin HTML must declare #${id}`);
}

const visibility = lineContaining('function applyPurchasedAnlasVisibility');
assert.ok(visibility, 'visibility handler exists');
assert.match(visibility, /purchasedAnlasVisible=visible!==false/);
assert.match(visibility, /overviewPurchased.*memberPurchasedHeader.*previewPurchasedHeader.*purchasedTransferOption/);
assert.match(visibility, /\$\('purchasedTransferOption'\)\.disabled=!purchasedAnlasVisible/);

const memberRows = lineContaining('function renderMembers');
assert.ok(
  /if\(purchasedAnlasVisible\)row\.append\(node\('td',number\(u\.quota\?\.anlasPurchasedAvailable\)\)\)/.test(memberRows) ||
  /purchased=node\('td',purchasedAnlasVisible\?number\(u\.quota\?\.anlasPurchasedAvailable\):''\);purchased\.hidden=!purchasedAnlasVisible/.test(memberRows),
  'member rows must omit or hide the purchased-Anlas cell when the preference is off',
);

const groupPreview = lineContaining('async function previewGroups');
assert.match(groupPreview, /if\(purchasedAnlasVisible\)values\.push\(number\(before\.anlasPurchasedAvailable\)/);

const upstreamSummary = lineContaining('async function loadUpstream');
assert.match(upstreamSummary, /purchasedAnlasVisible\?' · 购买 '\+number\(upstream\.purchased\):''/);

const deletePreview = lineContaining("$('previewDelete').onclick");
assert.ok(deletePreview, 'delete preview handler exists');
const conditional = deletePreview.match(/\(purchasedAnlasVisible\?'，购买 Anlas '\+number\(q\.anlasPurchased\):''\)/)?.[0];
assert.ok(conditional, 'delete preview balance is conditional on the hide preference');
assert.equal((deletePreview.match(/number\(q\.anlasPurchased\)/g) || []).length, 1, 'no duplicate unguarded purchased balance interpolation');
const renderPurchasedBalance = vm.runInNewContext(`(purchasedAnlasVisible,q,number)=>${conditional}`);
assert.equal(renderPurchasedBalance(false, { anlasPurchased: 23 }, String), '', 'hidden state omits both label and value');
assert.equal(renderPurchasedBalance(true, { anlasPurchased: 23 }, String), '，购买 Anlas 23', 'visible state retains the balance');

console.log('Admin purchased-Anlas visibility regression checks passed, including required DOM IDs and live evaluation of the delete-preview hidden/visible condition.');

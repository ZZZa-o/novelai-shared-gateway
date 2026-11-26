import test from 'node:test';
import assert from 'node:assert/strict';
import { assertModelAllowed, modelAllowedByAccess, V45_ONLY_MODEL_ACCESS } from './model-access.js';

test('V4.5 only 精确允许 Full、Curated 与其重绘模型', () => {
  for (const model of [
    'nai-diffusion-4-5-full',
    'nai-diffusion-4-5-curated',
    'nai-diffusion-4-5-full-inpainting',
    'nai-diffusion-4-5-curated-inpainting'
  ]) assert.equal(modelAllowedByAccess(V45_ONLY_MODEL_ACCESS, model), true, model);

  for (const model of [
    'nai-diffusion-3',
    'nai-diffusion-4-full',
    'nai-diffusion-5-full',
    'nai-diffusion-5-curated',
    'nai-diffusion-4-5-full-medium',
    'nai-diffusion-4-5-curated-preview',
    ''
  ]) assert.equal(modelAllowedByAccess(V45_ONLY_MODEL_ACCESS, model), false, model);
});

test('未设置限制的旧 key 与全模型 key 保持原有权限；受限 key 返回 403', () => {
  assert.equal(modelAllowedByAccess(undefined, 'nai-diffusion-5-full'), true);
  assert.equal(modelAllowedByAccess('all', 'nai-diffusion-3'), true);
  assert.equal(modelAllowedByAccess('unknown-policy', 'nai-diffusion-4-5-full'), false);
  assert.doesNotThrow(() => assertModelAllowed({ token: 'legacy-key' }, 'nai-diffusion-5-full'));
  assert.throws(() => assertModelAllowed({ modelAccess: V45_ONLY_MODEL_ACCESS }, 'nai-diffusion-5-full'), error => error.statusCode === 403);
});

export const V45_ONLY_MODEL_ACCESS = 'v45-only';

export function modelAllowedByAccess(modelAccess, model) {
  if (modelAccess === undefined || modelAccess === null || modelAccess === 'all') return true;
  if (modelAccess !== V45_ONLY_MODEL_ACCESS) return false;
  return /^nai-diffusion-4-5-(?:full|curated)(?:-inpainting)?$/.test(String(model || ''));
}

export function assertModelAllowed(user, model) {
  if (modelAllowedByAccess(user?.modelAccess, model)) return;
  throw Object.assign(new Error('此 API Key 仅允许使用 NovelAI V4.5 Full、V4.5 Curated（含重绘）模型。'), { statusCode: 403 });
}

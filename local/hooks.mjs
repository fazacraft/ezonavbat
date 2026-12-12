const SDK = new URL('./sdk.mjs', import.meta.url).href;
export async function resolve(specifier, ctx, next) {
  if (specifier === 'sdk' || specifier.startsWith('sdk/')) return { url: SDK, shortCircuit: true };
  return next(specifier, ctx);
}

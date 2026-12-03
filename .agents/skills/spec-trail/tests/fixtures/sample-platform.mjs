export const id = "sample";

export function parseRepository(address) {
  const match = /^https:\/\/(sample\.test|other\.sample\.test)\/(team\/workspace\/[a-z-]+)$/.exec(address);
  if (!match) return null;
  const [, instance, fullName] = match;
  return { instance, fullName, cloneUrl: address };
}

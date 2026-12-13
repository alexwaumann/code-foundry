/** Only the native editor accepts a credential. A service read supplies
 * one URL and never an origin override, header or request body. */
export function credentialArgs(type: unknown, args: unknown): { origin?: string; url?: string } | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const names = Object.keys(args);
  if (type === "cf:view:credentialFetch") {
    return names.length === 1 && "url" in args && typeof args.url === "string" && args.url.length > 0 && args.url.length <= 8192
      ? { url: args.url } : null;
  }
  if (!names.length) return {};
  if (type === "cf:view:credential" && names.length === 1 && "origin" in args && typeof args.origin === "string" && args.origin.length > 0 && args.origin.length <= 267) {
    return { origin: args.origin };
  }
  return null;
}

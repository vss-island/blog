import { proxyOrOpenRepository } from "../../cloudflare/project-proxy.js";

export function onRequest({ request, params }) {
  return proxyOrOpenRepository(request, "herald", params.path ?? []);
}

// Harald was called Herald until December 2026. This keeps old links working, and the
// docs' "page not found" page, which loads its styles from /herald/ until the docs are renamed too.
export function onRequest({ request }) {
  const url = new URL(request.url);
  url.pathname = url.pathname.replace(/^\/herald\/?/, "/harald/");
  return Response.redirect(url, 308);
}

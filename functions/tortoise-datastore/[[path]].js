// The docs are served at /tortoise/, but their "page not found" page loads its
// styles from /tortoise-datastore/, the repository's name.
export function onRequest({ request }) {
  const url = new URL(request.url);
  url.pathname = url.pathname.replace(/^\/tortoise-datastore\/?/, "/tortoise/");
  return Response.redirect(url, 308);
}

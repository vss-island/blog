// There is no docs site yet, so this leads to the repository for now.
export function onRequest() {
  return Response.redirect("https://github.com/vss-island/kozuki", 302);
}

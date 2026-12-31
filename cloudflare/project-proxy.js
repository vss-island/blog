const GITHUB_PAGES_ORIGIN = "https://vss-island.github.io";

// Shows a project's GitHub Pages site under this site's own address. `project` is the repository's name.
export async function proxyProjectRequest(request, project, pathSegments = []) {
  const incomingUrl = new URL(request.url);
  if (pathSegments.length === 0 && !incomingUrl.pathname.endsWith("/")) {
    incomingUrl.pathname += "/";
    return Response.redirect(incomingUrl, 308);
  }

  const targetUrl = new URL(GITHUB_PAGES_ORIGIN);
  // Cloudflare leaves the last slash out of the segments, and without it GitHub Pages redirects.
  const lastSlash = incomingUrl.pathname.endsWith("/") ? "/" : "";
  targetUrl.pathname = `/${[project, ...pathSegments.map(encodeURIComponent)].join("/")}${lastSlash}`;
  targetUrl.search = incomingUrl.search;

  const response = await fetch(new Request(targetUrl, request), { redirect: "manual" });
  return stayOnThisSite(response, targetUrl, incomingUrl, project);
}

// GitHub Pages sends /project/folder on to /project/folder/ with its own address, which would take the visitor there.
function stayOnThisSite(response, targetUrl, incomingUrl, project) {
  const location = response.headers.get("location");
  if (!location) return response;

  const destination = new URL(location, targetUrl);
  const root = `/${project}/`;
  if (destination.hostname !== targetUrl.hostname || !destination.pathname.startsWith(root)) return response;

  const address = incomingUrl.pathname.split("/")[1];
  const headers = new Headers(response.headers);
  headers.set("location", `${incomingUrl.origin}/${address}/${destination.pathname.slice(root.length)}${destination.search}${destination.hash}`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

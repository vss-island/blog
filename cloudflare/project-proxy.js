const GITHUB_PAGES_ORIGIN = "https://vss-island.github.io";

export async function proxyProjectRequest(request, project, pathSegments = []) {
  const incomingUrl = new URL(request.url);
  if (pathSegments.length === 0 && !incomingUrl.pathname.endsWith("/")) {
    incomingUrl.pathname += "/";
    return Response.redirect(incomingUrl, 308);
  }

  const targetUrl = new URL(GITHUB_PAGES_ORIGIN);
  targetUrl.pathname = `/${project}${pathSegments.length ? `/${pathSegments.map(encodeURIComponent).join("/")}` : "/"}`;
  targetUrl.search = incomingUrl.search;

  return fetch(new Request(targetUrl, request));
}

// For a project whose docs site may not be published yet: until it is, its home page leads to the repository.
export async function proxyOrOpenRepository(request, project, pathSegments = []) {
  const response = await proxyProjectRequest(request, project, pathSegments);
  if (pathSegments.length === 0 && response.status === 404) {
    return Response.redirect(`https://github.com/vss-island/${project}`, 302);
  }
  return response;
}

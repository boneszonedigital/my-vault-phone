
// Sends the phone's OneDrive traffic to the fake, the way the real one behaves (redirects included).
module.exports = async function odRoute(ctx) {
  const fwd = base => async route => {
    const r = route.request(); const u = new URL(r.url());
    const target = 'http://localhost:8790' + u.pathname + u.search;
    const h = { authorization: r.headers()['authorization'] || '', 'content-type': r.headers()['content-type'] || '' };
    if (r.headers()['origin']) h.origin = r.headers()['origin'];
    const resp = await fetch(target, { method: r.method(), headers: h, redirect: 'manual', body: ['PUT', 'POST'].includes(r.method()) ? r.postDataBuffer() : undefined });
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (resp.headers.get('location')) headers.location = resp.headers.get('location');
    if (resp.headers.get('content-type')) headers['content-type'] = resp.headers.get('content-type');
    route.fulfill({ status: resp.status, body: Buffer.from(await resp.arrayBuffer()), headers });
  };
  await ctx.route('https://graph.microsoft.com/**', fwd());
  await ctx.route('https://fake.microsoftpersonalcontent.com/**', fwd());
};

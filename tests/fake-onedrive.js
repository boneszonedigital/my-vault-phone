// Fake OneDrive (Microsoft Graph) for tests. Same URL shapes the apps use.
const http = require('http');
const files = new Map(); let nid = 1, etagN = 1;
function parse(url) {
  const u = new URL(url, 'http://x'); const p = decodeURIComponent(u.pathname); let m;
  if ((m = p.match(/\/me\/drive\/items\/([^/]+)\/content$/))) return { kind: 'byid', id: m[1] };
  if ((m = p.match(/special\/approot:\/(.+)$/))) {
    let rest = m[1], op = 'meta';
    if (rest.endsWith(':/content')) { op = 'content'; rest = rest.slice(0, -9); }
    else if (rest.endsWith(':/children')) { op = 'children'; rest = rest.slice(0, -10); }
    return { kind: 'path', path: rest, op };
  }
  if (p === '/__dump') return { kind: 'dump' };
  if ((m = p.match(/^\/__dl\/(.+)$/))) return { kind: 'dl', id: m[1] };
  return { kind: 'unknown' };
}
http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const body = Buffer.concat(chunks), q = parse(req.url);
    const json = (o, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(o)); };
    if (q.kind === 'dl') { const f = [...files.values()].find(f => f.id === q.id); res.writeHead(f ? 200 : 404, { 'Access-Control-Allow-Origin': '*' }); return res.end(f ? f.bytes : ''); }   // pre-signed: no sign-in needed
    if (q.kind === 'dump') return json([...files.entries()].map(([p, f]) => ({ p, text: f.bytes.toString('latin1').slice(0, 4000) })));
    if (req.headers['authorization'] !== 'Bearer TESTTOKEN') return json({}, 401);
    const DL = id => req.headers['origin'] ? 'https://fake.microsoftpersonalcontent.com/__dl/' + id : 'http://localhost:8790/__dl/' + id;
    const redirect = id => { res.writeHead(302, { Location: DL(id), 'Access-Control-Allow-Origin': '*' }); return res.end(); };
    if (q.kind === 'byid') { const f = [...files.values()].find(f => f.id === q.id); if (!f) return json({}, 404); return redirect(f.id); }
    if (q.kind !== 'path') return json({ error: 'unknown' }, 400);
    if (req.method === 'PUT' && q.op === 'content') {
      const prev = files.get(q.path);
      const f = { id: prev ? prev.id : 'F' + (nid++), eTag: '"e' + (etagN++) + '"', bytes: body };
      files.set(q.path, f); return json({ id: f.id, eTag: f.eTag, name: q.path.split('/').pop() });
    }
    if (req.method === 'DELETE') { files.delete(q.path); res.writeHead(204); return res.end(); }
    if (q.op === 'children') {
      const kids = [...files.entries()].filter(([p]) => p.startsWith(q.path + '/')).map(([p, f]) => ({ id: f.id, eTag: f.eTag, name: p.slice(q.path.length + 1), '@microsoft.graph.downloadUrl': DL(f.id) }));
      return kids.length ? json({ value: kids }) : json({ error: { code: 'itemNotFound' } }, 404);
    }
    const f = files.get(q.path);
    if (!f) return json({ error: { code: 'itemNotFound' } }, 404);
    if (q.op === 'content') return redirect(f.id);
    return json({ id: f.id, eTag: f.eTag, '@microsoft.graph.downloadUrl': DL(f.id) });
  });
}).listen(8790, () => console.log('fake graph on 8790'));

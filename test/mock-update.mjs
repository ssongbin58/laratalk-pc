import http from 'node:http';
import zlib from 'node:zlib';

export function makeUpdateArchive(entries) {
  const chunks = [];
  for (const [name, body] of entries) {
    const data = Buffer.from(body);
    const header = Buffer.alloc(512);
    header.write('repo/' + name, 0, 100);
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12);
    header.write('0', 156);
    header.fill(32, 148, 156);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

export async function mockUpdate(entries, { delay = 0, failDownload = false } = {}) {
  let downloads = 0;
  const archive = makeUpdateArchive(entries);
  const server = http.createServer((req, res) => {
    setTimeout(() => {
      if (req.url === '/commits') {
        res.writeHead(req.headers['if-none-match'] === '"new"' ? 304 : 200, { 'content-type': 'application/json', etag: '"new"' });
        res.end(JSON.stringify({ sha: 'e'.repeat(40) }));
      } else {
        downloads++;
        res.writeHead(failDownload && downloads === 1 ? 503 : 200);
        res.end(archive);
      }
    }, delay);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    api: base + '/commits', tarball: base + '/archive',
    downloads: () => downloads,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}

#!/usr/bin/env node
const dgram = require('dgram');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { parseArgs } = require('util');

const options = {
  root: { type: 'string', default: '.' },
  ip: { type: 'string' },
  bind: { type: 'string' },
  port: { type: 'string', default: '443' },
  'dns-port': { type: 'string', default: '53' },
  upstream: { type: 'string', default: '8.8.8.8' },
  cert: { type: 'string' },
  log: { type: 'string' },
  // Where to send requests that do not resolve to a local file (302 instead of
  // 404). Turns this host into DNS+HTTPS only: the PS5 loads the GitHub Pages
  // copy while the certificate and DNS point at this machine.
  redirect: { type: 'string' },
};
const { values: args } = parseArgs({ options, allowPositionals: false });

// Pick the IPv4 the PC actually uses for the LAN when --ip is omitted.
//
// The naive "first non-loopback IPv4" scan is wrong on machines with a VPN or
// virtual adapter: Radmin VPN / Tailscale / VirtualBox interfaces are listed
// first and the PS5 cannot reach them. Asking the OS which source address it
// would use to reach the Internet (the default-route interface) gives the real
// LAN address; the interface scan stays as a fallback.
const VIRTUAL_IFACE = /vpn|tailscale|zerotier|hamachi|radmin|virtualbox|vmware|hyper-v|vethernet|wsl|docker|loopback|tunnel|tap|tun/i;

function detect_ip() {
  try {
    // No packet is sent: connect() on a UDP socket only does a route lookup.
    const probe = require('dgram').createSocket('udp4');
    let found = null;
    try {
      probe.connect(80, '8.8.8.8');
      const addr = probe.address();
      if (addr && addr.address) found = addr.address;
    } catch (ignore_probe) {}
    try { probe.close(); } catch (ignore_close) {}
    if (found) return { ip: found, source: 'default route' };
  } catch (ignore_udp) {}

  const interfaces = os.networkInterfaces();
  let fallback = null;
  for (const name of Object.keys(interfaces)) {
    if (VIRTUAL_IFACE.test(name)) continue;
    for (const entry of interfaces[name] || []) {
      if (entry && entry.family === 'IPv4' && !entry.internal) {
        if (!fallback) fallback = entry.address;
      }
    }
  }
  if (fallback) return { ip: fallback, source: 'interface scan' };

  for (const name of Object.keys(interfaces)) {
    for (const entry of interfaces[name] || []) {
      if (entry && entry.family === 'IPv4' && !entry.internal) {
        return { ip: entry.address, source: 'interface scan (virtual adapter)' };
      }
    }
  }
  return null;
}

const detected = args.ip ? { ip: args.ip, source: '--ip' } : detect_ip();
const ip = detected && detected.ip;
if (!ip) {
  console.error('missing --ip <host LAN address> (autodetect found no IPv4 interface)');
  process.exit(1);
}
if (!args.ip) {
  console.log(`[host] --ip not given, using detected address ${ip} (${detected.source})`);
}
const root = path.resolve(args.root);
const bind = args.bind || ip;
const port = Number(args.port);
const dnsPort = Number(args['dns-port']);
const upstream = args.upstream;
const certPath = args.cert || path.join(root, 'certs', 'localhost.pem');
const logFile = args.log || null;
const redirect = args.redirect || null;

const HOST_MATCH = 'manuals.playstation';
const BLOCK_MATCHES = ['playstation', 'sonyentertainmentnetwork', 'scea'];
const QTYPE_A = 1;
const QCLASS_IN = 1;
const RESPONSE_FLAGS = 0x8580;
const NXDOMAIN_FLAGS = 0x8183;

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.elf': 'application/octet-stream',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  if (logFile) {
    fs.appendFileSync(logFile, line + '\n');
  }
}

function readName(message, offset) {
  const labels = [];
  let position = offset;
  let endOffset = null;
  let jumps = 0;
  while (true) {
    if (position >= message.length) {
      throw new Error('truncated name');
    }
    const length = message[position];
    if (length === 0) {
      position += 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (position + 1 >= message.length) {
        throw new Error('truncated pointer');
      }
      if (endOffset === null) {
        endOffset = position + 2;
      }
      jumps += 1;
      if (jumps > 16) {
        throw new Error('compression loop');
      }
      position = ((length & 0x3f) << 8) | message[position + 1];
      continue;
    }
    if (length & 0xc0) {
      throw new Error('unsupported label');
    }
    if (position + 1 + length > message.length) {
      throw new Error('truncated label');
    }
    labels.push(message.subarray(position + 1, position + 1 + length).toString('ascii'));
    position += length + 1;
  }
  return { name: labels.join('.'), endOffset: endOffset === null ? position : endOffset };
}

function parseQuestion(message) {
  if (message.length < 12) {
    throw new Error('short header');
  }
  const id = message.subarray(0, 2);
  const flags = message.readUInt16BE(2);
  const qdcount = message.readUInt16BE(4);
  const { name, endOffset } = readName(message, 12);
  if (endOffset + 4 > message.length) {
    throw new Error('truncated question');
  }
  const qtype = message.readUInt16BE(endOffset);
  const qclass = message.readUInt16BE(endOffset + 2);
  return { id, flags, qdcount, name, qtype, qclass, questionEnd: endOffset + 4 };
}

function buildResponse(id, flags, counts, question, answer) {
  const header = Buffer.alloc(12);
  id.copy(header, 0);
  header.writeUInt16BE(flags, 2);
  header.writeUInt16BE(counts[0], 4);
  header.writeUInt16BE(counts[1], 6);
  header.writeUInt16BE(counts[2], 8);
  header.writeUInt16BE(counts[3], 10);
  return Buffer.concat([header, question, answer || Buffer.alloc(0)]);
}

function answerA(id, question, answerIp) {
  const record = Buffer.alloc(16);
  record.writeUInt16BE(0xc00c, 0);
  record.writeUInt16BE(QTYPE_A, 2);
  record.writeUInt16BE(QCLASS_IN, 4);
  record.writeUInt32BE(1, 6);
  record.writeUInt16BE(4, 10);
  answerIp.split('.').forEach((part, index) => record.writeUInt8(Number(part), 12 + index));
  return buildResponse(id, RESPONSE_FLAGS, [1, 1, 0, 0], question, record);
}

function nxdomain(id, question) {
  return buildResponse(id, NXDOMAIN_FLAGS, [1, 0, 0, 0], question);
}

function forward(message) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      socket.close();
      resolve(null);
    }, 3000);
    socket.once('message', (response) => {
      clearTimeout(timer);
      socket.close();
      resolve(response);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      socket.close();
      resolve(null);
    });
    socket.send(message, 53, upstream, (error) => {
      if (error) {
        clearTimeout(timer);
        socket.close();
        resolve(null);
      }
    });
  });
}

async function handleDnsQuery(message) {
  let query;
  try {
    query = parseQuestion(message);
  } catch (error) {
    return null;
  }
  if (query.flags & 0x8000) {
    return null;
  }
  if (((query.flags >> 11) & 0x0f) !== 0) {
    return null;
  }
  if (query.qdcount !== 1 || query.qclass !== QCLASS_IN) {
    return null;
  }
  const question = message.subarray(12, query.questionEnd);
  const domain = query.name.replace(/\.$/, '').toLowerCase();
  if (domain.includes(HOST_MATCH)) {
    log(`dns match ${query.name} -> ${ip}`);
    return answerA(query.id, question, ip);
  }
  if (BLOCK_MATCHES.some((token) => domain.includes(token))) {
    return nxdomain(query.id, question);
  }
  const response = await forward(message);
  if (!response) {
    log(`dns miss ${query.name}`);
    return nxdomain(query.id, question);
  }
  return response;
}

function resolveFile(pathname) {
  const candidates = [];
  const stripped = pathname.replace(/^\/document\/[^/]+\/ps5/, '/document/en/ps5');
  if (stripped.startsWith('/document/')) {
    candidates.push(path.join(root, stripped));
    candidates.push(path.join(root, stripped.slice('/document/'.length)));
  } else {
    candidates.push(path.join(root, stripped));
  }
  const shortPath = stripped.replace(/^\/document\/en\/ps5(?=\/|$)/, '') || '/';
  candidates.push(path.join(root, shortPath));
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      continue;
    }
    try {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) {
        return resolved;
      }
      if (stat.isDirectory()) {
        const index = path.join(resolved, 'index.html');
        if (fs.existsSync(index) && fs.statSync(index).isFile()) {
          return index;
        }
      }
    } catch (error) {}
  }
  return null;
}

// The cert is read as key+cert from one PEM (hence the same path in -keyout and
// -out). A missing file is generated on the fly so a fresh clone just works;
// the SAN is required because the PS5 checks the host name it navigated to.
function ensure_cert(file) {
  if (fs.existsSync(file)) {
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  log(`cert ${file} missing, generating with openssl`);
  const cmd = 'openssl';
  const argv = [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', file,
    '-out', file,
    '-days', '3650',
    '-subj', '/CN=manuals.playstation.net',
    '-addext', 'subjectAltName=DNS:manuals.playstation.net',
  ];
  try {
    execFileSync(cmd, argv, { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    const detail = error && error.stderr ? String(error.stderr).trim().split('\n').slice(-1)[0] : String(error);
    console.error(`failed to generate cert ${file}: ${detail}`);
    console.error(`run manually:\n  ${cmd} ${argv.join(' ')}`);
    console.error('(openssl 1.1.1+ is needed for -addext; on older builds add -extensions instead)');
    process.exit(1);
  }
  if (!fs.existsSync(file)) {
    console.error(`failed to generate cert ${file}: openssl produced no output`);
    process.exit(1);
  }
}

ensure_cert(certPath);

const server = https.createServer(
  { key: fs.readFileSync(certPath), cert: fs.readFileSync(certPath) },
  (req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
    } catch (error) {
      log(`${req.method} ${req.url} 400`);
      res.writeHead(400);
      res.end('bad request');
      return;
    }
    if (req.method === 'POST') {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 65536) {
          chunks.push(chunk);
        }
      });
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8').replace(/\s+/g, ' ').slice(0, 800);
        log(`POST ${req.url} ${size} ${body}`);
        res.writeHead(204);
        res.end();
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      log(`${req.method} ${req.url} 405`);
      res.writeHead(405);
      res.end('method not allowed');
      return;
    }
    const file = resolveFile(pathname);
    if (!file) {
      if (redirect) {
        // DNS+HTTPS only mode: the local root has no such file, so hand the
        // request to the real site (e.g. the GitHub Pages copy of ElNino).
        log(`${req.method} ${pathname} 302 -> ${redirect}`);
        res.writeHead(302, { 'Location': redirect, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      log(`${req.method} ${pathname} 404`);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const stat = fs.statSync(file);
    log(`${req.method} ${pathname} 200 ${path.relative(root, file)}`);
    res.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Length': stat.size,
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file).pipe(res);
  }
);

server.on('error', (error) => {
  log(`https bind failed on ${bind}:${port}: ${error.message}`);
  process.exit(1);
});

server.listen(port, bind, () => {
  log(`https ${ip}:${port} root=${root}${redirect ? ` redirect=${redirect}` : ''}`);
});

const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
udp.on('message', async (message, rinfo) => {
  try {
    const response = await handleDnsQuery(message);
    if (response) {
      udp.send(response, rinfo.port, rinfo.address);
    }
  } catch (error) {
    log(`dns error ${error.message}`);
  }
});
udp.on('error', (error) => {
  log(`dns bind failed on ${bind}:${dnsPort}: ${error.message}`);
  process.exit(1);
});
udp.bind(dnsPort, bind, () => {
  log(`dns ${bind}:${dnsPort} upstream=${upstream}`);
});

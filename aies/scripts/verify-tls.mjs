#!/usr/bin/env node
import tls from 'node:tls';

const targetArg = process.argv[2];
if (!targetArg) {
  console.error('Usage: node scripts/verify-tls.mjs <https://your-domain.example.com>');
  process.exit(1);
}

const parsedUrl = new URL(targetArg.startsWith('http') ? targetArg : `https://${targetArg}`);
const host = parsedUrl.hostname;
const port = Number(parsedUrl.port || 443);

function inspectTls(hostname, portNum) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: hostname,
        port: portNum,
        servername: hostname,
        rejectUnauthorized: true,
        timeout: 8000,
      },
      () => {
        const protocol = socket.getProtocol();
        const cipher = socket.getCipher();
        const chain = [];
        let cert = socket.getPeerCertificate(true);
        const seen = new Set();

        while (cert && Object.keys(cert).length > 0 && !seen.has(cert.fingerprint256)) {
          seen.add(cert.fingerprint256);
          chain.push({
            subject: cert.subject,
            issuer: cert.issuer,
            valid_from: cert.valid_from,
            valid_to: cert.valid_to,
            san: cert.subjectaltname,
            fingerprint256: cert.fingerprint256,
          });
          cert = cert.issuerCertificate;
        }

        socket.end();
        resolve({ host: hostname, port: portNum, protocol, cipher, chain });
      },
    );

    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error(`TLS connection timed out for ${hostname}:${portNum}`));
    });
    socket.on('error', (err) => reject(err));
  });
}

try {
  const report = await inspectTls(host, port);
  const leaf = report.chain[0];
  const allIssuers = report.chain
    .map((c) => `${c.issuer?.O ?? ''} ${c.issuer?.CN ?? ''}`.toLowerCase())
    .join(' | ');

  const isLetsEncrypt =
    allIssuers.includes("let's encrypt") ||
    allIssuers.includes('isrg root') ||
    allIssuers.includes('r3') ||
    allIssuers.includes('e5') ||
    allIssuers.includes('e6') ||
    allIssuers.includes('r10') ||
    allIssuers.includes('r11');

  console.log(
    JSON.stringify(
      {
        host: report.host,
        port: report.port,
        tlsProtocol: report.protocol,
        chainLength: report.chain.length,
        leafSubject: leaf?.subject,
        leafIssuer: leaf?.issuer,
        validFrom: leaf?.valid_from,
        validTo: leaf?.valid_to,
        san: leaf?.san,
        letsEncryptDetected: isLetsEncrypt,
        alexaAccountLinkingWarning: isLetsEncrypt
          ? "CRITICAL: Let's Encrypt detected in certificate chain. Amazon Alexa Account Linking explicitly excludes Let's Encrypt CAs on OAuth endpoints. Attach a custom domain fronted by an Amazon-approved CA (e.g., Cloudflare Advanced/Google Trust Services/DigiCert/Sectigo/AWS ACM) before certifying Alexa Account Linking."
          : 'No Let’s Encrypt CA detected in chain; verify root CA against Amazon’s official Alexa Account Linking trusted CA list.',
      },
      null,
      2,
    ),
  );

  if (isLetsEncrypt) {
    process.exitCode = 2;
  }
} catch (err) {
  console.error('TLS inspection failed:', err instanceof Error ? err.message : err);
  process.exit(1);
}

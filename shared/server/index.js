"use strict";
/**
 * The HTTP(S) server a service listens on.
 *
 *   const server = createServer(app).listen(port, host, () => ...);
 *
 * LISTEN_PROTOCOL=HTTPS (set from crm-compute-TargetProtocol in AWS) serves TLS,
 * so traffic from the ALB to the container is encrypted too. The certificate is
 * self-signed and made at startup: the ALB does not validate target certificates,
 * and making it here keeps the private key out of the image and gives every task
 * its own key. Unset or HTTP (local runs, tests) serves plain HTTP.
 */
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const { getConfig } = require("../config");
const { logger } = require("../logging");

const CERT_DAYS = 365;

/** A new RSA key and a self-signed server certificate for it, both PEM. */
function selfSignedCertificate(commonName) {
    const forge = require("node-forge");
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs1", format: "pem" },
    });
    const cert = forge.pki.createCertificate();
    cert.publicKey = forge.pki.publicKeyFromPem(publicKey);
    // A leading 01 keeps the serial positive, as X.509 requires.
    cert.serialNumber = "01" + crypto.randomBytes(15).toString("hex");
    const now = Date.now();
    cert.validity.notBefore = new Date(now - 60 * 60 * 1000); // allows for clock skew
    cert.validity.notAfter = new Date(now + CERT_DAYS * 24 * 60 * 60 * 1000);
    const name = [{ name: "commonName", value: commonName }];
    cert.setSubject(name);
    cert.setIssuer(name);
    cert.setExtensions([
        { name: "basicConstraints", cA: false },
        { name: "keyUsage", critical: true, digitalSignature: true, keyEncipherment: true },
        { name: "extKeyUsage", serverAuth: true },
        { name: "subjectAltName", altNames: [{ type: 2, value: commonName }] },
    ]);
    cert.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
    return { key: privateKey, cert: forge.pki.certificateToPem(cert) };
}

/** An http.Server, or an https.Server when LISTEN_PROTOCOL=HTTPS. Call .listen() on it. */
function createServer(app) {
    const { listenProtocol, serviceName } = getConfig();
    if (listenProtocol === "HTTP") return http.createServer(app);
    if (listenProtocol !== "HTTPS") {
        throw new Error("LISTEN_PROTOCOL must be HTTP or HTTPS");
    }
    const server = https.createServer(
        { ...selfSignedCertificate(serviceName), minVersion: "TLSv1.2" },
        app,
    );
    logger.info("Serving HTTPS with a self-signed certificate");
    return server;
}

module.exports = { createServer };

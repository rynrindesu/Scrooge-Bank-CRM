'use strict';
const { EventEmitter } = require('node:events');

function createReq({ method = 'GET', path = '/', headers = {}, body } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, path, url: path, originalUrl: path, headers: lower, body };
}

function createRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = undefined;
  res.ended = false;
  res.headersSent = false;
  res.writableFinished = false;
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.getHeader = (k) => res.headers[k.toLowerCase()];
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; res.ended = true; res.writableFinished = true; res.emit('finish'); return res; };
  res.end = (data) => { if (data) res.body = data; res.ended = true; res.writableFinished = true; res.emit('finish'); return res; };
  return res;
}

/** Run a middleware and resolve with whatever it passed to next() (or undefined if it responded). */
function run(mw, req, res) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    res.once('finish', () => finish(undefined));
    Promise.resolve(mw(req, res, (err) => finish({ nextCalled: true, err }))).catch((e) => finish({ thrown: e }));
  });
}

module.exports = { createReq, createRes, run };

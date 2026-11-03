'use strict';

const { createHandler } = require('./src/handler');
const { processSummary, markFailed, isPermanent } = require('./src/summary');

exports.handler = createHandler({ processSummary, markFailed, isPermanent });

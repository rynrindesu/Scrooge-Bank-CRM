'use strict';

const { createHandler } = require('./src/handler');
const { processSummary } = require('./src/summary');

exports.handler = createHandler({ processSummary });

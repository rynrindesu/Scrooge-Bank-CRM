"use strict";
// npm test: the Python unittest suite in tests/ (see run-python.js for how Python is found).
const { runPython } = require("./run-python");

process.exit(runPython(["-m", "unittest", "discover", "-s", "tests", "-v"]));

"use strict";

/**
 * A throwaway PostgreSQL server for integration tests. Reusable: later database tests can start their own.
 *
 * It is isolated from every other PostgreSQL on the machine:
 *  - its data lives in a new directory under the operating system's temp folder, outside the repository;
 *  - it listens on 127.0.0.1 on a free port picked for this run (never 5432), with no Unix socket;
 *  - it is started from the PostgreSQL binaries only. Nothing here connects to, or changes, any server
 *    that is already running.
 * stop() shuts it down and deletes its directory, so every run starts from nothing and leaves nothing behind.
 *
 * It needs the PostgreSQL server binaries (initdb, pg_ctl, postgres), e.g. `brew install postgresql@14`.
 * They are found on PATH, in the usual Homebrew and Debian locations, or in PG_BIN_DIR if set. All
 * three are taken from ONE directory: initdb refuses to work unless postgres is next to it, and some
 * packages (Homebrew's libpq, for example) put an initdb on PATH that has no postgres beside it.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const BINARIES = ["initdb", "pg_ctl", "postgres"];
const DIR_PREFIX = "crm-ingestion-pg-";
const DEFAULT_POSTGRES_PORT = 5432;

function globDirs(parent, namePrefix, sub) {
    try {
        return fs
            .readdirSync(parent)
            .filter((name) => name.startsWith(namePrefix))
            .map((name) => path.join(parent, name, sub));
    } catch {
        return [];
    }
}

function candidateDirs() {
    const fromEnv = process.env.PG_BIN_DIR ? [process.env.PG_BIN_DIR] : [];
    const onPath = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    return [
        ...fromEnv,
        ...onPath,
        ...globDirs("/opt/homebrew/opt", "postgresql@", "bin"),
        "/opt/homebrew/opt/libpq/bin",
        ...globDirs("/usr/local/opt", "postgresql@", "bin"),
        ...globDirs("/usr/lib/postgresql", "", "bin"),
    ];
}

function isExecutable(file) {
    try {
        fs.accessSync(file, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * The first directory that holds initdb, pg_ctl AND postgres. A directory with only some of them
 * (a client-only package) is skipped. `dirs` can be replaced in tests.
 */
function findPostgresBinDir(dirs = candidateDirs()) {
    for (const dir of dirs) {
        if (BINARIES.every((name) => isExecutable(path.join(dir, name)))) return dir;
    }
    throw new Error(
        `Cannot find a folder holding all of the PostgreSQL server programs (${BINARIES.join(", ")}). Install ` +
            'PostgreSQL (for example "brew install postgresql@14") or set PG_BIN_DIR to the folder that holds them.',
    );
}

function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

/** Delete the server's directory, but only if it really is one this helper made under the temp folder. */
function removeServerDir(rootDir) {
    const tmp = fs.realpathSync(os.tmpdir());
    const isOurs = path.dirname(rootDir) === tmp && path.basename(rootDir).startsWith(DIR_PREFIX);
    if (!isOurs) throw new Error(`Refusing to delete ${rootDir}: it is not a directory this helper created`);
    fs.rmSync(rootDir, { recursive: true, force: true });
}

/**
 * Start a fresh, isolated PostgreSQL server.
 * @param {{ port?: number }} [options]  a port to use instead of a free one; 5432 is refused
 * @returns {Promise<{ host: string, port: number, dataDir: string, stop: () => void }>}
 *   Connect as user "postgres" (trust authentication, no real password needed) to database "postgres".
 */
async function startIsolatedPostgres({ port } = {}) {
    if (port === DEFAULT_POSTGRES_PORT) {
        throw new Error("Refusing to use port 5432, the default PostgreSQL port: this helper only starts its own server");
    }
    const binDir = findPostgresBinDir();
    const initdb = path.join(binDir, "initdb");
    const pgCtl = path.join(binDir, "pg_ctl");

    const chosenPort = port || (await freePort());
    const rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), DIR_PREFIX)));
    const dataDir = path.join(rootDir, "data");
    const logFile = path.join(rootDir, "postgres.log");
    const env = { ...process.env, LC_ALL: "C", PATH: `${binDir}${path.delimiter}${process.env.PATH || ""}` };

    let started = false;
    const stop = () => {
        if (started) {
            try {
                execFileSync(pgCtl, ["-D", dataDir, "-m", "immediate", "-w", "stop"], { env, stdio: "pipe" });
            } catch {
                // already stopped
            }
            started = false;
        }
        removeServerDir(rootDir);
    };

    try {
        execFileSync(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C", "--no-sync"], {
            env,
            stdio: "pipe",
        });
        // -k '' : no Unix socket (macOS temp paths are too long for one), 127.0.0.1 only, speed over durability.
        const options = `-p ${chosenPort} -k '' -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off`;
        execFileSync(pgCtl, ["-D", dataDir, "-l", logFile, "-w", "-t", "60", "-o", options, "start"], { env, stdio: "pipe" });
        started = true;
    } catch (err) {
        let log = "";
        try {
            log = fs.readFileSync(logFile, "utf8").split("\n").slice(-15).join("\n");
        } catch {
            // no log yet
        }
        stop();
        throw new Error(`Could not start the isolated PostgreSQL server: ${err.message}\n${log}`);
    }

    // If the test run is killed part-way, still shut the server down and remove its directory.
    process.once("exit", () => {
        try {
            stop();
        } catch {
            // best effort
        }
    });

    return { host: "127.0.0.1", port: chosenPort, dataDir, stop };
}

module.exports = { startIsolatedPostgres, findPostgresBinDir };

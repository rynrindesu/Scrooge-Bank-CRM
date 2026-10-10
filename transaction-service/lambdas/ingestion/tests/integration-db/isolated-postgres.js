"use strict";

/**
 * Starts a throwaway PostgreSQL 16 server in a Docker container, for the integration tests.
 *
 *  - A new container each time: random name, label "crm-ingestion-test-db", the official postgres image pinned by digest
 *    (PostgreSQL 16.15, the same version as the team's Aurora).
 *  - Only reachable from this computer (127.0.0.1), on a free random port, never 5432.
 *  - Data is kept in memory, so nothing is written to disk.
 *  - stop() removes only this container. This file never touches other containers or servers.
 *
 * Needs Docker running. The first run downloads the image (about 110 MB).
 * Log in as user "postgres" to database "postgres" with no password. That is fine here: the server is local-only and
 * lives for one test file.
 *
 * If a test run is killed before it cleans up, remove the leftovers with:
 *   npm run db:clean-test --workspace @crm/ingestion
 */
const { execFileSync, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const os = require("node:os");
const { Client } = require("pg");

// postgres:16-alpine (PostgreSQL 16.15), pinned by the digest of its multi-architecture index so everyone gets the same image.
const IMAGE = "postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea";
const LABEL = "crm-ingestion-test-db";
const NAME_PREFIX = "crm-ingestion-test-pg-";
const CONTAINER_PORT = 5432;
const DEFAULT_POSTGRES_PORT = 5432;
const READY_TIMEOUT_MS = 90000;

/** Only containers made by this helper may ever be stopped or removed by it. */
function assertOurContainer(name) {
    if (typeof name !== "string" || !name.startsWith(NAME_PREFIX)) {
        throw new Error(`Refusing to touch container "${name}": it is not one this helper created`);
    }
}

/** The `docker run` arguments for one throwaway server. */
function buildRunArgs(name, image = IMAGE) {
    assertOurContainer(name);
    return [
        "run", "-d", "--rm",
        "--name", name,
        "--label", `${LABEL}=true`,
        "-p", `127.0.0.1::${CONTAINER_PORT}`, // local only, and Docker picks a free host port
        "-e", "POSTGRES_USER=postgres",
        "-e", "POSTGRES_DB=postgres",
        "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
        "--tmpfs", "/var/lib/postgresql/data",
        "--security-opt", "no-new-privileges:true",
        image,
        // Speed over durability: this data is thrown away.
        "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off",
    ];
}

/**
 * Read the host address and port from `docker port <name> 5432/tcp` output such as "127.0.0.1:49153".
 * Anything that is not local, or is the default PostgreSQL port, is refused.
 */
function parseHostPort(output) {
    const lines = String(output).split("\n").map((line) => line.trim()).filter(Boolean);
    const match = lines.map((line) => /^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/.exec(line)).find(Boolean);
    if (!match) throw new Error(`Cannot read the container's published port from: ${JSON.stringify(String(output).trim())}`);
    const [, host, portText] = match;
    const port = Number(portText);
    if (host !== "127.0.0.1") throw new Error(`The container is published on ${host}, not on 127.0.0.1 only`);
    if (port === DEFAULT_POSTGRES_PORT) throw new Error("Refusing to use port 5432, the default PostgreSQL port");
    return { host, port };
}

/** A clear message for the usual ways `docker run` fails. */
function explainDockerFailure(err) {
    if (err && err.code === "ENOENT") {
        return "Docker was not found. Install Docker (Docker Desktop on Mac and Windows) and make sure the `docker` command works.";
    }
    const stderr = String((err && err.stderr) || "").trim();
    if (/cannot connect to the docker daemon|is the docker daemon running|error during connect/i.test(stderr)) {
        return "Docker is installed but not running. Start Docker (Docker Desktop) and try again.";
    }
    if (/unable to find image|pull access denied|manifest unknown|no matching manifest/i.test(stderr)) {
        return `The PostgreSQL image could not be downloaded. Check the internet connection, or run: docker pull ${IMAGE}`;
    }
    return `docker run failed: ${stderr.split("\n").slice(-3).join(" ") || (err && err.message)}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait until PostgreSQL answers over the published port. The image first starts a temporary server (reachable only by
 * socket), then the real one, so a working TCP login means the real server. Two answers in a row guard against the switch.
 */
async function waitUntilReady({ host, port }, isStillRunning) {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let answers = 0;
    let lastError;
    while (Date.now() < deadline) {
        if (!isStillRunning()) throw new Error("The PostgreSQL container stopped while starting");
        const client = new Client({ host, port, user: "postgres", database: "postgres", connectionTimeoutMillis: 2000 });
        client.on("error", () => {});
        try {
            await client.connect();
            await client.query("SELECT 1");
            answers += 1;
            if (answers >= 2) return;
        } catch (err) {
            answers = 0;
            lastError = err;
        } finally {
            await client.end().catch(() => {});
        }
        await sleep(answers > 0 ? 700 : 300);
    }
    throw new Error(`PostgreSQL did not become ready within ${READY_TIMEOUT_MS / 1000} s${lastError ? ` (last error: ${lastError.code || lastError.message})` : ""}`);
}

/** True if the container exists (running or not). */
function containerExists(name, { docker = "docker" } = {}) {
    assertOurContainer(name);
    return spawnSync(docker, ["inspect", "--type", "container", name], { stdio: "ignore" }).status === 0;
}

/** `docker inspect` of one of our containers, parsed. */
function inspectContainer(name, { docker = "docker" } = {}) {
    assertOurContainer(name);
    return JSON.parse(execFileSync(docker, ["inspect", "--type", "container", name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))[0];
}

/**
 * Start a fresh, isolated PostgreSQL server.
 * @returns {Promise<{ host: string, port: number, containerName: string, stop: () => void }>}
 *   Connect as user "postgres" (trust authentication) to database "postgres". stop() is synchronous and safe to call twice.
 */
async function startIsolatedPostgres({ docker = "docker", image = IMAGE } = {}) {
    const containerName = `${NAME_PREFIX}${crypto.randomBytes(6).toString("hex")}`;

    try {
        execFileSync(docker, buildRunArgs(containerName, image), { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
        throw new Error(explainDockerFailure(err));
    }

    let removed = false;
    const stop = () => {
        if (removed) return;
        removed = true;
        try {
            execFileSync(docker, ["rm", "-f", "-v", containerName], { stdio: ["ignore", "pipe", "pipe"] });
        } catch (err) {
            if (!/no such container/i.test(String((err && err.stderr) || ""))) throw err; // already gone is fine
        }
    };

    // If the test run is killed part-way, still remove the container.
    const cleanUp = () => {
        try {
            stop();
        } catch {
            // best effort
        }
    };
    process.once("exit", cleanUp);
    for (const signal of ["SIGINT", "SIGTERM"]) {
        process.once(signal, () => {
            cleanUp();
            process.exit(128 + os.constants.signals[signal]);
        });
    }

    try {
        const location = parseHostPort(execFileSync(docker, ["port", containerName, `${CONTAINER_PORT}/tcp`], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
        const isStillRunning = () => spawnSync(docker, ["inspect", "-f", "{{.State.Running}}", containerName], { encoding: "utf8" }).stdout.trim() === "true";
        await waitUntilReady(location, isStillRunning);
        return { host: location.host, port: location.port, containerName, stop };
    } catch (err) {
        let logs = "";
        try {
            logs = spawnSync(docker, ["logs", "--tail", "15", containerName], { encoding: "utf8" }).stderr || "";
        } catch {
            // no logs
        }
        cleanUp();
        throw new Error(`Could not start the isolated PostgreSQL container: ${err.message}${logs ? `\n${logs.trim()}` : ""}`);
    }
}

/** Names of containers this helper made (running or not), found by label AND name prefix. */
function listTestContainers({ docker = "docker" } = {}) {
    const out = execFileSync(docker, ["ps", "-a", "--filter", `label=${LABEL}=true`, "--format", "{{.Names}}"], { encoding: "utf8" });
    return out.split("\n").map((line) => line.trim()).filter((name) => name.startsWith(NAME_PREFIX));
}

/** Remove leftover test containers: only those with our label and name prefix. Returns their names. */
function removeLeftoverTestContainers({ docker = "docker" } = {}) {
    const names = listTestContainers({ docker });
    for (const name of names) {
        assertOurContainer(name);
        execFileSync(docker, ["rm", "-f", "-v", name], { stdio: "pipe" });
    }
    return names;
}

if (require.main === module) {
    if (process.argv.includes("--clean")) {
        try {
            const removed = removeLeftoverTestContainers();
            console.log(removed.length ? `Removed ${removed.length} leftover test container(s): ${removed.join(", ")}` : "No leftover test containers.");
        } catch (err) {
            console.error(explainDockerFailure(err));
            process.exitCode = 1;
        }
    } else {
        console.error("Usage: node tests/integration-db/isolated-postgres.js --clean");
        process.exitCode = 2;
    }
}

module.exports = {
    startIsolatedPostgres,
    containerExists,
    inspectContainer,
    removeLeftoverTestContainers,
    listTestContainers,
    buildRunArgs,
    parseHostPort,
    explainDockerFailure,
    IMAGE,
    LABEL,
    NAME_PREFIX,
};

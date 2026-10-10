"use strict";
// Unit test of the pure parts of the isolated-PostgreSQL helper (tests/integration-db/isolated-postgres.js): the
// `docker run` arguments, reading the published port, and the error messages. It needs no Docker; the container itself
// is covered by the database integration tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    startIsolatedPostgres,
    buildRunArgs,
    parseHostPort,
    explainDockerFailure,
    containerExists,
    inspectContainer,
    IMAGE,
    LABEL,
    NAME_PREFIX,
} = require("./integration-db/isolated-postgres");

const NAME = `${NAME_PREFIX}abc123`;

test("the image is the official PostgreSQL 16 image, pinned by digest", () => {
    assert.match(IMAGE, /^postgres:16-alpine@sha256:[0-9a-f]{64}$/);
});

test("the container is published on 127.0.0.1 only, on a port Docker picks: never 5432, never every interface", () => {
    const args = buildRunArgs(NAME);
    const published = args[args.indexOf("-p") + 1];
    assert.equal(published, "127.0.0.1::5432", "an empty host port means Docker picks a free one");
    assert.equal(args.filter((a) => a === "-p").length, 1, "one published port");
    assert.doesNotMatch(args.join(" "), /0\.0\.0\.0|5432:5432|--network host|--publish-all|-P\b/);
});

test("the container is disposable: removed on exit, in-memory data, labelled, no volumes, no host folders", () => {
    const args = buildRunArgs(NAME);
    assert.ok(args.includes("--rm"));
    assert.equal(args[args.indexOf("--tmpfs") + 1], "/var/lib/postgresql/data");
    assert.equal(args[args.indexOf("--label") + 1], `${LABEL}=true`);
    assert.equal(args[args.indexOf("--name") + 1], NAME);
    assert.ok(args.includes("no-new-privileges:true"));
    assert.ok(!args.some((a) => a === "-v" || a === "--volume" || a === "--mount" || a === "--privileged"), "no volume, bind mount or privileged mode");
});

test("it logs in as postgres to database postgres without a password, like the tests expect", () => {
    const args = buildRunArgs(NAME);
    for (const setting of ["POSTGRES_USER=postgres", "POSTGRES_DB=postgres", "POSTGRES_HOST_AUTH_METHOD=trust"]) assert.ok(args.includes(setting), setting);
});

test("it will not name, stop or inspect a container this helper did not create", () => {
    for (const name of ["labs-orders-1", "crm-ingestion-local-postgres", "crm-ingestion-local-sftp", "", undefined, null, "postgres"]) {
        assert.throws(() => buildRunArgs(name), /not one this helper created/, String(name));
        assert.throws(() => containerExists(name), /not one this helper created/, String(name));
        assert.throws(() => inspectContainer(name), /not one this helper created/, String(name));
    }
});

test("parseHostPort reads the port Docker chose", () => {
    assert.deepEqual(parseHostPort("127.0.0.1:49153\n"), { host: "127.0.0.1", port: 49153 });
    assert.deepEqual(parseHostPort("127.0.0.1:50001\n[::1]:50001\n"), { host: "127.0.0.1", port: 50001 }, "an IPv6 line is ignored");
});

test("parseHostPort refuses anything that is not local-only or is the default PostgreSQL port", () => {
    assert.throws(() => parseHostPort("0.0.0.0:49153"), /not on 127\.0\.0\.1 only/);
    assert.throws(() => parseHostPort("192.168.0.3:49153"), /not on 127\.0\.0\.1 only/);
    assert.throws(() => parseHostPort("127.0.0.1:5432"), /Refusing to use port 5432/);
});

test("parseHostPort rejects output it cannot read", () => {
    for (const output of ["", "\n", "no ports", "Error: No such container", undefined]) {
        assert.throws(() => parseHostPort(output), /Cannot read the container's published port/, String(output));
    }
});

test("explainDockerFailure turns the usual Docker problems into instructions", () => {
    assert.match(explainDockerFailure(Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" })), /Docker was not found.*Docker Desktop/);
    assert.match(explainDockerFailure({ stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" }), /installed but not running/);
    assert.match(explainDockerFailure({ stderr: "docker: Error response from daemon: pull access denied for postgres" }), /could not be downloaded.*docker pull postgres:16-alpine@sha256:/);
    assert.match(explainDockerFailure({ stderr: "something odd\nsecond line\nthird line" }), /docker run failed: something odd second line third line/);
});

test("with no Docker installed, starting a server fails at once with a clear message", async () => {
    await assert.rejects(startIsolatedPostgres({ docker: "crm-no-such-docker-program" }), /Docker was not found/);
});

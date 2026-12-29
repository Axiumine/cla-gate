# Running the tests against a PostgreSQL server

`yarn test` needs no database: it runs on in-memory PGlite, which speaks PostgreSQL 19. Set `DATABASE_URL` and the same suite runs on a real server instead. CI does that in disposable containers ([the CI way](#the-ci-way)), and the tests that PGlite cannot run (lock waits, races between connections, pg-boss, roles) run nowhere else. This page is for the developer who points the suite at the PostgreSQL on the LAN, `postgres.gio.lan`. **Never use Docker for development** ([why and what instead](../development.md#never-docker)). The rest of the local setup is in [`development.md`](../development.md).

## What a run does to the server

- The global setup (`src/server/adapters/db/global-setup.ts`) connects to the database that `DATABASE_URL` names, creates a database called `cla_test_<random>` (twelve hex characters), hands its address to the tests and drops it when the run ends. It is a copy of `template0`, so nothing an administrator added to `template1` is in it. Every test works inside that throw-away database. The database the URL names is only read, to apply the guard below; nothing is ever written into it.
- The guard: the setup refuses to start when the database the URL names already contains a table `schema_migrations`, the table the migrator creates, because such a database is an application database. The run stops with a message that begins `DATABASE_URL names the database "<name>", which already contains schema_migrations`, and nothing is created. `CLA_TEST_ALLOW_APP_DATABASE=1` lifts the refusal for a database that really is a throw-away one; only the value `1` counts.
- A run that ends drops its database, also when tests failed. A process that is killed outright leaves it behind. The tests of the setup make databases of their own named after the run (`cla_test_<random>_s<random>`), so one query finds every leftover. List them and drop them by hand:

  ```sql
  select datname from pg_database where datname like 'cla\_test\_%';
  drop database cla_test_0123456789ab with (force);
  ```

- On a real server the test files run one at a time, because they share the database of the run and every test empties its `public` schema, so a full run takes longer than on PGlite. `CLA_PG_PER_WORKER=1` (only that value) runs them in parallel: each Vitest worker gets a database `<run>_w<number>` of its own, made on first use, the runtime role is made once before the workers start, and the teardown drops them all. A test that connects to the database of the run by its URL (lock waits, races, pg-boss, the tests of the setup) cannot run that way and says so; `scripts/ci/lib/real-postgres-files.ts` is the list of those files, found by what they use.
- `CLA_TEST_CI_DATABASES=1` is CI's, for a server set up like the shared one: the database is `cla_ci_<unix time>_<random>`, it does not wait for the server's standbys on a commit (`synchronous_commit` off, for that database only), and a later job drops what an earlier one left behind. Do not set it: the sweep removes such a database two hours after it was made.

## Use a server that holds nothing you need

Databases are separate, roles are not: a role is an object of the whole server. The suite needs the runtime role `cla_app` (migration 001 grants to it; the tests only switch into it, and create it without a login when it is missing), and the suites that run with `CLA_ROLE_TESTS=1` create, rename, alter and drop roles of their own while they test the provisioning script. Dropping the throw-away database undoes none of that. Therefore:

- Use a server that exists for development and testing: `postgres.gio.lan`. Never a container on your machine.
- Never use a server that holds real signatures. They are legal evidence, and a test run is not something to expose them to. Never use the server of an operator stack ([install](../operations/install.md)) either.
- Do not run two suites against one server at the same time when `CLA_ROLE_TESTS=1` is set, because they would change the same roles.

`postgres.gio.lan` also served CI until 2026-12-29 ([CI runners](../ci-runners.md#the-lan-postgresql-server)). **`cla_app` must stay `NOLOGIN` there:** whoever may switch into it could otherwise give it a password and log in as it. So no real deployment may use that cluster. The development application database `cla` there is provisioned with `CLA_APP_LOGIN_ROLE` ([setup](../development.md#never-docker)), which gives the application a login of its own and `cla_app` none; without that variable `scripts/provision-database.sh` stops there with a conflict. Neither `cla_test` nor `cla_ci` may connect to `cla`.

Do not export a production `DATABASE_URL` in a shell that also runs `yarn test` or `yarn dev`. `yarn test` would connect to that server with those credentials and create and drop databases there, and `yarn dev` and `yarn db:migrate` use whatever `DATABASE_URL` or `MIGRATION_DATABASE_URL` is set, so the migrations would run on production. The guard stops the usual case (the URL names the application database), but not a production user that names another database. Keep production credentials out of the shell you develop in, and give the test URL on the command line of the run (`DATABASE_URL=... yarn test`) instead of exporting it.

## The test role

The user in `DATABASE_URL` must be allowed to create databases. It does not need to be a superuser, and for the ordinary suite it should not be one: the commands below make a role that can log in and create databases and nothing else. The URL names the maintenance database `postgres`.

One more statement is needed, once. Tests that act as the runtime role (`set local role cla_app`) must be allowed to switch into it. Without the statement those tests fail with `permission denied to set role "cla_app"`. With it, the whole server suite passes as the test role, the tests that need `CLA_ROLE_TESTS=1` excepted (below):

```sql
grant cla_app to cla_test with inherit false, set true;
```

Run the commands once from a checkout on any machine that has `psql`. The administrator is named by libpq's variables or by the options shown (a password comes from `PGPASSWORD`, `PGPASSFILE` or a prompt). `cla_app` exists on `postgres.gio.lan` already; where it does not, the administrator creates it `nologin`. When the role `cla_test` exists too, the creation fails and changes nothing: put its password into `.local/test-password` instead.

```sh
mkdir -p .local
(umask 077 && [ -s .local/test-password ] || openssl rand -hex 16 > .local/test-password)
printf "create role cla_test login createdb password '%s';\n" "$(cat .local/test-password)" | psql -h postgres.gio.lan -U postgres
psql -h postgres.gio.lan -U postgres -c 'grant cla_app to cla_test with inherit false, set true'
DATABASE_URL="postgres://cla_test:$(cat .local/test-password)@postgres.gio.lan/postgres" yarn test
```

The password is hexadecimal, so the URL needs no percent-encoding; a password with other characters needs it. `.local/` is ignored by Git.

On a server of your own that CI does not use, `scripts/provision-database.sh` can make a test role as well, when `CLA_TEST_ROLE` is set together with `CLA_TEST_PASSWORD` or `CLA_TEST_PASSWORD_FILE` (the header of the script lists all its inputs). That role can also create roles, belongs to neither application role and has no `CONNECT` on the application database `cla`, which the script provisions with a login for `cla_app`; it needs the grant above after every run, and the script refuses to create it when `NODE_ENV=production`.

## Real-Postgres-only suites

A test that PGlite cannot run is marked `realPostgresOnly`. It is skipped with the reason `needs real Postgres` when `DATABASE_URL` is not set, and runs as soon as it is; the pg-boss tests are among them, since all they need is to switch into `cla_app`. A test that creates or alters roles (`realPostgresRolesOnly`: the two files of tests of `scripts/provision-database.sh` and the test of the gate itself) also needs `CLA_ROLE_TESTS=1` and is skipped with the reason `needs CLA_ROLE_TESTS=1` without it.

Never set `CLA_ROLE_TESTS=1` against `postgres.gio.lan`: those tests need a superuser, rename and alter `cla_app` and create roles with attributes of their own, for the whole server (as the test role they fail with `permission denied to rename role`). CI runs them on a server that exists for the run (next section). `REQUIRE_REAL_POSTGRES=1` turns a skip into a failure when the run falls back to PGlite, which is how the CI jobs notice a missing database. The tests of the provisioning script run `psql` in the container that `CLA_PG_CONTAINER` names when it is set, and otherwise the `psql` of the host, which must then be version 15 or later.

A guard test in `src/server/adapters/db/global-setup.test.ts` backs everything above. It creates a sentinel database with a table and a row, runs the setup and the teardown of the suite against that server, and checks that the sentinel is unchanged and that no database of that setup is left. It looks only for names it can tell are its own, so other runs on the server do not disturb it. It also checks that a database that holds `schema_migrations` is refused, with nothing created, and that only `CLA_TEST_ALLOW_APP_DATABASE=1` lifts the refusal.

## The CI way

CI uses two kinds of server ([CI runners](../ci-runners.md#the-lan-postgresql-server)). The files that need a real server are picked by `scripts/ci/lib/real-postgres-files.ts` and run by `scripts/ci/postgres-tests.ts`, which sets the flags of each run.

| Job, workflow | Server | What runs |
|---|---|---|
| `postgres`, `integration.yml` | a container set up like the LAN server, as the role `cla_ci` | every real-server file without role tests, one at a time |
| `postgres`, `integration.yml` | a second, fresh container | the files with role tests, `CLA_ROLE_TESTS=1` |
| `postgres-parity`, `candidate.yml` | a container set up like the LAN server, as the role `cla_ci` | the rest of the `server` project, a database per worker |

The CI server reaches no LAN, so `scripts/ci/postgres.ts start-shared` sets a container up like the LAN server was: the role `cla_ci` can log in and create databases, is not a superuser, has no `CREATEROLE`, and may switch into `cla_app` (`inherit false, set true`). Before its tests a job runs `scripts/ci/postgres.ts` in its `lan` mode, which refuses a server that is not PostgreSQL 19, a role that may change roles or that inherits `cla_app`, and a `cla_app` that can log in or is missing, and drops the `cla_ci_` databases older than two hours, by the server's clock, that the role owns. It never touches a `cla_test_` database. Every container is one `scripts/ci/postgres.ts` starts: the pinned image, a random free loopback port above 32768, a name that is unique per run, removed afterwards by a step that runs even when the job failed. The user of the second one is the superuser of a container that exists for minutes, so it needs no test role and may run the role tests; the runner refuses to run them anywhere else. That helper is for CI only: never start it on a development machine.

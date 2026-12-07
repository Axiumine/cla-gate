-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Giovanni Manzoni
--
-- E19-S03: the database and its roles, for every environment. scripts/provision-database.sh runs this file with psql 15
-- or later (it needs \getenv); read that script's header first. Idempotent: it creates what is missing, corrects what
-- drifted, prints one line per step and never drops anything.
--
-- With CLA_APP_LOGIN_ROLE (a server that CI shares) cla_app gets no login and only holds the permissions, and that
-- role logs in and inherits them; a run without it refuses there rather than give cla_app a login back. A login that
-- cla_app has is removed by the last statement, so a run that fails earlier leaves the application its old login.
--
-- Every refusal comes before the first change: a refused run changes nothing.
--
-- Inputs reach this file only through the environment of the psql process (\getenv): the names, and the
-- passwords. A password is never a -v assignment (argv), a file or a command line. Every identifier is built with
-- format('%I') and every password with format('%L').
--
-- Output lines are `<step>: created|updated|unchanged` and `role <name> password: set`. A refusal prints one line
-- `provision-database: invalid: ...` (the input cannot be used) or `provision-database: conflict: ...` (the server
-- holds something this file will not change) on stderr and then fails, so that nothing after it runs; the shell
-- script turns the two prefixes into the exit codes 2 and 3.

\set ON_ERROR_STOP on
\set VERBOSITY terse
set client_min_messages = warning;

\set db cla
\set owner cla_owner
\set app cla_app
\set test_role ''
\set owner_password ''
\set app_password ''
\set test_password ''
\set app_login ''
\set app_login_password ''
\set node_env ''
\getenv db CLA_DB_NAME
\getenv owner CLA_OWNER_ROLE
\getenv test_role CLA_TEST_ROLE
\getenv owner_password CLA_OWNER_PASSWORD
\getenv app_password CLA_APP_PASSWORD
\getenv test_password CLA_TEST_PASSWORD
\getenv app_login CLA_APP_LOGIN_ROLE
\getenv app_login_password CLA_APP_LOGIN_PASSWORD
\getenv node_env NODE_ENV

-- ------------------------------------------------------------------------------------------------ input checks
-- Everything that can be known from the inputs and the cluster is checked before the first change.

select
  :'db' ~ '^[a-z_][a-z0-9_]{0,62}$' as db_ok,
  :'owner' ~ '^[a-z_][a-z0-9_]{0,62}$' and :'owner' !~ '^pg_' and :'owner' <> :'app' as owner_ok,
  (:'test_role' = '' or (
    :'test_role' ~ '^[a-z_][a-z0-9_]{0,62}$' and :'test_role' !~ '^pg_' and :'test_role' not in (:'owner', :'app')
  )) as test_ok,
  (:'owner_password' = '' or char_length(:'owner_password') >= 16) as owner_password_ok,
  (:'app_password' = '' or char_length(:'app_password') >= 16) as app_password_ok,
  (:'test_password' = '' or char_length(:'test_password') >= 16) as test_password_ok,
  :'test_role' = '' or :'node_env' <> 'production' as test_allowed,
  (:'test_password' = '' or :'test_role' <> '') as test_password_used,
  (:'app_login' = '' or (
    :'app_login' ~ '^[a-z_][a-z0-9_]{0,62}$' and :'app_login' !~ '^pg_' and :'app_login' not in (:'owner', :'app', :'test_role')
  )) as app_login_ok,
  (:'app_login_password' = '' or char_length(:'app_login_password') >= 16) as app_login_password_ok,
  (:'app_login_password' = '' or :'app_login' <> '') as app_login_password_used,
  :'app_login' = '' or (:'app_password' = '' and :'test_role' = '') as app_login_alone,
  :'app_login' = '' or current_setting('server_version_num')::int >= 160000 as app_login_server_ok,
  :'app_login' = '' or :'node_env' <> 'production' as app_login_allowed,
  :'app_login' <> '' as login_wanted
\gset

\if :db_ok
\else
  \warn provision-database: invalid: CLA_DB_NAME must match ^[a-z_][a-z0-9_]{0,62}$
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :owner_ok
\else
  \warn provision-database: invalid: CLA_OWNER_ROLE must match ^[a-z_][a-z0-9_]{0,62}$, must not start with pg_ and must not be cla_app
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :test_ok
\else
  \warn provision-database: invalid: CLA_TEST_ROLE must match ^[a-z_][a-z0-9_]{0,62}$, must not start with pg_ and must differ from the two application roles
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :owner_password_ok
\else
  \warn provision-database: invalid: CLA_OWNER_PASSWORD is shorter than 16 characters
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_password_ok
\else
  \warn provision-database: invalid: CLA_APP_PASSWORD is shorter than 16 characters
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :test_password_ok
\else
  \warn provision-database: invalid: CLA_TEST_PASSWORD is shorter than 16 characters
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :test_allowed
\else
  \warn provision-database: invalid: CLA_TEST_ROLE is a development-only role and is refused when NODE_ENV=production
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :test_password_used
\else
  \warn provision-database: invalid: CLA_TEST_PASSWORD needs CLA_TEST_ROLE
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_login_ok
\else
  \warn provision-database: invalid: CLA_APP_LOGIN_ROLE must match ^[a-z_][a-z0-9_]{0,62}$, must not start with pg_ and must differ from the other roles
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_login_password_ok
\else
  \warn provision-database: invalid: CLA_APP_LOGIN_PASSWORD is shorter than 16 characters
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_login_password_used
\else
  \warn provision-database: invalid: CLA_APP_LOGIN_PASSWORD needs CLA_APP_LOGIN_ROLE
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_login_alone
\else
  \warn provision-database: invalid: CLA_APP_LOGIN_ROLE gives cla_app no login: do not set CLA_APP_PASSWORD or CLA_TEST_ROLE with it
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_login_allowed
\else
  \warn provision-database: invalid: CLA_APP_LOGIN_ROLE is for a server that CI shares and is refused when NODE_ENV=production
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_login_server_ok
\else
  \warn provision-database: invalid: CLA_APP_LOGIN_ROLE needs PostgreSQL 16 or later
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif

-- The state of the cluster. An absent role or database gives empty names and false flags.
select
  exists (select 1 from pg_roles where rolname = :'owner') as owner_exists,
  exists (select 1 from pg_roles where rolname = :'app') as app_exists,
  :'test_role' <> '' and exists (select 1 from pg_roles where rolname = :'test_role') as test_exists,
  exists (select 1 from pg_roles where rolname = :'app_login') as login_exists,
  exists (select 1 from pg_roles where rolname = :'app' and rolcanlogin) as app_can_login,
  exists (select 1 from pg_database where datname = :'db') as db_exists,
  coalesce((select pg_get_userbyid(datdba) from pg_database where datname = :'db'), '') as db_owner,
  coalesce((select pg_encoding_to_char(encoding) from pg_database where datname = :'db'), '') as db_encoding,
  current_user::text as admin_user,
  exists (select 1 from pg_roles where oid = 10 and rolname in (:'owner', :'app', :'test_role', :'app_login')) as bootstrap_named
\gset

select
  not :'owner_exists'::boolean and :'owner_password' = '' as owner_needs_password,
  :'app_login' = '' and not :'app_exists'::boolean and :'app_password' = '' as app_needs_password,
  :'app_login' <> '' and not :'login_exists'::boolean and :'app_login_password' = '' as login_needs_password,
  :'app_login' <> '' and :'login_exists'::boolean and :'app_can_login'::boolean and :'app_login_password' = '' as takeover_needs_password,
  :'test_role' <> '' and not :'test_exists'::boolean and :'test_password' = '' as test_needs_password
\gset

\if :owner_needs_password
  \warn provision-database: invalid: role :owner does not exist and no password was given: set CLA_OWNER_PASSWORD or CLA_OWNER_PASSWORD_FILE, or run on a terminal
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_needs_password
  \warn provision-database: invalid: role :app does not exist and no password was given: set CLA_APP_PASSWORD or CLA_APP_PASSWORD_FILE, or run on a terminal
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :test_needs_password
  \warn provision-database: invalid: role :test_role does not exist and no password was given: set CLA_TEST_PASSWORD or CLA_TEST_PASSWORD_FILE, or run on a terminal
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :login_needs_password
  \warn provision-database: invalid: role :app_login does not exist and no password was given: set CLA_APP_LOGIN_PASSWORD or CLA_APP_LOGIN_PASSWORD_FILE, or run on a terminal
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :takeover_needs_password
  \warn provision-database: invalid: :app can log in and this run takes that login away: set CLA_APP_LOGIN_PASSWORD, so that the application is left with a login that works
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif

-- Refusals about what the server already holds.
select
  :'admin_user' in (:'owner', :'app', :'test_role', :'app_login') as admin_is_role,
  :'db_exists'::boolean and :'db_owner' <> :'owner' as owner_conflict,
  :'db_exists'::boolean and :'db_encoding' <> 'UTF8' as encoding_conflict,
  -- cla_app owns nothing (the migrations make cla_owner the owner of every table); this file never reassigns or drops.
  exists (
    select 1 from pg_shdepend
    where refclassid = 'pg_authid'::regclass and deptype = 'o'
      and refobjid = (select oid from pg_roles where rolname = :'app')
      and dbid in (0, (select oid from pg_database where datname = :'db'))
  ) as app_owns,
  -- An existing role is taken as the application login only when it is nothing more than a login: no other attribute
  -- and no other membership.
  exists (
    select 1 from pg_roles where rolname = :'app_login'
      and (rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)
  ) or exists (
    select 1 from pg_auth_members m
    join pg_roles r on r.oid = m.roleid
    join pg_roles u on u.oid = m.member
    where u.rolname = :'app_login' and r.rolname <> :'app'
  ) as login_unfit,
  -- Nor with a grant, an object or a policy of its own, in any database. A membership leaves no such dependency.
  exists (
    select 1 from pg_shdepend
    where refclassid = 'pg_authid'::regclass and refobjid = (select oid from pg_roles where rolname = :'app_login')
  ) as login_holds
\gset

-- With CLA_APP_LOGIN_ROLE, who else would get something: whoever holds that role would get the application's access, and
-- whoever inherits cla_app (CI's role, say) gets CONNECT and the application's data. Superusers have both anyway, and the
-- administrator of this connection administers the roles. (PostgreSQL 16 or later, refused above otherwise.)
\set login_has_member false
\set app_inheritor ''
\set app_inherited false
\if :login_wanted
  select exists (
    select 1 from pg_auth_members m
    join pg_roles r on r.oid = m.roleid
    join pg_roles u on u.oid = m.member
    where r.rolname = :'app_login' and (m.inherit_option or m.set_option) and not u.rolsuper and u.rolname <> current_user
  ) as login_has_member,
  coalesce((
    select min(u.rolname::text) from pg_auth_members m
    join pg_roles r on r.oid = m.roleid
    join pg_roles u on u.oid = m.member
    where r.rolname = :'app' and m.inherit_option and not u.rolsuper
      and u.rolname not in (:'app_login', :'owner', current_user)
  ), '') as app_inheritor
  \gset
  select :'app_inheritor' <> '' as app_inherited \gset
\endif

-- A server that CI shares, with or without a development login yet: cla_app has no login and a login role uses it, by
-- INHERIT or by SET, directly or through other roles. Without CLA_APP_LOGIN_ROLE the role step below would give cla_app
-- a login again. A membership with ADMIN alone (what CREATE ROLE leaves its creator) does not count, nor does the direct
-- membership of the owner or test role this run names, which the membership step removes. (Before PostgreSQL 16 a grant
-- has neither option to read.)
\set app_shared false
select current_setting('server_version_num')::int >= 160000 as grant_options \gset
\if :grant_options
  with recursive holders (oid) as (
    select m.member from pg_auth_members m
    join pg_roles r on r.oid = m.roleid
    join pg_roles u on u.oid = m.member
    where r.rolname = :'app' and not r.rolcanlogin and (m.inherit_option or m.set_option)
      and u.rolname not in (:'owner', :'test_role', current_user)
    union
    select m.member from pg_auth_members m
    join holders h on m.roleid = h.oid
    where m.inherit_option or m.set_option
  )
  select :'app_login' = '' and exists (
    select 1 from holders h
    join pg_roles u on u.oid = h.oid
    where u.rolcanlogin and not u.rolsuper and u.rolname <> current_user
  ) as app_shared
  \gset
\endif

\if :bootstrap_named
  \warn provision-database: conflict: refusing to change the attributes of the bootstrap superuser of this server
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :admin_is_role
  \warn provision-database: conflict: refusing to change a role that this connection logs in as: connect with an administrator account (PGUSER)
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :owner_conflict
  \warn provision-database: conflict: refusing to change the owner of an existing database
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :encoding_conflict
  \warn provision-database: conflict: the existing database does not use the UTF8 encoding, which cannot be changed
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_owns
  \warn provision-database: conflict: :app owns objects (or a database): refusing to continue, reassign them to :owner or drop them first
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :login_unfit
  \warn provision-database: conflict: :app_login has more than a login (an attribute or another membership): name a role of its own as CLA_APP_LOGIN_ROLE
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :login_holds
  \warn provision-database: conflict: :app_login holds grants or owns objects of its own: name a role of its own as CLA_APP_LOGIN_ROLE
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :login_has_member
  \warn provision-database: conflict: another role is a member of :app_login and would get the access of the application: revoke that membership
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_inherited
  \warn provision-database: conflict: :app_inheritor inherits :app: only CLA_APP_LOGIN_ROLE may, revoke it or grant it with INHERIT FALSE
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif
\if :app_shared
  \warn provision-database: conflict: :app has no login and another login role uses it: set CLA_APP_LOGIN_ROLE, a run without it would give :app a login
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif

-- The last refusal: a schema pgboss of another owner can only be seen from inside the database, so look there and come
-- back. It is last so that no other refusal depends on a connection to that database.
\set pgboss_conflict false
\if :db_exists
  select current_database() as admin_db \gset
  \connect :db
  set client_min_messages = warning;
  select exists (select 1 from pg_namespace where nspname = 'pgboss' and pg_get_userbyid(nspowner) <> :'owner') as pgboss_conflict
  \gset
  \connect :admin_db
  set client_min_messages = warning;
\endif
\if :pgboss_conflict
  \warn provision-database: conflict: refusing to change the owner of the existing schema pgboss
  do $$ begin raise exception 'provisioning refused, nothing was changed'; end $$;
\endif

-- ------------------------------------------------------------------------------------------------------ roles
-- Both application roles: LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS, corrected when they exist.
-- With CLA_APP_LOGIN_ROLE cla_app is NOLOGIN instead; an existing cla_app is changed by the last step of this file.

select
  exists (
    select 1 from pg_roles where rolname = :'owner'
      and not (rolcanlogin and not rolsuper and not rolcreatedb and not rolcreaterole and not rolreplication and not rolbypassrls)
  ) as owner_drift,
  exists (
    select 1 from pg_roles where rolname = :'app'
      and not (rolcanlogin = (:'app_login' = '') and not rolsuper and not rolcreatedb and not rolcreaterole and not rolreplication and not rolbypassrls)
  ) as app_drift,
  case when :'app_login' = '' then 'login' else 'nologin' end as app_logs_in
\gset

\if :owner_exists
  \if :owner_drift
    select format('alter role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls', :'owner') \gexec
    \echo role :owner: updated
  \else
    \echo role :owner: unchanged
  \endif
\else
  select format('create role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls', :'owner') \gexec
  \echo role :owner: created
\endif
\if :app_exists
  \if :login_wanted
    -- Nothing yet: the application may be using this login, and its new one is not ready.
  \else
    \if :app_drift
      select format('alter role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls', :'app') \gexec
      \echo role :app: updated
    \else
      \echo role :app: unchanged
    \endif
  \endif
\else
  select format('create role %I %s nosuperuser nocreatedb nocreaterole noreplication nobypassrls', :'app', :'app_logs_in') \gexec
  \echo role :app: created
\endif

-- CLA_APP_LOGIN_ROLE: the login of the application on such a server. It was refused above if it is anything more.
\if :login_wanted
  \if :login_exists
    select exists (select 1 from pg_roles where rolname = :'app_login' and not rolcanlogin) as login_drift \gset
    \if :login_drift
      select format('alter role %I login', :'app_login') \gexec
      \echo role :app_login: updated
    \else
      \echo role :app_login: unchanged
    \endif
  \else
    select format('create role %I login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls', :'app_login') \gexec
    \echo role :app_login: created
  \endif
\endif

-- The optional development role: it creates the throw-away test databases (E19-S10), so it may create databases and roles.
select :'test_role' <> '' as test_wanted \gset
\if :test_wanted
  \if :test_exists
    select exists (
      select 1 from pg_roles where rolname = :'test_role'
        and not (rolcanlogin and not rolsuper and rolcreatedb and rolcreaterole and not rolreplication and not rolbypassrls)
    ) as test_drift
    \gset
    \if :test_drift
      select format('alter role %I login createdb createrole nosuperuser noreplication nobypassrls', :'test_role') \gexec
      \echo role :test_role: updated
    \else
      \echo role :test_role: unchanged
    \endif
  \else
    select format('create role %I login createdb createrole nosuperuser noreplication nobypassrls', :'test_role') \gexec
    \echo role :test_role: created
  \endif
\endif

-- Passwords are set on creation and again whenever one is supplied; a role whose password is not supplied keeps it.
select :'owner_password' <> '' as owner_password_given, :'app_password' <> '' as app_password_given,
  :'test_password' <> '' as test_password_given, :'app_login_password' <> '' as login_password_given
\gset
\if :owner_password_given
  select format('alter role %I password %L', :'owner', :'owner_password') \gexec
  \echo role :owner password: set
\endif
\if :app_password_given
  select format('alter role %I password %L', :'app', :'app_password') \gexec
  \echo role :app password: set
\endif
\if :test_password_given
  select format('alter role %I password %L', :'test_role', :'test_password') \gexec
  \echo role :test_role password: set
\endif
\if :login_password_given
  select format('alter role %I password %L', :'app_login', :'app_login_password') \gexec
  \echo role :app_login password: set
\endif

-- Neither role is a member of the other, and the test role belongs to neither.
select count(*) > 0 as membership_drift
from pg_auth_members m
join pg_roles r on r.oid = m.roleid
join pg_roles u on u.oid = m.member
where r.rolname in (:'owner', :'app', :'test_role') and u.rolname in (:'owner', :'app', :'test_role')
\gset
\if :membership_drift
  select case when current_setting('server_version_num')::int >= 160000
      then format('revoke %I from %I granted by %I', r.rolname, u.rolname, pg_get_userbyid(m.grantor))
      else format('revoke %I from %I', r.rolname, u.rolname)
    end
  from pg_auth_members m
  join pg_roles r on r.oid = m.roleid
  join pg_roles u on u.oid = m.member
  where r.rolname in (:'owner', :'app', :'test_role') and u.rolname in (:'owner', :'app', :'test_role')
  \gexec
  \echo role membership: updated
\else
  \echo role membership: unchanged
\endif

-- The application login holds cla_app with INHERIT and without SET or ADMIN: it uses the permissions and cannot become
-- cla_app.
\if :login_wanted
  select count(*) filter (where m.inherit_option and not m.set_option and not m.admin_option) <> 1 or count(*) <> 1
    as login_membership_drift
  from pg_auth_members m
  join pg_roles r on r.oid = m.roleid
  join pg_roles u on u.oid = m.member
  where r.rolname = :'app' and u.rolname = :'app_login'
  \gset
  \if :login_membership_drift
    begin;
    select format('revoke %I from %I granted by %I', r.rolname, u.rolname, pg_get_userbyid(m.grantor))
    from pg_auth_members m
    join pg_roles r on r.oid = m.roleid
    join pg_roles u on u.oid = m.member
    where r.rolname = :'app' and u.rolname = :'app_login'
    \gexec
    select format('grant %I to %I with admin false, inherit true, set false', :'app', :'app_login') \gexec
    commit;
    \echo role :app_login membership of :app: updated
  \else
    \echo role :app_login membership of :app: unchanged
  \endif
\endif

-- -------------------------------------------------------------------------------------------------- database
\if :db_exists
  \echo database :db: unchanged
\else
  select format('create database %I owner %I encoding %L template template0', :'db', :'owner', 'UTF8') \gexec
  \echo database :db: created
\endif

-- PUBLIC holds no privilege on the database, cla_app only CONNECT, and the test role nothing. The owner needs no grant.
-- In one transaction: cla_app is never left without CONNECT.
select exists (
    select 1 from pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
    where d.datname = :'db' and (a.grantee = 0
      or (a.grantee = (select oid from pg_roles where rolname = :'app') and a.privilege_type <> 'CONNECT')
      or (:'test_role' <> '' and a.grantee = (select oid from pg_roles where rolname = :'test_role')))
  ) or not exists (
    select 1 from pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
    where d.datname = :'db' and a.grantee = (select oid from pg_roles where rolname = :'app') and a.privilege_type = 'CONNECT'
  ) as database_drift
\gset
\if :database_drift
  begin;
  select format('revoke all on database %I from public', :'db') \gexec
  select format('revoke all on database %I from %I', :'db', :'app') \gexec
  select format('grant connect on database %I to %I', :'db', :'app') \gexec
  select :'test_role' <> '' as test_revoke \gset
  \if :test_revoke
    select format('revoke all on database %I from %I', :'db', :'test_role') \gexec
  \endif
  commit;
  \echo database :db access: updated
\else
  \echo database :db access: unchanged
\endif

-- ------------------------------------------------------------------------------------- inside the database
\connect :db

select exists (select 1 from pg_namespace where nspname = 'pgboss') as pgboss_exists
\gset

-- PUBLIC has no CREATE on schema public (the default of PostgreSQL 15 and later, an explicit revoke before) and neither has cla_app.
select exists (
    select 1 from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
    where n.nspname = 'public' and a.privilege_type = 'CREATE'
      and (a.grantee = 0 or a.grantee = (select oid from pg_roles where rolname = :'app'))
  ) as public_drift
\gset
\if :public_drift
  revoke create on schema public from public;
  select format('revoke create on schema public from %I', :'app') \gexec
  \echo schema public: updated
\else
  \echo schema public: unchanged
\endif

-- Schema pgboss: owned by the owner role, which installs the queue tables; cla_app may use them and cannot create in it.
\if :pgboss_exists
  \echo schema pgboss: unchanged
\else
  select format('create schema pgboss authorization %I', :'owner') \gexec
  \echo schema pgboss: created
\endif

-- Default privileges for what the owner creates in pgboss from now on, and nothing else. No ALTER DEFAULT PRIVILEGES
-- exists for the application tables: their minimal grants are the migrations' alone.
select
  has_schema_privilege(:'app', 'pgboss', 'USAGE') as app_usage,
  has_schema_privilege(:'app', 'pgboss', 'CREATE') as app_create,
  coalesce((
    select array_agg(a.privilege_type order by a.privilege_type)
    from pg_default_acl d, aclexplode(d.defaclacl) a
    where d.defaclrole = (select oid from pg_roles where rolname = :'owner')
      and d.defaclnamespace = 'pgboss'::regnamespace and d.defaclobjtype = 'r'
      and a.grantee = (select oid from pg_roles where rolname = :'app')
  ), '{}') = array['DELETE', 'INSERT', 'SELECT', 'UPDATE'] as tables_ok,
  coalesce((
    select array_agg(a.privilege_type order by a.privilege_type)
    from pg_default_acl d, aclexplode(d.defaclacl) a
    where d.defaclrole = (select oid from pg_roles where rolname = :'owner')
      and d.defaclnamespace = 'pgboss'::regnamespace and d.defaclobjtype = 'S'
      and a.grantee = (select oid from pg_roles where rolname = :'app')
  ), '{}') = array['SELECT', 'UPDATE', 'USAGE'] as sequences_ok,
  coalesce((
    select array_agg(a.privilege_type order by a.privilege_type)
    from pg_default_acl d, aclexplode(d.defaclacl) a
    where d.defaclrole = (select oid from pg_roles where rolname = :'owner')
      and d.defaclnamespace = 'pgboss'::regnamespace and d.defaclobjtype = 'f'
      and a.grantee = (select oid from pg_roles where rolname = :'app')
  ), '{}') = array['EXECUTE'] as functions_ok
\gset
select not :'app_usage'::boolean or :'app_create'::boolean or not :'tables_ok'::boolean or not :'sequences_ok'::boolean or not :'functions_ok'::boolean as pgboss_drift \gset
\if :pgboss_drift
  select format('grant usage on schema pgboss to %I', :'app') \gexec
  select format('revoke create on schema pgboss from %I', :'app') \gexec
  select format('alter default privileges for role %I in schema pgboss grant select, insert, update, delete on tables to %I',
    :'owner', :'app') \gexec
  select format('alter default privileges for role %I in schema pgboss grant usage, select, update on sequences to %I',
    :'owner', :'app') \gexec
  select format('alter default privileges for role %I in schema pgboss grant execute on functions to %I',
    :'owner', :'app') \gexec
  \echo schema pgboss access: updated
\else
  \echo schema pgboss access: unchanged
\endif

-- CLA_APP_LOGIN_ROLE, last of all: the application's own login is ready, so cla_app can give up its login, in one
-- statement with its password.
\if :login_wanted
  \if :app_exists
    \if :app_drift
      select format('alter role %I nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls %s', :'app',
        case when :'app_can_login'::boolean then 'password null' else '' end) \gexec
      \echo role :app: updated
    \else
      \echo role :app: unchanged
    \endif
  \endif
\endif

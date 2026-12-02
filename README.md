# The Factory

The Factory is a local security demonstration of authority propagation through an autonomous agent chain. The same task runs under two profiles:

- **BAD** gives the remediation agent a fixed, overprivileged authority ceiling.
- **GOOD** limits that agent to the actions needed for recovery.

Both profiles use the same agents, API routes, and database tools. The difference is enforced authority: application policy, Vault policy, short-lived database credentials, and PostgreSQL grants. Every delegation, decision, credential lease, finding, and database change is recorded for inspection.

> Discovery creates evidence. It does not create authority.

A second execution mode, the recoverable micro-DAG, lets a failed step retry on its own fresh, short-lived credential instead of discarding the whole run. See [What's new in v2](docs/v2-whats-new.md).

## Start here

**New here, or just pulled? Follow [START-HERE](START-HERE.md): a short list, in order.**

Read the [documentation index](docs/index.md) for the guided path. [Getting started](docs/getting-started.md) explains the setup step by step; then use the [Demo guide](docs/demo-guide.md).

```sh
make verify-prereqs
make help
make status
```

The dashboard runs at `http://localhost:3000` and the API at `http://localhost:3001` after the stack is configured and started. The dashboard requires signing in through Keycloak.

## What runs locally

The project uses Podman Compose to run:

- a three-node Vault Enterprise cluster with a separate transit seal;
- Vault Agent with AppRole auto-authentication;
- PostgreSQL with Vault-issued dynamic credentials;
- OpenLDAP and Keycloak for human sign-in and role enforcement;
- Ollama on the Mac with `qwen3.5:9b` (or `qwen3:4b-instruct` in a container);
- four isolated Node.js agent containers;
- an Express orchestration and policy API;
- a Nuxt dashboard with a live event stream.

A Vault Enterprise licence is required, as `VAULT_LICENSE` in `.env`. No cloud model provider is needed.

## Common commands

```sh
make up          # Start implemented stacks in dependency order
make status      # Show containers and shared networks
make demo-bad    # Run the overprivileged profile
make reset       # Revoke leases and restore the demo baseline
make demo-good   # Run the bounded profile
make down        # Stop all stacks in reverse order
make upgrade     # Pull the latest version from GitHub and put it into service
```

On a clean checkout, `make first-run` does the first-time provisioning; see [START-HERE](START-HERE.md).

## Documentation

- [What's new in v2](docs/v2-whats-new.md)
- [Architecture](docs/architecture.md)
- [Security model](docs/security-model.md)
- [Demo guide](docs/demo-guide.md)
- [Operations](docs/operations.md)
- [API reference](docs/api-reference.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Project history](docs/project-history.md)
- [Release checklist](docs/release-checklist.md)

The implementation prompts in `prompts/`, historical design material in `input/`, and captured milestones in `state/` remain engineering records. The files under `docs/` describe the current product.

## License

[GPLv3](LICENSE)

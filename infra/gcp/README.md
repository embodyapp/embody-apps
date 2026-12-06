# Google Cloud setup for Publish

One-time setup of a GCP project so the Admin app can publish Builder apps there. Plain HCL:
works with Terraform and OpenTofu (`tofu` in place of `terraform`). It creates only shared
resources and outputs only ids. Each published app's Cloud Run service, secrets and database
schema are created by the Admin app and labelled `embody-app=<app id>`, `managed-by=embody`.

## What it creates

- APIs: Cloud Run, Artifact Registry, Secret Manager, Cloud SQL Admin, IAM, IAM Credentials, STS.
- Artifact Registry repository `embody` for the spec runtime image.
- `embody-app-runtime`: what published services run as. It may read only `embody-*` secrets,
  connect to Cloud SQL and pull the image.
- `embody-deployer`: what the Admin app deploys as. Cloud Run admin, Secret Manager admin, may
  hand the runtime account to services. `deployer_members` may impersonate it.
- Database: a Cloud SQL Postgres 16 instance with an `embody_admin` user, or nothing with
  `external_database = true` (Supabase, Neon, any Postgres).
- Secret `embody-db-admin`: the Postgres admin URL. Filled in for Cloud SQL; add it yourself for
  an external database.
- With `federation`: a workload identity pool so Embody's control plane can deploy with
  short-lived tokens (not needed when self-hosting).

## Steps

```sh
cd infra/gcp
terraform init
terraform apply -var project_id=my-project -var region=europe-north1 \
  -var external_database=true -var 'deployer_members=["user:you@example.com"]'
```

External database: store its admin URL, and its CA if it signs with its own (Supabase does):

```sh
printf '%s' 'postgresql://postgres.<ref>:<password>@<pooler-host>:5432/postgres' | \
  gcloud secrets versions add embody-db-admin --data-file=- --project my-project
gcloud secrets create embody-db-ca --data-file=supabase-ca.crt --project my-project
```

Build and push the spec runtime image (prints its digest):

```sh
gcloud auth configure-docker us-central1-docker.pkg.dev
node apps/spec-runtime/scripts/release-image.mjs $(terraform output -raw registry)
```

Then in Admin → Settings → Publish targets → Add Google Cloud, enter the project, region, image
digest, `runtime_service_account`, `database_admin_secret`, the CA secret if any, the Cloud SQL
instance if any, and `deployer_service_account` under "Deploy as" when the Admin app runs on your
machine. Save runs the connection check; the target is usable once every step passes.

Cloud SQL from your machine: the Admin app provisions each app's schema as `embody_admin`, so it
needs a route to the instance. Run the Cloud SQL Auth Proxy on 127.0.0.1:5432 while publishing
(the stored admin URL points there). Published services connect over the Cloud SQL socket.

## Notes

- Cloud SQL has no scale to zero; the instance is the always-on cost. Services scale to zero.
- Services allow unauthenticated invocations at the Cloud Run level and accept only the workspace
  gateway's signed, 60-second tokens. Organisations that forbid `allUsers` need the gateway to
  call with Google identity tokens instead (not built).
- Destroying this module does not delete published apps; delete them in the Admin app first.

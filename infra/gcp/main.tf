# One-time setup for publishing Embody Builder apps to Google Cloud. Creates only shared,
# long-lived resources. Per-app resources (Cloud Run services, secrets, schemas) are created by
# the Admin app through the APIs and labelled embody-app=<id>; they are never in this state.

locals {
  registry_location = coalesce(var.registry_location, var.region)
  app_secret_prefix = "projects/${data.google_project.this.number}/secrets/embody-"
}

data "google_project" "this" {
  project_id = var.project_id
}

resource "google_project_service" "apis" {
  for_each = toset([
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "sqladmin.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "embody" {
  location      = local.registry_location
  repository_id = "embody"
  format        = "DOCKER"
  description   = "The Embody spec runtime image"
  labels        = { managed-by = "embody" }
  depends_on    = [google_project_service.apis]
}

# --- Identities -------------------------------------------------------------------------------

resource "google_service_account" "runtime" {
  account_id   = "embody-app-runtime"
  display_name = "Embody published apps"
  depends_on   = [google_project_service.apis]
}

resource "google_service_account" "deployer" {
  account_id   = "embody-deployer"
  display_name = "Embody Admin: publishes apps"
  depends_on   = [google_project_service.apis]
}

# Published services may read only secrets named embody-*.
resource "google_project_iam_member" "runtime_secrets" {
  project = var.project_id
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${google_service_account.runtime.email}"
  condition {
    title      = "embody-secrets-only"
    expression = "resource.name.startsWith(\"${local.app_secret_prefix}\")"
  }
}

resource "google_project_iam_member" "runtime_cloudsql" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_artifact_registry_repository_iam_member" "runtime_pull" {
  location   = google_artifact_registry_repository.embody.location
  repository = google_artifact_registry_repository.embody.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.runtime.email}"
}

# The deployer creates Cloud Run services and embody-* secrets, and reads the database admin URL.
resource "google_project_iam_member" "deployer_run" {
  project = var.project_id
  role    = "roles/run.admin"
  member  = "serviceAccount:${google_service_account.deployer.email}"
}

# Creating a secret is checked against the project, so this grant can't be narrowed by name.
# The runtime identity (above) is the one limited to embody-* secrets.
resource "google_project_iam_member" "deployer_secrets" {
  project = var.project_id
  role    = "roles/secretmanager.admin"
  member  = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_artifact_registry_repository_iam_member" "deployer_read" {
  location   = google_artifact_registry_repository.embody.location
  repository = google_artifact_registry_repository.embody.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.deployer.email}"
}

# Services run as the runtime account; only the deployer may hand it to them.
resource "google_service_account_iam_member" "deployer_acts_as_runtime" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_service_account_iam_member" "deployer_impersonators" {
  for_each           = toset(var.deployer_members)
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = each.value
}

# --- Database ---------------------------------------------------------------------------------

resource "google_sql_database_instance" "embody" {
  count               = var.external_database ? 0 : 1
  name                = "embody"
  database_version    = "POSTGRES_16"
  region              = var.region
  deletion_protection = true
  settings {
    tier              = var.cloud_sql_tier
    edition           = "ENTERPRISE"
    availability_type = "ZONAL"
    disk_autoresize   = true
    user_labels       = { managed-by = "embody" }
    ip_configuration {
      ipv4_enabled = true # Cloud Run connects through the Cloud SQL connector; no authorized networks.
      ssl_mode     = "ENCRYPTED_ONLY"
    }
  }
  depends_on = [google_project_service.apis]
}

resource "random_password" "db_admin" {
  count   = var.external_database ? 0 : 1
  length  = 40
  special = false
}

resource "google_sql_user" "admin" {
  count    = var.external_database ? 0 : 1
  name     = "embody_admin"
  instance = google_sql_database_instance.embody[0].name
  password = random_password.db_admin[0].result
}

# The admin URL lives only in Secret Manager. With an external database, add a version yourself:
#   printf '%s' 'postgresql://…' | gcloud secrets versions add embody-db-admin --data-file=-
resource "google_secret_manager_secret" "db_admin" {
  secret_id = "embody-db-admin"
  labels    = { managed-by = "embody", embody-app = "platform" }
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "db_admin" {
  count  = var.external_database ? 0 : 1
  secret = google_secret_manager_secret.db_admin.id
  # Admin reaches Cloud SQL through the Auth Proxy on this machine (see README).
  secret_data = "postgresql://embody_admin:${random_password.db_admin[0].result}@127.0.0.1:5432/postgres"
}

# --- Optional: Workload Identity Federation for Embody-hosted deploys ---------------------------

resource "google_iam_workload_identity_pool" "embody" {
  count                     = var.federation == null ? 0 : 1
  workload_identity_pool_id = "embody"
  display_name              = "Embody control plane"
  depends_on                = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "embody" {
  count                              = var.federation == null ? 0 : 1
  workload_identity_pool_id          = google_iam_workload_identity_pool.embody[0].workload_identity_pool_id
  workload_identity_pool_provider_id = "embody-oidc"
  attribute_mapping = {
    "google.subject"      = "assertion.sub"
    "attribute.workspace" = "assertion.workspace"
  }
  attribute_condition = "assertion.workspace == \"${var.federation.workspace_id}\""
  oidc {
    issuer_uri = var.federation.issuer_uri
  }
}

resource "google_service_account_iam_member" "federated_deployer" {
  count              = var.federation == null ? 0 : 1
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.embody[0].name}/attribute.workspace/${var.federation.workspace_id}"
}

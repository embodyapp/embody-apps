# Ids only: these go into Admin → Settings → Publish targets. No secret values are output.

output "project" {
  value = var.project_id
}

output "region" {
  value = var.region
}

output "registry" {
  description = "Push the spec runtime image here (apps/spec-runtime/scripts/release-image.mjs)."
  value       = "${local.registry_location}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.embody.repository_id}"
}

output "runtime_service_account" {
  value = google_service_account.runtime.email
}

output "deployer_service_account" {
  value = google_service_account.deployer.email
}

output "database_admin_secret" {
  value = google_secret_manager_secret.db_admin.secret_id
}

output "cloud_sql_instance" {
  description = "Connection name for the Cloud SQL instance, or null with an external database."
  value       = var.external_database ? null : google_sql_database_instance.embody[0].connection_name
}

output "workload_identity_provider" {
  value = var.federation == null ? null : google_iam_workload_identity_pool_provider.embody[0].name
}

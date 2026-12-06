variable "project_id" {
  description = "The GCP project that runs published Embody apps."
  type        = string
}

variable "region" {
  description = "Cloud Run region for published apps, e.g. europe-north1."
  type        = string
}

variable "registry_location" {
  description = "Artifact Registry location for the spec runtime image (defaults to the region)."
  type        = string
  default     = null
}

variable "external_database" {
  description = "true: use your own Postgres (Supabase, Neon, ...). Put its admin URL in the embody-db-admin secret yourself. false: create a Cloud SQL instance."
  type        = bool
  default     = false
}

variable "cloud_sql_tier" {
  description = "Cloud SQL machine tier when external_database is false."
  type        = string
  default     = "db-f1-micro"
}

variable "deployer_members" {
  description = "Who may act as the deployer service account (for example user:you@example.com). Self-hosted Admin running on Cloud Run should run as the deployer itself."
  type        = list(string)
  default     = []
}

variable "federation" {
  description = "Optional: let Embody's control plane deploy here with short-lived tokens (Workload Identity Federation). Leave null when self-hosting."
  type = object({
    issuer_uri   = string
    workspace_id = string
  })
  default = null
}

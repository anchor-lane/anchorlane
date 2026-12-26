variable "region" {
  description = "AWS region"
  type        = string
  default     = "us-east-1"
}

variable "name" {
  description = "Name of the EKS cluster and prefix of every resource"
  type        = string
  default     = "anchor"
}

variable "kubernetes_version" {
  description = "EKS Kubernetes version (<major>.<minor>)"
  type        = string
  default     = "1.37" # EKS default on 2026-12-20; matches kind
}

variable "vpc_cidr" {
  description = "VPC CIDR; two AZs get a /20 private and a /24 public subnet each"
  type        = string
  default     = "10.40.0.0/16"
}

variable "node_instance_types" {
  description = "Spot instance types for the node group (4 vCPU, 16 GiB; several types for spot capacity)"
  type        = list(string)
  default     = ["t3.xlarge", "t3a.xlarge", "m5.xlarge", "m5a.xlarge", "m6i.xlarge"]
}

variable "node_count" {
  description = "Nodes in the managed node group (the platform needs about 7.5 GiB and 50 pods)"
  type        = number
  default     = 2
}

variable "api_allowed_cidrs" {
  description = "CIDRs that may reach the public Kubernetes API endpoint and the ingress (scripts/cloud.sh passes this machine's address). No default: a missing value must fail, not open the cluster to the internet."
  type        = list(string)

  validation {
    condition     = length(var.api_allowed_cidrs) > 0 && alltrue([for c in var.api_allowed_cidrs : can(cidrhost(c, 0)) && !contains(["0.0.0.0/0", "::/0"], c)])
    error_message = "api_allowed_cidrs must be one or more CIDRs, and must not contain 0.0.0.0/0 or ::/0."
  }
}

variable "platform_secrets" {
  description = "Kubernetes Secrets that External Secrets reads from Secrets Manager as <name>/<namespace>/<secret> (ADR 0014). Terraform creates the empty entries; scripts/bootstrap.sh writes the values, so they never enter Terraform state."
  type        = list(string)
  default = [
    "cert-manager/anchor-local-ca",
    "monitoring/grafana-admin",
    "keycloak/anchor-realm-secrets",
    "portal/portal-secrets",
    "portal/github-app",
    "kyverno/ghcr-pull",
  ]
}

variable "secrets_kms_key_arn" {
  description = "Customer-managed KMS key that encrypts the BYO team secrets in Secrets Manager. null = the AWS-managed aws/secretsmanager key, which needs no extra IAM."
  type        = string
  default     = null
}

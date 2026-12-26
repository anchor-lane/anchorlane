terraform {
  required_version = ">= 1.10" # S3 native state locking (use_lockfile)

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }

  # Partial configuration: bucket and region come from scripts/cloud.sh (`terraform init
  # -backend-config=...`), because the bucket name contains the AWS account ID.
  backend "s3" {
    key          = "anchor/eks.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

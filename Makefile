# Anchorlane: local platform entry points. Run `make help`.
SHELL := /usr/bin/env bash
.SHELLFLAGS := -euo pipefail -c
.DEFAULT_GOAL := help

CLUSTER_NAME ?= anchorlane
KIND_CONFIG  ?= infra/kind/cluster.yaml
KUBE_CONTEXT := kind-$(CLUSTER_NAME)

# Docker or Podman, whichever this machine has (ADR 0024). Override with KIND_EXPERIMENTAL_PROVIDER.
ifndef KIND_EXPERIMENTAL_PROVIDER
KIND_EXPERIMENTAL_PROVIDER := $(shell scripts/container-engine.sh)
endif
export KIND_EXPERIMENTAL_PROVIDER

.PHONY: help
help: ## Show targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-12s\033[0m %s\n",$$1,$$2}'

.PHONY: doctor
doctor: ## Check required CLIs and host settings
	@scripts/check-prereqs.sh

.PHONY: tools
tools: ## Install missing CLIs into ~/.local/bin (pinned, checksum-verified)
	@scripts/install-tools.sh

.PHONY: up
up: doctor cluster portal-image bootstrap ## Create the kind cluster, build the portal, bootstrap the platform

.PHONY: cluster
cluster: ## Create the kind cluster (idempotent)
	@if kind get clusters 2>/dev/null | grep -qx '$(CLUSTER_NAME)'; then \
	  echo "kind cluster '$(CLUSTER_NAME)' already exists"; \
	else \
	  kind create cluster --name '$(CLUSTER_NAME)' --config '$(KIND_CONFIG)'; \
	fi
	@scripts/raise-pids-limit.sh '$(CLUSTER_NAME)'
	@kubectl --context '$(KUBE_CONTEXT)' get nodes

.PHONY: portal-image
portal-image: ## Build the portal image and load it into kind (restarts the portal if running)
	@scripts/portal-image.sh '$(CLUSTER_NAME)'

.PHONY: bootstrap
bootstrap: ## Install Argo CD and sync the platform (ANCHOR_REVISION=<branch> to test a branch)
	@scripts/bootstrap.sh '$(KUBE_CONTEXT)'

.PHONY: lint
lint: ## Offline checks: helm lint, render every platform chart, kubeconform
	@scripts/lint-platform.sh

.PHONY: down
down: ## Delete the kind cluster
	kind delete cluster --name '$(CLUSTER_NAME)'

.PHONY: cloud-test cloud-plan cloud-up cloud-down cloud-status
cloud-test: ## AWS: check the Terraform code with a fake AWS provider (no account, no cost)
	@terraform -chdir=infra/terraform init -backend=false -input=false >/dev/null
	@terraform -chdir=infra/terraform test

cloud-plan: ## AWS: terraform plan for VPC/EKS/IAM (ADR 0014; needs `aws login`)
	@scripts/cloud.sh plan

cloud-up: ## AWS: create EKS with Terraform and bootstrap the platform on it (costs money while up)
	@scripts/cloud.sh up

cloud-down: ## AWS: remove the platform's load balancer and volumes, then terraform destroy
	@scripts/cloud.sh down

cloud-status: ## AWS: cluster, Argo CD apps and URLs
	@scripts/cloud.sh status

.PHONY: demo
demo: ## Run the demo flow (see docs/demo-script.md)
	@echo "demo: not implemented yet (see docs/demo-script.md)"

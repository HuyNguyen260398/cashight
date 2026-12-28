# No default_tags: the resources were imported from terraform/legacy/ with their
# existing tags, and default tags would turn every import into an update.
provider "aws" {
  region = var.region
}

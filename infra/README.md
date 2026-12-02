# Dev infrastructure deployments

Changes under this directory trigger the Dev infrastructure workflow on `dev`. The workflow validates both Terraform configurations, then applies the existing AWS and GCP states after the `dev-approval` gate.

Infrastructure applies preserve the images currently running in Cloud Run. They do not build application images or run database migrations. Backend changes use the separate backend workflow; frontend changes deploy to Vercel through the frontend workflow.
